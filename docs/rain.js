// Live rain, after Mini Tokyo 3D's precipitation plugin (mapbox-gl-rain-layer, MIT, Akihiko Kusanagi):
//   - Only in real time. When the clock is moved away from now, the layer hides and stops polling.
//   - Data: CWA 雷達整合回波格點 (O-A0059-001), cropped by the Worker (/api/radar), refreshed every 5 minutes.
//   - Each radar cell with echo gets 2^((dBZ - 20) / 10) falling streaks, so every 10 dBZ doubles the rain.
//     The fall is animated in the vertex shader (fract(seed - time)), so nothing is rebuilt per frame.
//   - A soft cloud sheet at the same height shows the echo from above, where vertical streaks would be invisible (2D view).
//   - Height follows Mini Tokyo 3D: 0.0002 Mercator units (~8 km) at zoom 10 to 14, doubled per zoom level below
//     and halved per level above, so the rain stays readable at every zoom.
// The layer is a plain WebGL custom layer, like the page's own rail and dot layers, so it runs on MapLibre and Mapbox.

const THR = 20;                 // dBZ: weaker echo is drizzle or clutter, no streaks
const MAX_LINES = 150000;       // streaks kept in the buffer, all of Taiwan
const BLOCK = 24;               // cells per side of a culling block
const POLL_MS = 5 * 60 * 1000;
const RETRY_MS = 30 * 60 * 1000; // after "not configured" or an error
const FALL = 0.0006;            // cycles per ms (Mini Tokyo 3D's rain speed)

const MERC = (lng, lat) => [(lng + 180) / 360, (180 - 180 / Math.PI * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360];
const MPU = lat => 1 / (40075016.686 * Math.cos(lat * Math.PI / 180));

const RAIN_VS = `
attribute vec3 a_c;   // cell south-west corner (x, y, relative to the origin) and cell height (Mercator)
attribute vec2 a_s;   // seed, end (0 = top of the streak, 1 = bottom)
uniform mat4 u_m;
uniform float u_h, u_len, u_time, u_cw, u_copy;
float hash(float n) { return fract(sin(n) * 43758.5453); }
void main() {
  float s = a_s.x + u_copy * 17.123;
  vec2 j = vec2(hash(s), hash(s + 3.7));
  float z = fract(hash(s + 9.1) - u_time) * u_h - a_s.y * u_len;
  gl_Position = u_m * vec4(a_c.x + j.x * u_cw, a_c.y - j.y * a_c.z, max(z, 0.0), 1.0);
}`;
const RAIN_FS = `precision mediump float; uniform vec4 u_col; void main() { gl_FragColor = vec4(u_col.rgb * u_col.a, u_col.a); }`;
const CLOUD_VS = `
attribute vec3 a_p; attribute vec2 a_uv; uniform mat4 u_m; uniform float u_h; varying vec2 v_uv;
void main() { v_uv = a_uv; gl_Position = u_m * vec4(a_p.xy, u_h, 1.0); }`;
const CLOUD_FS = `
precision mediump float; uniform sampler2D u_tex; uniform vec3 u_col; uniform float u_a; varying vec2 v_uv;
void main() {
  // fade out toward the crop edges, so the sheet has no straight borders
  vec2 e = smoothstep(0.0, 0.06, v_uv) * smoothstep(1.0, 0.94, v_uv);
  float a = texture2D(u_tex, v_uv).a * u_a * e.x * e.y; if (a < 0.004) discard; gl_FragColor = vec4(u_col * a, a); }`;

function program(gl, vs, fs) {
  const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('rain shader: ' + gl.getProgramInfoLog(p));
  const loc = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
  for (let i = 0; i < n; i++) { const a = gl.getActiveAttrib(p, i).name; loc[a] = gl.getAttribLocation(p, a); }
  const u = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < u; i++) { const a = gl.getActiveUniform(p, i).name; loc[a] = gl.getUniformLocation(p, a); }
  return { p, loc };
}

