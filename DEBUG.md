# debug 分支

這個分支用來自由修改、測試，不會影響正式網站。

- GitHub Pages 只發布 `main` 分支，在這裡改的東西**不會**出現在網站上。
- 每天的自動更新排程也只在 `main` 跑。

## 在自己電腦上預覽

```bash
git checkout debug
npm run data      # 第一次需要先抓資料（要有 .env 金鑰）；已經有 docs/data/ 就可以跳過
npm run serve     # 打開 http://localhost:8000
```

`npm run serve` 只需要 Node.js，不用裝 Python。

## 除錯用的掛鉤

網址後面加上 `#debug` 再打開（例如 `http://localhost:8000/#debug`），按 **F12** 打開 Console，就可以用 `__rail` 取得內部物件：

| 指令 | 用途 |
|---|---|
| `__rail.map` | MapLibre 地圖物件，例如 `__rail.map.jumpTo({center:[121.517,25.048],zoom:17,pitch:60})` |
| `__rail.state` | 目前狀態（時間、速度、3D、地形…），例如 `__rail.state.t = 480` 跳到 08:00 |
| `__rail.TRIPS` | 所有班次 |
| `__rail.NET` | 路網（車站、路段、路線） |
| `__rail.where(trip, 分鐘)` | 某班車在某時間的位置 |
| `__rail.update()` | 立刻重畫列車 |

## 改好之後合併回正式網站

1. 到 GitHub repo 頁面，會看到「debug had recent pushes」的提示，按 **Compare & pull request**。
2. 確認改動後按 **Create pull request** → **Merge pull request**。
3. 合併後，網站會自動重新部署。
