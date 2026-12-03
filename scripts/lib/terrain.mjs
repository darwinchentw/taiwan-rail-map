// 讀 docs/terrain 裡的 Mapterhorn 地形圖磚（z12、512 像素、terrarium WebP），取樣方式和 MapLibre 顯示地形時一樣：
// 圖磚內座標 ×512 取整數像素，再對右、下相鄰像素做雙線性內插（跨圖磚時讀隔壁那塊）。
// 這樣算出來的地面海拔，就是網頁開啟地形時畫面上的那個地面。
// 解碼 WebP 需要 sharp 套件（npm install）

import fs from 'node:fs';
import path from 'node:path';

export class TerrainDEM {
  constructor(dir, z = 12) { this.dir = dir; this.z = z; this.n = 2 ** z; this.size = 512; this.tiles = new Map(); this.missing = new Set(); }
  static available(dir) { return fs.existsSync(path.join(dir, 'meta.json')) && fs.existsSync(path.join(dir, '12')); }
  px(lng, lat) {
    const N = this.n * this.size, x = (lng + 180) / 360 * N, s = Math.sin(lat * Math.PI / 180);
    return [x, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N];
  }
  keysFor(points) {
    const k = new Set();
    for (const [lng, lat] of points) {
      const [x, y] = this.px(lng, lat), tx = Math.floor(x / this.size), ty = Math.floor(y / this.size);
      k.add(tx + '_' + ty);
      // 靠近圖磚右、下邊緣時內插會用到隔壁那塊
      k.add((tx + 1) + '_' + ty); k.add(tx + '_' + (ty + 1)); k.add((tx + 1) + '_' + (ty + 1));
    }
    return k;
  }
  // 預先解碼需要的圖磚（sharp 只有非同步介面）
  async fetchAll(keys, log = console.log) {
    let sharp;
    try { sharp = (await import('sharp')).default; } catch { throw new Error('需要 sharp 套件解碼地形圖磚，請先在專案資料夾執行 npm install'); }
    let n = 0;
    await Promise.all([...keys].map(async k => {
      if (this.tiles.has(k)) return;
      const [x, y] = k.split('_'), f = path.join(this.dir, String(this.z), x, y + '.webp');
      if (!fs.existsSync(f)) { this.tiles.set(k, null); this.missing.add(k); return; }
      const { data, info } = await sharp(f).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const el = new Float32Array(info.width * info.height);
      for (let i = 0; i < el.length; i++) el[i] = data[i * 3] * 256 + data[i * 3 + 1] + data[i * 3 + 2] / 256 - 32768;
      this.tiles.set(k, { w: info.width, el }); n++;
    }));
    log(`地形：解碼 ${n} 塊圖磚${this.missing.size ? `（${this.missing.size} 塊不在範圍內）` : ''}`);
    return n;
  }
  pixel(gx, gy) {
    const S = this.size, t = this.tiles.get(Math.floor(gx / S) + '_' + Math.floor(gy / S));
    if (!t) return null;
    return t.el[(gy - Math.floor(gy / S) * S) * t.w + (gx - Math.floor(gx / S) * S)];
  }
  // 海拔（公尺）；沒有圖磚時回傳 null
  elev(lng, lat) {
    const [x, y] = this.px(lng, lat), x0 = Math.floor(x), y0 = Math.floor(y), u = x - x0, v = y - y0;
    const a = this.pixel(x0, y0), b = this.pixel(x0 + 1, y0), c = this.pixel(x0, y0 + 1), d = this.pixel(x0 + 1, y0 + 1);
    if (a == null || b == null || c == null || d == null) return a ?? b ?? c ?? d ?? null;
    return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
  }
}
