// Procedural low-poly aircraft, one family per category.
// Model space: nose → +Y, right wing → +X, up → +Z, units = meters (real-world dimensions).
// Each family is split into three geometries so it can be drawn with three InstancedMeshes:
//   body   — shaded, vertex-coloured greys
//   accent — shaded, tinted per instance with the airline colour (tail fin, cheatline)
//   lights — unlit navigation lights (red port / green starboard / white tail)

import * as THREE from 'three';
import type { AircraftCategory } from '../../shared/types';

export interface AircraftModel {
  body: THREE.BufferGeometry;
  accent: THREE.BufferGeometry;
  lights: THREE.BufferGeometry;
  /** Characteristic size (max of length, span) in meters — used for screen-size scaling. */
  size: number;
}

const C_BODY = new THREE.Color('#E6E8EB');
const C_WING = new THREE.Color('#B9BEC5');
const C_ENGINE = new THREE.Color('#7D838B');
const C_DARK = new THREE.Color('#4A4F57');
const C_RED = new THREE.Color('#FF3B30');
const C_GREEN = new THREE.Color('#30D158');
const C_WHITE = new THREE.Color('#FFFFFF');

function part(g: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  const ng = g.index ? g.toNonIndexed() : g;
  ng.deleteAttribute('uv');
  const n = ng.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    col[i * 3] = color.r;
    col[i * 3 + 1] = color.g;
    col[i * 3 + 2] = color.b;
  }
  ng.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return ng;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let total = 0;
  for (const p of parts) total += p.getAttribute('position').count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const col = new Float32Array(total * 3);
  let o = 0;
  for (const p of parts) {
    const pa = p.getAttribute('position').array as ArrayLike<number>;
    const na = p.getAttribute('normal').array as ArrayLike<number>;
    const ca = p.getAttribute('color').array as ArrayLike<number>;
    for (let i = 0; i < pa.length; i++) {
      pos[o + i] = pa[i];
      nor[o + i] = na[i];
      col[o + i] = ca[i];
    }
    o += pa.length;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}

function flipWinding(g: THREE.BufferGeometry): void {
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const a = pos.array as Float32Array;
  for (let t = 0; t + 8 < a.length; t += 9) {
    for (let k = 0; k < 3; k++) {
      const tmp = a[t + 3 + k];
      a[t + 3 + k] = a[t + 6 + k];
      a[t + 6 + k] = tmp;
    }
  }
  pos.needsUpdate = true;
}

function box(sx: number, sy: number, sz: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(sx, sy, sz);
}

function cyl(rTop: number, rBot: number, len: number, seg = 10): THREE.BufferGeometry {
  // Cylinder axis is +Y: rTop is at +Y (forward).
  return new THREE.CylinderGeometry(rTop, rBot, len, seg);
}

/** Half wing with root at origin, extending along ±X, swept back by `sweepDeg`, plus dihedral. */
function halfWing(span: number, rootChord: number, tipChord: number, thick: number, sweepDeg: number, side: 1 | -1, dihedralDeg = 4): THREE.BufferGeometry {
  // Trapezoid as an extruded shape in the XY plane.
  const sweep = Math.tan((sweepDeg * Math.PI) / 180) * span;
  const shape = new THREE.Shape();
  shape.moveTo(0, rootChord / 2);
  shape.lineTo(span, rootChord / 2 - sweep);
  shape.lineTo(span, rootChord / 2 - sweep - tipChord);
  shape.lineTo(0, -rootChord / 2);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false });
  g.translate(0, 0, -thick / 2);
  g.rotateY((-dihedralDeg * Math.PI) / 180);
  if (side === -1) {
    g.scale(-1, 1, 1);
    flipWinding(g); // mirroring inverts triangle winding; restore it so faces aren't culled
  }
  g.computeVertexNormals();
  return g;
}

