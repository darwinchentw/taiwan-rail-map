# 台灣列車動態地圖：操作教學

照著下面的步驟做，最後會得到一個公開網址的列車地圖，資料每天自動更新，不用花錢。

整個流程分成五個階段：

| 階段 | 做什麼 | 大約時間 |
|---|---|---|
| 一 | 申請 TDX 帳號和金鑰 | 填表 10 分鐘，審核要等 |
| 二 | 安裝 Node.js | 5 分鐘 |
| 三 | 在自己電腦上抓資料、預覽地圖 | 15 分鐘 |
| 四 | 把專案放上 GitHub | 15 分鐘 |
| 五 | 設定自動更新和網站 | 10 分鐘 |

---

## 階段一：申請 TDX 帳號和金鑰

1. 打開 https://tdx.transportdata.tw/register 註冊會員。
2. 到信箱點驗證信裡的連結。
3. **等管理員審核。** 審核通過前不能登入，通常要等一段時間，會再收到通知信。
4. 審核通過後登入 TDX，進入「會員中心」，找到「API 金鑰」的頁面（網址是 https://tdx.transportdata.tw/user/dataservice/key）。
5. 建立一組金鑰，畫面上會出現兩串文字：
   - **Client Id**（像 `xxxxx-12345678-abcd-...`）
   - **Client Secret**（一長串亂碼）
6. 把這兩串複製下來，先貼到記事本存著。**Client Secret 不要給別人看，也不要貼到網路上。**

不用訂閱任何付費方案，預設的基礎會員就夠用。

---

## 階段二：安裝 Node.js

1. 打開 https://nodejs.org ，下載標示 **LTS** 的版本，一路按「下一步」安裝。
2. 確認裝好了：
   - **Windows**：按開始鍵，搜尋「命令提示字元」或「PowerShell」打開。
   - **Mac**：打開「終端機」（在「應用程式 › 工具程式」裡）。
3. 輸入下面這行，按 Enter：
   ```
   node -v
   ```
   出現 `v20.x.x` 或更新的版本號就成功了。出現「找不到指令」的話，把視窗關掉重開再試一次。

---

## 階段三：在自己電腦上抓資料、預覽地圖

### 1. 解壓縮專案

把 `taiwan-rail-map.zip` 解壓縮到你找得到的地方，例如桌面上的 `taiwan-rail-map` 資料夾。

### 2. 建立金鑰設定檔 `.env`

資料夾裡有一個 `.env.example`。複製一份，改名為 `.env`（前面有一個點，沒有其他副檔名）。

- **Mac 看不到 `.env.example`？** 在 Finder 裡按 `Cmd + Shift + .` 顯示隱藏檔。
- **Windows 改名時多了 `.txt`？** 在檔案總管上方「檢視」勾選「副檔名」，確認檔名是 `.env`，不是 `.env.txt`。

用記事本（Mac 用「文字編輯」）打開 `.env`，把階段一的兩串金鑰貼在等號後面，存檔：

```
TDX_CLIENT_ID=你的 Client Id
TDX_CLIENT_SECRET=你的 Client Secret
METRO_OPERATORS=TRTC,KRTC
```

等號前後不要加空白。

### 3. 在命令列進入專案資料夾

- **Windows**：打開專案資料夾，在上方網址列輸入 `cmd` 按 Enter，會直接在這個資料夾開啟命令提示字元。
- **Mac**：打開終端機，輸入 `cd `（cd 後面有一個空白），把專案資料夾從 Finder 拖進終端機視窗，按 Enter。

### 4. 抓資料

第一次先安裝套件（解碼地形圖磚要用），並下載地形圖磚（只需要一次，約 50 MB）：

```
npm install
npm run terrain
```

之後每次抓資料：

```
npm run data
```

- 第一次大約要 **7 分鐘**，因為免費方案每分鐘只能呼叫 5 次，腳本會自動慢慢抓。過程中會一行一行出現 `✓ tra-station` 之類的訊息。
- 最後出現類似這行就成功了：
  ```
  完成：1234 站、1300 路段、…；班次 台鐵 900、高鐵 150、捷運 2500
  ```
- 抓下來的資料會放在 `docs/data/` 裡。

### 5. 預覽地圖

```
npm run serve
```

看到「打開瀏覽器到 http://localhost:8000」後，用瀏覽器打開這個網址。頁面最下面如果寫「資料來源：交通部 TDX · 時刻表 今天的日期」，就是在用真實資料了。

看完回到命令列，按 `Ctrl + C` 關掉預覽。

**注意：** 一定要用 `npm run serve` 開，不要直接雙擊 `index.html`。直接雙擊的話，瀏覽器不讓頁面讀資料檔，會變回示範資料。