/** Decode the Worker's grid into streak and cloud buffers. Exported for checks. */
export function buildGeometry(g) {
  const bytes = Uint8Array.from(atob(g.data), c => c.charCodeAt(0));
  const { nx, ny, res, lon0, lat0 } = g;
  const cLon = lon0 + nx * res / 2, cLat = lat0 + ny * res / 2, O = MERC(cLon, cLat);
  const cw = res / 360;
  const rowY = new Float64Array(ny + 1);
  for (let y = 0; y <= ny; y++) rowY[y] = MERC(0, lat0 + y * res)[1] - O[1];

  // Streak count per cell, scaled down evenly if all of Taiwan is pouring.
  let total = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] >= THR) total += Math.pow(2, (bytes[i] - THR) / 10);
  const k = total > MAX_LINES ? MAX_LINES / total : 1;

  // Sort by culling block so each block is one draw range.
  const bx = Math.ceil(nx / BLOCK), by = Math.ceil(ny / BLOCK), per = [];
  for (let i = 0; i < bx * by; i++) per.push([]);
  let seed = 1;
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const v = bytes[y * nx + x];
    if (v < THR) continue;
    const want = Math.pow(2, (v - THR) / 10) * k;
    let n = Math.floor(want);
    if (Math.random() < want - n) n++;
    const list = per[((y / BLOCK) | 0) * bx + ((x / BLOCK) | 0)];
    for (let i = 0; i < n; i++) list.push(x, y, (seed = (seed * 16807) % 2147483647) / 2147483647 * 1000);
  }
  let lines = 0;
  for (const l of per) lines += l.length / 3;
  // 2 vertices per streak, 5 floats each: cell x, cell y (north edge), cell height, seed, end
  const vbuf = new Float32Array(lines * 10), blocks = [];
  let o = 0;
  for (let b = 0; b < per.length; b++) {
    const l = per[b];
    if (!l.length) continue;
    const first = o / 5;
    for (let i = 0; i < l.length; i += 3) {
      const x = l[i], y = l[i + 1], s = l[i + 2];
      const X = (lon0 + x * res + 180) / 360 - O[0], Yn = rowY[y + 1], ch = rowY[y] - rowY[y + 1];
      vbuf[o++] = X; vbuf[o++] = Yn; vbuf[o++] = -ch; vbuf[o++] = s; vbuf[o++] = 0;
      vbuf[o++] = X; vbuf[o++] = Yn; vbuf[o++] = -ch; vbuf[o++] = s; vbuf[o++] = 1;
    }
    const gx = b % bx, gy = (b / bx) | 0;
    blocks.push({
      first, count: o / 5 - first,
      w: lon0 + gx * BLOCK * res, e: lon0 + Math.min(nx, (gx + 1) * BLOCK) * res,
      s: lat0 + gy * BLOCK * res, n: lat0 + Math.min(ny, (gy + 1) * BLOCK) * res,
    });
  }

  // Cloud texture: alpha grows from 15 to 55 dBZ.
  const tex = new Uint8Array(nx * ny * 4);
  for (let i = 0; i < bytes.length; i++) {
    const v = bytes[i];
    const t = Math.max(0, Math.min(1, (v - 15) / 40));
    tex[i * 4 + 3] = v ? Math.round(255 * (0.25 + 0.75 * t) * (v >= 15 ? 1 : v / 15)) : 0;
  }
  // Cloud sheet as horizontal strips, so latitude stays right in Mercator.
  const strips = 40, cbuf = [];
  const X0 = (lon0 + 180) / 360 - O[0], X1 = X0 + nx * cw;
  for (let r = 0; r < strips; r++) {
    const ya = rowY[Math.round(r / strips * ny)], yb = rowY[Math.round((r + 1) / strips * ny)];
    const va = Math.round(r / strips * ny) / ny, vb = Math.round((r + 1) / strips * ny) / ny;
    cbuf.push(X0, ya, 0, 0, va, X1, ya, 0, 1, va, X0, yb, 0, 0, vb, X0, yb, 0, 0, vb, X1, ya, 0, 1, va, X1, yb, 0, 1, vb);
  }
  return { O, cLat, cw, vbuf, blocks, lines, tex, nx, ny, cloud: new Float32Array(cbuf), time: g.time };
}