function fin(height: number, rootChord: number, tipChord: number, thick: number, sweepDeg: number): THREE.BufferGeometry {
  const sweep = Math.tan((sweepDeg * Math.PI) / 180) * height;
  const shape = new THREE.Shape();
  shape.moveTo(rootChord / 2, 0);
  shape.lineTo(rootChord / 2 - sweep, height);
  shape.lineTo(rootChord / 2 - sweep - tipChord, height);
  shape.lineTo(-rootChord / 2, 0);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false });
  g.translate(0, 0, -thick / 2);
  // shape X → model Y (forward), shape Y → model Z (up), extrusion Z → model X
  g.rotateX(Math.PI / 2);
  g.rotateZ(Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

interface JetSpec {
  length: number;
  span: number;
  radius: number;
  sweep: number;
  rootChord: number;
  engines: 2 | 4;
  engineR: number;
  finH: number;
}

function jet(s: JetSpec): AircraftModel {
  const body: THREE.BufferGeometry[] = [];
  const accent: THREE.BufferGeometry[] = [];
  const lights: THREE.BufferGeometry[] = [];
  const L = s.length;
  const fusLen = L * 0.72;
  const noseLen = L * 0.1;
  const tailLen = L * 0.18;
  const fusY = L * 0.02;
  body.push(part(cyl(s.radius, s.radius, fusLen, 12).translate(0, fusY, 0), C_BODY));
  body.push(part(new THREE.SphereGeometry(s.radius, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, noseLen / s.radius, 1).translate(0, fusY + fusLen / 2, 0), C_BODY));
  body.push(part(cyl(s.radius, s.radius * 0.25, tailLen, 12).rotateZ(Math.PI).translate(0, fusY - fusLen / 2 - tailLen / 2, s.radius * 0.25), C_BODY));
  // Cockpit windows
  body.push(part(box(s.radius * 1.3, noseLen * 0.35, s.radius * 0.25).translate(0, fusY + fusLen / 2 + noseLen * 0.25, s.radius * 0.55), C_DARK));
  const wingY = fusY + L * 0.02;
  const halfSpan = s.span / 2 - s.radius;
  for (const side of [1, -1] as const) {
    body.push(part(halfWing(halfSpan, s.rootChord, s.rootChord * 0.28, s.radius * 0.18, s.sweep, side).translate(side * s.radius * 0.9, wingY, -s.radius * 0.45), C_WING));
    // Horizontal stabiliser
    body.push(part(halfWing(s.span * 0.17, s.rootChord * 0.45, s.rootChord * 0.18, s.radius * 0.1, s.sweep + 5, side, 6).translate(side * s.radius * 0.3, fusY - fusLen / 2 - tailLen * 0.55, s.radius * 0.2), C_WING));
    // Engines
    const positions = s.engines === 2 ? [0.33] : [0.27, 0.55];
    for (const f of positions) {
      const ex = side * (s.radius + halfSpan * f);
      const ey = wingY - Math.tan((s.sweep * Math.PI) / 180) * halfSpan * f + s.rootChord * 0.35;
      body.push(part(cyl(s.engineR, s.engineR * 0.8, s.engineR * 3.6, 10).translate(ex, ey, -s.radius * 0.45 - s.engineR * 1.1), C_ENGINE));
    }
    // Wingtip nav lights
    const tipX = side * (s.radius * 0.9 + halfSpan);
    const tipY = wingY + s.rootChord / 2 - Math.tan((s.sweep * Math.PI) / 180) * halfSpan - s.rootChord * 0.14;
    lights.push(part(box(s.radius * 0.5, s.radius * 0.5, s.radius * 0.5).translate(tipX, tipY, -s.radius * 0.45 + Math.sin((4 * Math.PI) / 180) * halfSpan), side === 1 ? C_GREEN : C_RED));
  }
  accent.push(part(fin(s.finH, s.rootChord * 0.55, s.rootChord * 0.22, s.radius * 0.14, 38).translate(0, fusY - fusLen / 2 - tailLen * 0.35, s.radius * 0.55), C_WHITE));
  // Cheatline along fuselage
  for (const side of [1, -1]) {
    accent.push(part(box(0.06, fusLen * 0.9, s.radius * 0.18).translate(side * s.radius * 1.0, fusY, -s.radius * 0.05), C_WHITE));
  }
  lights.push(part(box(s.radius * 0.4, s.radius * 0.4, s.radius * 0.4).translate(0, fusY - fusLen / 2 - tailLen, s.radius * 0.4), C_WHITE));
  return { body: merge(body), accent: merge(accent), lights: merge(lights), size: Math.max(L, s.span) };
}

interface PropSpec {
  length: number;
  span: number;
  radius: number;
  chord: number;
  engineR: number;
  tTail: boolean;
  finH: number;
}

function prop(s: PropSpec): AircraftModel {
  const body: THREE.BufferGeometry[] = [];
  const accent: THREE.BufferGeometry[] = [];
  const lights: THREE.BufferGeometry[] = [];
  const L = s.length;
  const fusLen = L * 0.7;
  const fusY = L * 0.04;
  body.push(part(cyl(s.radius, s.radius, fusLen, 10).translate(0, fusY, 0), C_BODY));
  body.push(part(cyl(s.radius * 0.25, s.radius, L * 0.12, 10).translate(0, fusY + fusLen / 2 + L * 0.06, -s.radius * 0.1), C_BODY));
  body.push(part(cyl(s.radius, s.radius * 0.25, L * 0.2, 10).rotateZ(Math.PI).translate(0, fusY - fusLen / 2 - L * 0.1, s.radius * 0.3), C_BODY));
  body.push(part(box(s.radius * 1.2, L * 0.04, s.radius * 0.3).translate(0, fusY + fusLen / 2 + L * 0.02, s.radius * 0.55), C_DARK));
  const wingZ = s.radius * 1.0;
  const wingY = fusY + L * 0.08;
  const half = s.span / 2;
  body.push(part(box(s.span, s.chord, s.radius * 0.2).translate(0, wingY, wingZ), C_WING));
  for (const side of [1, -1] as const) {
    const ex = side * half * 0.3;
    body.push(part(cyl(s.engineR, s.engineR, s.chord * 1.6, 8).translate(ex, wingY + s.chord * 0.3, wingZ - s.engineR * 0.6), C_ENGINE));
    // propeller disc
    body.push(part(cyl(s.engineR * 2.6, s.engineR * 2.6, 0.15, 14).translate(ex, wingY + s.chord * 1.15, wingZ - s.engineR * 0.6), C_DARK));
    lights.push(part(box(0.5, 0.5, 0.5).translate(side * half, wingY, wingZ), side === 1 ? C_GREEN : C_RED));
  }
  const tailY = fusY - fusLen / 2 - L * 0.16;
  const stabZ = s.tTail ? s.radius * 0.5 + s.finH : s.radius * 0.4;
  body.push(part(box(s.span * 0.32, s.chord * 0.6, 0.18).translate(0, tailY, stabZ), C_WING));
  accent.push(part(fin(s.finH, s.chord * 1.1, s.chord * 0.7, 0.3, 30).translate(0, tailY + s.chord * 0.2, s.radius * 0.5), C_WHITE));
  for (const side of [1, -1]) accent.push(part(box(0.05, fusLen * 0.85, s.radius * 0.18).translate(side * s.radius, fusY, 0), C_WHITE));
  lights.push(part(box(0.4, 0.4, 0.4).translate(0, tailY - L * 0.04, s.radius * 0.4), C_WHITE));
  return { body: merge(body), accent: merge(accent), lights: merge(lights), size: Math.max(L, s.span) };
}

function helicopter(): AircraftModel {
  const body: THREE.BufferGeometry[] = [];
  const accent: THREE.BufferGeometry[] = [];
  const lights: THREE.BufferGeometry[] = [];
  body.push(part(new THREE.SphereGeometry(1.6, 12, 8).scale(1, 2.2, 1.1).translate(0, 2, 0), C_BODY));
  body.push(part(cyl(0.5, 0.25, 7, 8).rotateZ(Math.PI).translate(0, -4.2, 0.4), C_BODY));
  body.push(part(box(2.4, 1.2, 0.6).translate(0, 4.2, 0.4), C_DARK));
  // Main rotor (disc) + mast
  body.push(part(cyl(0.15, 0.15, 1.2, 6).rotateX(Math.PI / 2).translate(0, 2, 2.0), C_ENGINE));
  body.push(part(cyl(6.2, 6.2, 0.08, 24).rotateX(Math.PI / 2).translate(0, 2, 2.6), C_ENGINE));
  for (const side of [1, -1]) body.push(part(box(0.15, 4.5, 0.15).translate(side * 1.1, 1.8, -1.9), C_DARK)); // skids
  accent.push(part(fin(2.2, 1.6, 0.9, 0.2, 35).translate(0, -7.2, 0.4), C_WHITE));
  accent.push(part(box(3.3, 0.5, 0.15).translate(0, 2, 0.2), C_WHITE));
  lights.push(part(box(0.3, 0.3, 0.3).translate(1.6, 2, 0), C_GREEN));
  lights.push(part(box(0.3, 0.3, 0.3).translate(-1.6, 2, 0), C_RED));
  return { body: merge(body), accent: merge(accent), lights: merge(lights), size: 14 };
}

function fighter(): AircraftModel {
  const body: THREE.BufferGeometry[] = [];
  const accent: THREE.BufferGeometry[] = [];
  const lights: THREE.BufferGeometry[] = [];
  body.push(part(cyl(0.9, 0.9, 11, 10).translate(0, 0, 0), C_WING));
  body.push(part(cyl(0.05, 0.9, 4, 10).translate(0, 7.5, 0), C_WING));
  body.push(part(box(0.9, 2.4, 0.6).translate(0, 4.2, 0.8), C_DARK));
  for (const side of [1, -1] as const) {
    body.push(part(halfWing(4.6, 6, 1.2, 0.25, 40, side, 0).translate(side * 0.7, -0.5, -0.1), C_WING));
    body.push(part(halfWing(2, 2.4, 0.8, 0.15, 40, side, 0).translate(side * 0.5, -5, 0), C_WING));
    lights.push(part(box(0.3, 0.3, 0.3).translate(side * 5.3, -3.4, -0.1), side === 1 ? C_GREEN : C_RED));
  }
  accent.push(part(fin(3, 3.2, 1.2, 0.2, 45).translate(0, -4.2, 0.8), C_WHITE));
  return { body: merge(body), accent: merge(accent), lights: merge(lights), size: 15 };
}

export function buildModels(): Record<AircraftCategory, AircraftModel> {
  return {
    widebody: jet({ length: 70, span: 64, radius: 3.1, sweep: 31, rootChord: 13, engines: 2, engineR: 1.7, finH: 10 }),
    narrowbody: jet({ length: 42, span: 35.8, radius: 2.0, sweep: 25, rootChord: 7, engines: 2, engineR: 1.0, finH: 6.5 }),
    turboprop: prop({ length: 27.2, span: 27.1, radius: 1.4, chord: 2.3, engineR: 0.55, tTail: true, finH: 4.5 }),
    commuter: prop({ length: 16.6, span: 17, radius: 0.85, chord: 1.6, engineR: 0.4, tTail: false, finH: 2.6 }),
    helicopter: helicopter(),
    military: fighter(),
    other: jet({ length: 24, span: 20, radius: 1.3, sweep: 25, rootChord: 4, engines: 2, engineR: 0.6, finH: 4 }),
  };
}

export const CATEGORIES: AircraftCategory[] = ['widebody', 'narrowbody', 'turboprop', 'commuter', 'helicopter', 'military', 'other'];