### 出問題的話

| 訊息 | 原因和解法 |
|---|---|
| `缺少 TDX_CLIENT_ID 或 TDX_CLIENT_SECRET` | `.env` 沒建好：檢查檔名是不是 `.env`、是不是放在專案資料夾最上層、等號後面有沒有貼金鑰。 |
| `取得 Access Token 失敗：HTTP 401` | 金鑰貼錯，或帳號還沒審核通過。重新複製一次金鑰。 |
| `呼叫太頻繁（429）` | 腳本會自己等 65 秒重試，不用處理。 |
| `✗ metro-KRTC-…：HTTP 404` | TDX 沒有這項資料，腳本會跳過，不影響其他資料。 |
| `轉檔結果沒有車站或班次` | TDX 回傳的欄位名稱和腳本寫的不一樣。把命令列上的訊息貼給 Claude，並附上 `data/raw/` 裡相關的檔案內容。修好後執行 `npm run data:offline`，只重新轉檔，不會再呼叫 TDX。 |
| 地圖上的路線是直線、沒沿著鐵軌 | 路線形狀資料沒對上，一樣把 `data/raw/tra-shape.json` 的開頭一段貼給 Claude 看。 |

---

## 階段四：把專案放上 GitHub

這裡用 **GitHub Desktop**，不用學 git 指令。

1. 到 https://github.com 註冊帳號（有的話直接登入）。
2. 下載安裝 GitHub Desktop：https://desktop.github.com ，打開後用 GitHub 帳號登入。
3. 在 GitHub Desktop 選 **File › Add local repository**，選你的專案資料夾。
   - 它會說「這個資料夾不是 Git repository」，點 **create a repository**，再按 **Create repository**。
4. 左下角會看到一堆檔案。在 Summary 欄填「第一次上傳」，按 **Commit to main**。
5. 按上方的 **Publish repository**：
   - Name 填 `taiwan-rail-map`（或你喜歡的名字）。
   - **取消勾選「Keep this code private」**。免費帳號的 GitHub Pages 只能用公開的 repo。
   - 按 **Publish repository**。

**不用擔心金鑰外洩：** 專案裡的 `.gitignore` 已經排除了 `.env`，它不會被上傳。上傳完可以到 GitHub 網頁上看一下，檔案列表裡不應該有 `.env`。

---

## 階段五：設定自動更新和網站

以下都在 GitHub 網頁上操作，打開你的 repo（`https://github.com/你的帳號/taiwan-rail-map`）。

### 1. 把金鑰存進 GitHub

1. 點上方 **Settings**。
2. 左邊選 **Secrets and variables › Actions**。
3. 按 **New repository secret**：
   - Name：`TDX_CLIENT_ID`
   - Secret：貼上 Client Id
   - 按 **Add secret**
4. 再按一次 **New repository secret**：
   - Name：`TDX_CLIENT_SECRET`
   - Secret：貼上 Client Secret

名稱要一字不差，全部大寫。存進去之後別人看不到內容，連你自己也只能覆蓋、不能再看。

### 2. 允許自動更新寫回 repo

1. 還是在 **Settings**，左邊選 **Actions › General**。
2. 拉到最下面 **Workflow permissions**，選 **Read and write permissions**，按 **Save**。

### 3. 手動跑第一次資料更新

1. 點上方 **Actions**。如果看到要你啟用 workflow 的提示，按綠色按鈕啟用。
2. 左邊點 **更新列車資料**。
3. 右邊按 **Run workflow › Run workflow**。
4. 等大約 7 到 10 分鐘，出現綠色勾勾就成功了。紅色叉叉的話點進去看錯誤訊息，對照階段三的錯誤表，或貼給 Claude。

之後每天台灣時間清晨 04:20 會自動跑一次，不用再手動操作。

### 4. 開啟網站

1. **Settings › Pages**。
2. **Source** 選 **Deploy from a branch**。
3. **Branch** 選 `main`，旁邊的資料夾選 `/docs`，按 **Save**。
4. 等 1 到 2 分鐘重新整理頁面，上方會出現網址，像 `https://你的帳號.github.io/taiwan-rail-map/`。

打開這個網址就是你的列車地圖了，可以分享給別人。

---

## 之後想調整

- **加其他捷運系統**：在 GitHub repo 的 **Settings › Secrets and variables › Actions › Variables** 新增變數 `METRO_OPERATORS`，值填例如 `TRTC,KRTC,TYMC,TMRT`（TYMC 桃園機捷、TMRT 台中捷運、NTDLRT 淡海輕軌、KLRT 高雄輕軌）。每多一個系統，每週多 6 次呼叫。
- **修改地圖頁**：改 `docs/index.html`，在 GitHub Desktop 按 Commit，再按 **Push origin**，網站一兩分鐘後就會更新。
- **即時誤點**：要升級成 TDX 銅級方案（每月 200 元），並加一個小後端，之後再做。

