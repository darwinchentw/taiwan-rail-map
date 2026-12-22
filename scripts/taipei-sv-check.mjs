// Pictures and checks of the Taipei marks without a browser (procedure in data/taipei-sv/README.md).
//   node scripts/taipei-sv-check.mjs draw OUT.json name=lng,lat ...     the marks round each place, for taipei-sv-picture.py
//   node scripts/taipei-sv-check.mjs count                              stop lines, arrows and bad coordinates over a sample of places
// ROOT=dir reads another checkout, e.g. an export of the last commit: git archive HEAD docs package.json | tar x -C dir
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), ROOT = path.resolve(process.env.ROOT || HERE), D = ROOT + '/docs/data/';
const read = f => JSON.parse(fs.readFileSync(f)), m = await import('file://' + ROOT + '/docs/roadmarks.js');
const idx = read(D + 'taipei/index.json'), G = read(D + 'taipei-marks/glyphs.json'), MARKS = {}, J = fs.existsSync(D + 'taipei-marks/junctions.json') ? read(D + 'taipei-marks/junctions.json') : {};
for (const f of read(D + 'taipei-marks/index.json').files) Object.assign(MARKS, read(D + 'taipei-marks/' + f + '.json'));
for (const b of Object.values(MARKS)) for (const w of Object.values(b)) if (w.t) w.G = G.glyphs || G;
for (const its of Object.values(J)) for (const it of its) if (it[0] === 'tx') it[6] = G;
const marks = (c, radius) => { const T = idx.tile, a = Math.floor(c[0] / T), b = Math.floor(c[1] / T), city = [];
  for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) { const k = (a + i) + '_' + (b + j), p = D + 'taipei/' + k + '.json'; if (!fs.existsSync(p)) continue;
    const v = m.decodeCity(read(p), k, idx); if (m.addBlocks) m.addBlocks(v, J[k]); for (const l of v.l) if (l.code && MARKS[l.code]) l.mk = MARKS[l.code]; v.j = J[k] || []; city.push(v); }
  return m.buildMarks({ roads: [], points: [], osm: [], city, fit: 'survey', center: c, zoom: 18, radius }); };
const [cmd, out, ...P] = process.argv.slice(2);
if (cmd === 'draw') { const R = {}; for (const p of P) { const [n, q] = p.split('='), c = q.split(',').map(Number), M = marks(c, 120); R[n] = { c, stats: M.stats }; for (const k of ['surface', 'fills', 'lines', 'bays', 'walks']) R[n][k] = M[k].features; }
  fs.writeFileSync(out, JSON.stringify(R)); }
else if (cmd === 'count') { let stops = 0, arrows = 0, bad = 0; const T = read(HERE + '/data/taipei-sv/大安區.json').filter((_, i) => i % 7 === 0);
  for (const t of T) { const M = marks(t.cam, 350); stops += M.stats.stops; arrows += M.stats.arrows; for (const k of ['fills', 'lines']) if (/null|NaN/.test(JSON.stringify(M[k]))) bad++; }
  console.log(`${T.length} places: stops ${stops}, arrows ${arrows}, bad coordinates ${bad}`); }
else console.log('draw OUT.json name=lng,lat ... | count');