export function attachRain(host) {
  const { map } = host;
  let geo = null, gl = null, rainP = null, cloudP = null, vb = null, cb = null, tx = null, dirty = false;
  let timer = 0, nextTry = 0, wasLive = false, inflight = false;

  const status = text => host.status && host.status(text);
  const hhmm = iso => { const m = /T(\d\d:\d\d)/.exec(iso || ''); return m ? m[1] : ''; };

  async function load() {
    if (inflight || Date.now() < nextTry) return;
    inflight = true;
    try {
      const res = await fetch(host.apiBase + '/api/radar', { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const g = await res.json();
      if (!geo || g.time !== geo.time) { geo = buildGeometry(g); dirty = true; map.triggerRepaint(); }
      status(`雷達回波 ${hhmm(geo.time)}（中央氣象署）`);
    } catch (e) {
      nextTry = Date.now() + RETRY_MS;
      console.info('Rain layer off:', e.message || e);
    } finally { inflight = false; }
  }

  // Poll only while the clock is on now, as Mini Tokyo 3D shows rain only in real-time mode.
  function tick() {
    const live = host.live() && !document.hidden;
    if (live && !wasLive) { load(); clearInterval(timer); timer = setInterval(load, POLL_MS); }
    if (!live && wasLive) { clearInterval(timer); timer = 0; status(''); map.triggerRepaint(); }
    if (live && wasLive && geo) status(`雷達回波 ${hhmm(geo.time)}（中央氣象署）`);
    wasLive = live;
  }
  setInterval(tick, 1000);
  document.addEventListener('visibilitychange', tick);

  // Keep the streaks falling smoothly while rain is on screen. Seen from straight above the fall is not visible, so the
  // rate follows the tilt: none when flat, up to host.fps() (30 by default) when tilted.
  let lastPaint = 0, drewRain = false;
  const anim = now => {
    const pitch = map.getPitch();
    const fps = pitch < 8 ? 0 : Math.min(host.fps ? host.fps() : 30, Math.round(30 * Math.max(1 / 3, Math.min(1, (pitch - 8) / 30))));
    if (wasLive && drewRain && fps > 0 && !map.isMoving()) {
      if (host.requestPaint) host.requestPaint(1000 / fps);
      else if (now - lastPaint >= 1000 / fps) { lastPaint = now; map.triggerRepaint(); }
    }
    requestAnimationFrame(anim);
  };
  requestAnimationFrame(anim);

  function upload() {
    dirty = false;
    gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, geo.vbuf, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, cb); gl.bufferData(gl.ARRAY_BUFFER, geo.cloud, gl.STATIC_DRAW);
    gl.bindTexture(gl.TEXTURE_2D, tx);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, geo.nx, geo.ny, 0, gl.RGBA, gl.UNSIGNED_BYTE, geo.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  const layer = {
    id: 'rain', type: 'custom', renderingMode: '3d',
    onAdd(_m, g) {
      gl = g;
      try { rainP = program(gl, RAIN_VS, RAIN_FS); cloudP = program(gl, CLOUD_VS, CLOUD_FS); }
      catch (e) { console.warn(e); rainP = null; return; }
      vb = gl.createBuffer(); cb = gl.createBuffer(); tx = gl.createTexture();
    },
    render(_g, args) {
      drewRain = false;
      if (!rainP || !geo || !wasLive) return;
      const M = args && args.length ? args : (args && args.defaultProjectionData ? args.defaultProjectionData.mainMatrix : null);
      if (!M) return;
      if (dirty) upload();
      const z = map.getZoom(), dk = host.dark();
      // MapLibre measures heights from the terrain at the map centre; Mapbox from sea level.
      const ce = !host.isMapbox && map.getTerrain && map.getTerrain() ? (map.transform && map.transform.elevation) || 0 : 0;
      const dz = -ce * MPU(map.getCenter().lat);
      const m = new Float32Array(16);
      for (let i = 0; i < 16; i++) m[i] = M[i];
      for (let r = 0; r < 4; r++) m[12 + r] = M[r] * geo.O[0] + M[4 + r] * geo.O[1] + M[8 + r] * dz + M[12 + r];
      const H = 0.0002 * Math.pow(2, z < 10 ? 10 - z : z < 14 ? 0 : 14 - z);

      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);

      // Cloud sheet: strongest when looking down from far away, gone once you are among the buildings.
      const flat = 1 - Math.min(1, map.getPitch() / 70);
      const ca = (0.35 + 0.35 * flat) * (1 - Math.max(0, Math.min(1, (z - 11) / 3)));
      if (ca > 0.01) {
        const L = cloudP.loc;
        gl.useProgram(cloudP.p);
        gl.uniformMatrix4fv(L.u_m, false, m); gl.uniform1f(L.u_h, H); gl.uniform1f(L.u_a, ca);
        gl.uniform3fv(L.u_col, dk ? [0.78, 0.82, 0.9] : [0.42, 0.48, 0.58]);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tx); gl.uniform1i(L.u_tex, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, cb);
        gl.enableVertexAttribArray(L.a_p); gl.vertexAttribPointer(L.a_p, 3, gl.FLOAT, false, 20, 0);
        gl.enableVertexAttribArray(L.a_uv); gl.vertexAttribPointer(L.a_uv, 2, gl.FLOAT, false, 20, 12);
        gl.drawArrays(gl.TRIANGLES, 0, geo.cloud.length / 5);
        gl.disableVertexAttribArray(L.a_p); gl.disableVertexAttribArray(L.a_uv);
      }

      // Streaks: more copies of each cell's streaks as you zoom in, only for blocks in view.
      if (geo.lines) {
        const copies = Math.max(1, Math.min(16, Math.round(Math.pow(2, z - 10))));
        const b = map.getBounds(), padX = (b.getEast() - b.getWest()) * 0.25, padY = (b.getNorth() - b.getSouth()) * 0.25;
        const W = b.getWest() - padX, E = b.getEast() + padX, S = b.getSouth() - padY, N = b.getNorth() + padY;
        const L = rainP.loc;
        gl.useProgram(rainP.p);
        gl.uniformMatrix4fv(L.u_m, false, m);
        gl.uniform1f(L.u_h, H); gl.uniform1f(L.u_len, H * 0.025); gl.uniform1f(L.u_cw, geo.cw);
        gl.uniform1f(L.u_time, (performance.now() * FALL) % 1000);
        gl.uniform4fv(L.u_col, dk ? [0.62, 0.66, 1, 0.55] : [0.22, 0.32, 0.62, 0.5]);
        gl.bindBuffer(gl.ARRAY_BUFFER, vb);
        gl.enableVertexAttribArray(L.a_c); gl.vertexAttribPointer(L.a_c, 3, gl.FLOAT, false, 20, 0);
        gl.enableVertexAttribArray(L.a_s); gl.vertexAttribPointer(L.a_s, 2, gl.FLOAT, false, 20, 12);
        for (let c = 0; c < copies; c++) {
          gl.uniform1f(L.u_copy, c);
          for (const k of geo.blocks) if (k.e >= W && k.w <= E && k.n >= S && k.s <= N) { gl.drawArrays(gl.LINES, k.first, k.count); drewRain = true; }
        }
        gl.disableVertexAttribArray(L.a_c); gl.disableVertexAttribArray(L.a_s);
      }
      gl.depthMask(true);
    },
  };

  map.addLayer(layer);
  tick();
  return { layer, refresh: tick, get grid() { return geo; } };
}