## 實際軌道（軌島整理的股道與高程）

`data/railisland-tracks.json` 由 `node scripts/import-railisland.mjs` 產生，資料來自軌島（siriushsu/taiwan-rail-live）的 `rail-3d/physical/` 資料檔：OpenStreetMap 股道幾何，加上以國土測繪中心官方橋隧資料補正的結構與軌面高程。軌島授權條款第三節載明這些資料檔不在其原始碼授權內、各自適用原始來源授權，所以本檔以 ODbL 提供；只取資料，沒有使用軌島的程式碼。有這個檔時，建置不再向 Overpass 抓 OSM，也不自己求解軌道高度；刪掉它就回到下面的做法。

## 實際軌道（OpenStreetMap，備用）

抓資料時會另外從 OpenStreetMap（Overpass API，免費、不耗 TDX 點數，每 7 天抓一次）取得全台每一條實際軌道，包含車站股道、側線，以及每個節點的編號（才知道哪些軌道在道岔接在一起）。

- **列車在實際軌道上跑**：所有軌道在道岔、端點接成一張軌道網。每個區間的兩個行車方向，各自在軌道網上找出實際路徑：台鐵、高鐵靠左，捷運靠右；經過道岔最多轉 35 度，不能急轉或折返。每一節車廂都在真的軌道上，經過道岔就真的換軌。
- **車站停靠股道是推測的**：TDX 沒有月台資料，程式會選同一群平行軌道裡最靠行車側的那條，並優先選正線（非側線）。
- **找不到路徑時**（OSM 軌道斷掉、沒接好、或路網沒畫到），那個區間退回「沿路線中心線、往旁邊找最近的實際軌道貼過去」的方式。
- **3D 軌道照實際畫**：單線就一條、四線就四條，車站股道和側線也會出現（側線顏色較深）。高架橋面寬度依實際最外側的軌道決定。
- 軌道檔放在 `docs/data/tracks/`，切成約 5 公里見方的小區塊，網頁放大到街道層級時才載入畫面附近的區塊。

## 軌道高度

全台的 OSM 軌道當成一張網，一次求出每條軌道沿線的軌面海拔（`scripts/lib/grade.mjs`）：

- **地形**：Mapterhorn 地形圖磚（z0–12，terrarium 編碼），下載一份放在 `docs/terrain/`（`npm run terrain`）。網頁開啟地形時顯示的就是這一份，建資料時也用同樣的取樣方式讀它，所以畫面上的山坡和軌道、橋墩、隧道口會完全對齊。
- **控制點**：每個 OSM 節點（分岔、交會處由共用節點自然相連）、每 100 公尺一點、與其他軌道立體交叉的位置。
- **露天段**：目標高度＝地面＋結構高度（高架 8 公尺、OSM 層數 2 以上 15 公尺、路堤 4 公尺、地面 0）。依坡度上限（台鐵、高鐵 2.5%，捷運 4%）求出「不低於目標」和「不高於目標」兩條最平緩的剖面取中間，再沿網路平滑（約 ±250 公尺），最後確保高架至少離地 6 公尺、地面軌道不低於地表。
- **立體交叉**：上方的軌道至少比下方高 7 公尺，只抬上方，抬升量往兩側依坡度遞減。
- **隧道**：洞口接在洞外軌道的高度，洞內沿里程直線，但頭頂至少要有覆土（一般 8 公尺；都市地下 1／2／3 層為 10／18／26 公尺），坡度不超過上限。
- 列車路徑、軌道檔的高度都從這一份取，列車一定貼在軌道上。
- 這些都是依結構與地形推算的「合理值」，每段實際的高度與深度沒有公開資料。
- 網頁上地下的軌道和列車畫在實際深度、半透明；按「透」改成實色。

## 呼叫次數

預設（北捷＋高捷）每個月大約 140 次：時刻表每天 2 次，車站和路線形狀每 7 天約 20 次。免費方案就夠用。實際點數和價格以 [TDX 訂閱收費頁](https://tdx.transportdata.tw/pricing) 為準。

## 資料來源標示

- 運輸資料：交通部 TDX（政府資料開放授權條款）
- 底圖、實際軌道、隧道／橋梁：OpenFreeMap、OpenStreetMap © OpenStreetMap contributors（ODbL）
- 股道與軌面高程整理：軌島 Rail Island（siriushsu/taiwan-rail-live，資料檔）；橋隧結構：內政部國土測繪中心（政府資料開放授權條款第1版）
- 地形：Mapterhorn
