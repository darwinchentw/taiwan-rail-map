# 台灣列車動態地圖

台鐵、高鐵、捷運的列車動態地圖。地圖用 MapLibre，資料來自交通部 TDX：每天自動抓一次靜態資料（車站、路線形狀、時刻表），所以 TDX 用免費的基礎會員就夠。

```
docs/                 網站本體（GitHub Pages 從這裡發布）
  index.html          地圖頁；有 data/ 就用真實資料，沒有就用內建的示範資料
  data/               build-data.mjs 產生的 network.json、trips.json
scripts/build-data.mjs  抓 TDX → 轉檔
data/raw/             TDX 原始回應（不進 git，重新轉檔用）
.github/workflows/    每天自動更新資料
```

## 第一次設定

1. **申請 TDX 金鑰。** 到 https://tdx.transportdata.tw/register 註冊，等管理員審核通過後，到會員中心建立 API 金鑰（Client Id、Client Secret）。不用訂閱任何方案。
2. **在自己的電腦上試跑**（需要 Node.js 18 以上）：
   ```bash
   cp .env.example .env      # 填入 TDX_CLIENT_ID、TDX_CLIENT_SECRET
   npm run data              # 第一次約 30 次呼叫，間隔 13 秒，大約 7 分鐘
   npm run serve             # 打開 http://localhost:8000
   ```
   要用網頁伺服器開；直接雙擊 index.html 的話，瀏覽器不讓頁面讀 data/ 裡的檔案，會退回示範資料。
3. **放上 GitHub。**
   - 建一個 repo，把這個資料夾推上去（`.env` 已在 `.gitignore` 裡，不會被推上去）。
   - Settings → Secrets and variables → Actions → 新增 `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`。
   - Settings → Pages → Source 選「Deploy from a branch」，分支 `main`，資料夾 `/docs`。
   - Actions → 「更新列車資料」→ Run workflow，先手動跑一次。之後每天台灣時間 04:20 會自動跑。

## 呼叫次數（免費方案）

基礎會員每把金鑰每分鐘最多 5 次，腳本每次呼叫間隔 13 秒。

| 資料 | 端點數 | 多久抓一次 |
|---|---|---|
| 台鐵、高鐵當日時刻表 | 2 | 每天 |
| 台鐵車站／路線／站序／路線形狀 | 4 | 每 7 天 |
| 高鐵車站／路線形狀 | 2 | 每 7 天 |
| 每個捷運系統：車站／路線／站序／形狀／站間時間／班距 | 6 | 每 7 天 |

預設（北捷＋高捷）一個月大約 60 次每日呼叫加上 80 次左右的靜態呼叫。要加捷運系統，改 `.env` 或 GitHub Actions 變數 `METRO_OPERATORS`（例如 `TRTC,KRTC,TYMC,TMRT`）。

各方案的實際點數和價格以 [TDX 訂閱收費頁](https://tdx.transportdata.tw/pricing) 為準。

## 資料怎麼轉

- **路網：** 用每條線的站序，把相鄰兩站接成一個路段，再從 TDX 的路線形狀（WKT）切出兩站之間那一段，所以列車會沿著真實鐵軌走。切不出來（形狀缺漏、站離形狀超過 800 公尺）的話就用直線。
- **台鐵、高鐵班次：** 直接用當日時刻表。跨午夜的班次會自動處理。
- **捷運班次：** TDX 的捷運沒有逐班時刻，所以用「站間行駛時間＋班距」推算，畫面頁尾會註明。
- **路徑：** 自強號這類跳站停靠的車，兩個停靠站之間用最短路徑找出經過的路段。

## 如果轉檔結果怪怪的

`scripts/build-data.mjs` 裡的欄位名稱（`StationPosition`、`StopTimes`、`TravelTimes`…）是依 TDX 文件寫的，但我沒有用真的金鑰測試過。如果數量對不上或出錯：

1. 打開 `data/raw/` 裡對應的 JSON，對照 `normalize()` 用到的欄位名稱。
2. 修改後跑 `npm run data:offline`，只重新轉檔，不呼叫 TDX、不耗點數。

TDX 的 API 文件（Swagger）可以在 TDX 網站的「資料服務」頁面找到。

## 之後：即時誤點（要升級銅級）

台鐵即時誤點是 `/v3/Rail/TRA/TrainLiveBoard`，每 30 秒更新一次。做法是加一個小後端（例如 Cloudflare Worker）每 60 秒向 TDX 抓一次並快取，前端只向這個後端拿資料。前端不能直接呼叫 TDX，因為 Client Secret 會外洩，點數也會被使用者人數放大。

## 授權與標示

- 運輸資料：交通部 TDX，政府資料開放授權條款。網站上要標示資料來源。
- 底圖：OpenFreeMap © OpenStreetMap contributors。
