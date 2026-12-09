// Custom style layer (works on Mapbox GL JS v3 and MapLibre GL JS v4) that renders aircraft,
// trails and altitude drop-lines with Three.js, sharing the map's WebGL context and depth buffer.

import * as THREE from 'three';
import type { MapLike } from '../host';
import type { AircraftCategory } from '../../shared/types';
import { DEG } from '../../shared/geo';
import { MIN_AIRCRAFT_PX, SHOW_DROP_LINES, TRAIL_SECONDS, altColor } from '../config';
import type { FlightSim, SimAircraft } from '../sim/flightSim';
import { CATEGORIES, buildModels, type AircraftModel } from './aircraftModels';
import { LocalFrame } from './frame';

export interface LayerHooks {
  aircraftVisible(s: SimAircraft): boolean;
  selectedAircraft(): string | null;
  /** Ground elevation in meters (terrain-aware), used for drop-lines. */
  groundElevation(lat: number, lon: number): number;
  dark(): boolean;
}

export type PickResult = { kind: 'aircraft'; id: string } | null;

const MAX_AIRCRAFT_PER_CATEGORY = 1500;
const MAX_TRAIL_VERTS = 200_000;
const TRAIL_REBUILD_MS = 200;

interface CategoryMeshes {
  model: AircraftModel;
  body: THREE.InstancedMesh;
  accent: THREE.InstancedMesh;
  lights: THREE.InstancedMesh;
  ids: string[];
}

const tmpV = { x: 0, y: 0, z: 0 };
const tmpPos = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpEuler = new THREE.Euler(0, 0, 0, 'ZXY');
const tmpScale = new THREE.Vector3();
const tmpMat = new THREE.Matrix4();
const tmpColor = new THREE.Color();
const COLOR_CACHE = new Map<string, THREE.Color>();
/** Parsed colour for a CSS string (cached: THREE.Color.set(string) parses with regexes every call). */
function cssColor(css: string): THREE.Color {
  let c = COLOR_CACHE.get(css);
  if (!c) {
    c = new THREE.Color(css);
    COLOR_CACHE.set(css, c);
  }
  return c;
}
const WHITE = new THREE.Color('#ffffff');
const tmpVec4 = new THREE.Vector4();

interface RenderArgsLike {
  defaultProjectionData?: { mainMatrix: ArrayLike<number> };
  modelViewProjectionMatrix?: ArrayLike<number>;
}

export class ThreeLayer {
  readonly id = 'three-traffic';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;

  private map!: MapLike;
  private renderer!: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private frame: LocalFrame;
  private localToMerc: THREE.Matrix4;
  private fullMatrix = new THREE.Matrix4();
  private cats = new Map<AircraftCategory, CategoryMeshes>();
  private dropLines!: THREE.LineSegments;
  private trailMesh!: THREE.Mesh;
  private ring!: THREE.Mesh;
  private lastTrailBuild = 0;
  private lastTrailZoom = -1;
  /** Screen-space pick candidates captured during the last render. */
  private pickAircraft: { id: string; x: number; y: number; z: number }[] = [];

  constructor(
    private flights: FlightSim,
    private hooks: LayerHooks,
    originLng: number,
    originLat: number,
  ) {
    this.frame = new LocalFrame(originLng, originLat);
    this.localToMerc = new THREE.Matrix4().fromArray(this.frame.localToMercator());
  }

  /** Set when Three.js could not start (e.g. a WebGL1-only browser); the layer then draws nothing. */
  failed = false;

  onAdd(map: MapLike, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    try {
      this.setup(gl);
    } catch (err) {
      this.failed = true;
      console.warn('[airspace] 3D aircraft disabled:', err);
    }
  }

  private setup(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    const map = this.map;
    // three r163+ is WebGL2-only; MapLibre v5 creates a WebGL2 context.
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl as WebGL2RenderingContext, antialias: true });
    this.renderer.autoClear = false;

    this.scene.add(new THREE.AmbientLight(0xffffff, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(-0.4, -0.6, 1).normalize();
    this.scene.add(sun);
    const rim = new THREE.DirectionalLight(0x9ec9ff, 0.6);
    rim.position.set(0.5, 0.8, 0.3).normalize();
    this.scene.add(rim);

    const models = buildModels();
    const bodyMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const accentMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const lightMat = new THREE.MeshBasicMaterial({ vertexColors: true });
    for (const c of CATEGORIES) {
      const model = models[c];
      const mk = (g: THREE.BufferGeometry, m: THREE.Material) => {
        const im = new THREE.InstancedMesh(g, m, MAX_AIRCRAFT_PER_CATEGORY);
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        im.frustumCulled = false;
        im.count = 0;
        this.scene.add(im);
        return im;
      };
      const accent = mk(model.accent, accentMat);
      accent.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_AIRCRAFT_PER_CATEGORY * 3), 3);
      accent.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.cats.set(c, { model, body: mk(model.body, bodyMat), accent, lights: mk(model.lights, lightMat), ids: [] });
    }

    // Altitude drop-lines
    const dl = new THREE.BufferGeometry();
    dl.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_AIRCRAFT_PER_CATEGORY * 7 * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    dl.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_AIRCRAFT_PER_CATEGORY * 7 * 2 * 4), 4).setUsage(THREE.DynamicDrawUsage));
    this.dropLines = new THREE.LineSegments(dl, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    this.dropLines.frustumCulled = false;
    this.scene.add(this.dropLines);

    // Trail ribbons (indexed triangle strips per aircraft, RGBA vertex colours).
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_TRAIL_VERTS * 3), 3).setUsage(THREE.DynamicDrawUsage));
    tg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_TRAIL_VERTS * 4), 4).setUsage(THREE.DynamicDrawUsage));
    tg.setIndex(new THREE.BufferAttribute(new Uint32Array(MAX_TRAIL_VERTS * 3), 1).setUsage(THREE.DynamicDrawUsage));
    this.trailMesh = new THREE.Mesh(
      tg,
      new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.trailMesh.frustumCulled = false;
    this.scene.add(this.trailMesh);

    // Selection ring
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.82, 1, 48),
      new THREE.MeshBasicMaterial({ color: 0x5b4fc4, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide }),
    );
    this.ring.frustumCulled = false;
    this.ring.renderOrder = 10;
    this.ring.visible = false;
    this.scene.add(this.ring);
  }

  onRemove(): void {
    this.renderer?.dispose();
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: unknown): void {
    if (this.failed || !this.renderer) return;
    const a = args as RenderArgsLike | ArrayLike<number>;
    const main =
      'length' in (a as ArrayLike<number>)
        ? (a as ArrayLike<number>)
        : (a as RenderArgsLike).defaultProjectionData?.mainMatrix ?? (a as RenderArgsLike).modelViewProjectionMatrix;
    if (!main) return;
    this.fullMatrix.fromArray(main as ArrayLike<number> as number[]).multiply(this.localToMerc);
    this.camera.projectionMatrix.copy(this.fullMatrix);
    this.camera.projectionMatrixInverse.copy(this.fullMatrix).invert();

    const zoom = this.map.getZoom();
    const upp = this.frame.unitsPerPixel(zoom);
    const now = performance.now();

    this.updateAircraft(upp);
    // Trails keep a constant on-screen width, so a zoom change needs a rebuild, but at most every 100 ms:
    // rebuilding every frame of a pinch or wheel zoom was the biggest cost of this layer.
    const sinceBuild = now - this.lastTrailBuild;
    if (sinceBuild > TRAIL_REBUILD_MS || (Math.abs(zoom - this.lastTrailZoom) > 0.05 && sinceBuild > 100)) {
      this.rebuildTrails(upp);
      this.lastTrailBuild = now;
      this.lastTrailZoom = zoom;
    }

    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
  }

  // ------------------------------------------------------------------ aircraft

  private updateAircraft(upp: number): void {
    const sel = this.hooks.selectedAircraft();
    for (const c of this.cats.values()) c.ids.length = 0;
    this.pickAircraft.length = 0;
    const dlPos = this.dropLines.geometry.getAttribute('position') as THREE.BufferAttribute;
    const dlCol = this.dropLines.geometry.getAttribute('color') as THREE.BufferAttribute;
    const dp = dlPos.array as Float32Array;
    const dc = dlCol.array as Float32Array;
    let nDl = 0;
    const dk = this.hooks.dark();
    this.ring.visible = false;

    for (const s of this.flights.aircraft.values()) {
      if (!this.hooks.aircraftVisible(s)) continue;
      const cat = this.cats.get(s.data.category) ?? this.cats.get('other')!;
      const i = cat.ids.length;
      if (i >= MAX_AIRCRAFT_PER_CATEGORY) continue;
      cat.ids.push(s.data.hex);

      this.frame.toLocal(s.dLat, s.dLon, s.dAlt, tmpV);
      const k = this.frame.k(s.dLat);
      const isSel = s.data.hex === sel;
      const sc = Math.max(1, (MIN_AIRCRAFT_PX * upp) / (cat.model.size * k)) * k * (isSel ? 1.3 : 1);
      tmpPos.set(tmpV.x, tmpV.y, tmpV.z);
      tmpEuler.set(s.pitch, s.roll, -s.heading * DEG, 'ZXY');
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.set(sc, sc, sc);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      cat.body.setMatrixAt(i, tmpMat);
      cat.accent.setMatrixAt(i, tmpMat);
      cat.lights.setMatrixAt(i, tmpMat);
      tmpColor.copy(cssColor(s.data.airlineColor ?? (s.ghost ? '#8E8E93' : '#0A84FF')));
      if (isSel) tmpColor.lerp(WHITE, 0.25);
      cat.accent.setColorAt(i, tmpColor);
      this.pickAircraft.push({ id: s.data.hex, ...this.project(tmpV.x, tmpV.y, tmpV.z) });

      // Drop-line to the ground
      if (SHOW_DROP_LINES && s.dAlt > 30 && nDl < dp.length / 6) {
        const ground = this.hooks.groundElevation(s.dLat, s.dLon);
        const o = nDl * 6;
        dp[o] = tmpV.x;
        dp[o + 1] = tmpV.y;
        dp[o + 2] = tmpV.z;
        dp[o + 3] = tmpV.x;
        dp[o + 4] = tmpV.y;
        dp[o + 5] = ground * k;
        tmpColor.copy(cssColor(altColor(s.dAlt, dk)));
        const alpha = isSel ? 0.9 : sel ? 0.12 : 0.35;
        const co = nDl * 8;
        dc[co] = tmpColor.r;
        dc[co + 1] = tmpColor.g;
        dc[co + 2] = tmpColor.b;
        dc[co + 3] = alpha;
        dc[co + 4] = tmpColor.r;
        dc[co + 5] = tmpColor.g;
        dc[co + 6] = tmpColor.b;
        dc[co + 7] = alpha * 0.15;
        nDl++;
      }

      if (isSel) {
        const r = Math.max(cat.model.size * k * 0.9, 34 * upp);
        this.ring.position.set(tmpV.x, tmpV.y, tmpV.z);
        this.ring.scale.set(r, r, r);
        this.ring.visible = true;
      }
    }

    for (const c of this.cats.values()) {
      const n = c.ids.length;
      for (const im of [c.body, c.accent, c.lights]) {
        im.count = n;
        im.instanceMatrix.needsUpdate = true;
      }
      if (c.accent.instanceColor) c.accent.instanceColor.needsUpdate = true;
    }
    dlPos.needsUpdate = true;
    dlCol.needsUpdate = true;
    this.dropLines.geometry.setDrawRange(0, nDl * 2);
  }

  // ------------------------------------------------------------------ trails

  private rebuildTrails(upp: number): void {
    const geom = this.trailMesh.geometry;
    const pos = geom.getAttribute('position') as THREE.BufferAttribute;
    const col = geom.getAttribute('color') as THREE.BufferAttribute;
    const idx = geom.getIndex()!;
    const P = pos.array as Float32Array;
    const C = col.array as Float32Array;
    const I = idx.array as Uint32Array;
    const sel = this.hooks.selectedAircraft();
    const dk = this.hooks.dark();
    const now = Date.now(); // trail timestamps are wall-clock
    let v = 0;
    let n = 0;
    const a = { x: 0, y: 0, z: 0 };
    const b = { x: 0, y: 0, z: 0 };

    for (const s of this.flights.aircraft.values()) {
      if (!this.hooks.aircraftVisible(s)) continue;
      const pts = s.trail;
      if (pts.length < 1) continue;
      const isSel = s.data.hex === sel;
      const halfW = (isSel ? 2.2 : 1.1) * upp;
      const count = pts.length + 1; // + live head
      if (v + count * 2 > MAX_TRAIL_VERTS) break;
      const base = v;
      for (let j = 0; j < count; j++) {
        const p = j < pts.length ? pts[j] : { t: now, lat: s.dLat, lon: s.dLon, alt: s.dAlt };
        const q = j < pts.length - 1 ? pts[j + 1] : j === pts.length - 1 ? { lat: s.dLat, lon: s.dLon, alt: s.dAlt } : null;
        const prev = j > 0 ? pts[j - 1] : null;
        this.frame.toLocal(p.lat, p.lon, p.alt, a);
        // Direction of travel at this vertex
        if (q) this.frame.toLocal(q.lat, q.lon, q.alt, b);
        else if (prev) {
          this.frame.toLocal(prev.lat, prev.lon, prev.alt, b);
          b.x = 2 * a.x - b.x;
          b.y = 2 * a.y - b.y;
        } else {
          b.x = a.x;
          b.y = a.y + 1;
        }
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        const nx = -dy * halfW;
        const ny = dx * halfW;
        const o = v * 3;
        P[o] = a.x + nx;
        P[o + 1] = a.y + ny;
        P[o + 2] = a.z;
        P[o + 3] = a.x - nx;
        P[o + 4] = a.y - ny;
        P[o + 5] = a.z;
        const age = (now - p.t) / (TRAIL_SECONDS * 1000);
        tmpColor.copy(cssColor(altColor(p.alt, dk)));
        const alpha = Math.max(0, 1 - age) * (isSel ? 0.95 : sel ? 0.15 : 0.55);
        const co = v * 4;
        C[co] = C[co + 4] = tmpColor.r;
        C[co + 1] = C[co + 5] = tmpColor.g;
        C[co + 2] = C[co + 6] = tmpColor.b;
        C[co + 3] = C[co + 7] = alpha;
        v += 2;
      }
      for (let j = 0; j < count - 1; j++) {
        const i0 = base + j * 2;
        I[n++] = i0;
        I[n++] = i0 + 1;
        I[n++] = i0 + 2;
        I[n++] = i0 + 1;
        I[n++] = i0 + 3;
        I[n++] = i0 + 2;
      }
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    idx.needsUpdate = true;
    geom.setDrawRange(0, n);
  }

  // ------------------------------------------------------------------ picking

  private project(x: number, y: number, z: number): { x: number; y: number; z: number } {
    tmpVec4.set(x, y, z, 1).applyMatrix4(this.fullMatrix);
    const canvas = this.map.getCanvas();
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (tmpVec4.w <= 0) return { x: -1e6, y: -1e6, z: 1e9 };
    return {
      x: ((tmpVec4.x / tmpVec4.w + 1) / 2) * w,
      y: ((1 - tmpVec4.y / tmpVec4.w) / 2) * h,
      z: tmpVec4.z / tmpVec4.w,
    };
  }

  /** Screen-space pick (CSS px relative to the map canvas). Nearest object within `radius`. */
  pick(px: number, py: number, radius = 18): PickResult {
    let best: PickResult = null;
    let bestD = radius;
    for (const p of this.pickAircraft) {
      const d = Math.hypot(p.x - px, p.y - py);
      if (d < bestD) {
        bestD = d;
        best = { kind: 'aircraft', id: p.id };
      }
    }
    return best;
  }
}
