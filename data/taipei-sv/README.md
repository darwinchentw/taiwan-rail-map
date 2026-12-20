# 臺北標線街景判讀：作業說明

每個工作階段讀一個批次（`batches.json`，B01–B40）。開工只要讀這份說明，再跑
`python3 scripts/taipei-sv-batch.py B##`（B## 換成本次批次）。

## 檔案
- `{行政區}.json`：判讀目標（scripts/taipei-sv-targets.py 產生）。每筆有 id、key（區塊代碼）、dir（f／b）、heading、
  width、osm、sig、cam（有時另有 view、near：[經度,緯度,heading]）。相機在停止線上游 35 m、該方向車道中間，pitch -15、fov 90。
- `batches.json`：批次。phase 1 是有號誌的路口（B01–B34），phase 2 是其餘的（B35–B40）。一個 shot 是一張截圖，
  相機相距 15 m 內、方向差 20° 內的目標共用一張。
- `readings/{批次}.txt`：判讀原文。一個批次一個檔，例如 `readings/B04.txt`。
- `../../docs/data/taipei-marks/`：地圖讀的資料，由下面的指令產生，不要手改。
- 人工比對：地圖網址加 `#sv=中正-158`（用判讀的 `C|` 位置，沒有就用目標原本的相機位置，加上目標的 heading），或 `#sv=緯度,經度,heading`。相機放到跟街景
  同一點、pitch -15、眼高 2.5 m；Mapbox 垂直視角上限 60°，橫向畫面的左右會比街景的 90° 窄一些。同一頁可在主控台連續呼叫 `svTarget('中正-159')`，不會多算 Mapbox 載入。

## 流程
1. `python3 scripts/taipei-sv-batch.py B##`：列出還沒讀的 shot，每行是 shot 編號、這張圖要讀的目標、站點（緯度,經度、heading、pitch、fov）。
2. 一次做 3 個 shot，每個是：到站點 → 等全景載完 → 截圖（scale 0.6）。   全景實際所在的位置（常和站點差幾公尺）寫成 `C|`。全景還沒載完、截到模糊縮圖時，那段不寫 `C|`，看得清楚的照讀。
3. 共用一張圖的目標，每個都要寫一段判讀。看不到的欄位整行省略、原因寫在 `?|`，不要為了它補截圖。
4. 判讀直接追加到 `readings/B##.txt`，每 5 個 shot 用一次 Bash 寫入，不要每張各寫一次。
5. 整批讀完後（第一次先 `pip install --break-system-packages shapely`，字形腳本需要）：
   - `python3 scripts/taipei-marks.py`：從所有 readings 重建每個行政區的 json。任何一筆有錯就整個退出、什麼都不寫，要改到沒有錯誤訊息為止。
     它會用 `C|` 算全景離目標相機的偏移，印出 `check 目標: …`。這些目標回頭看一下判讀，尤其是可能在對向的。
   - `python3 scripts/taipei-glyphs.py /usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc 3`：重建字形。
6. commit：author 和 committer 都是 `darwinchentw <98590696+darwinchentw@users.noreply.github.com>`，
   不加 Co-Authored-By 或任何 Claude 字樣。推送前先問。
   若 push 被拒：`git pull --rebase`；docs/data/taipei-marks 有衝突就丟掉兩邊的版本，重跑第 5 步再繼續。
   readings 檔是各批次分開的，不會衝突。

## 判讀格式（每個目標一段，不要解釋）
```
#id
N|車道數
K|各車道種類，左到右：G 一般、B 公車、M 機車、R 右轉專用
A|各車道箭頭：S L R SL SR U -
D|分隔線，車道數+1 條（含兩側）：D 白虛線、W 白實線、WW 雙白、YY 雙黃、Y 黃虛線、ISL 分隔島、E 路緣
S|停止線離斑馬線的公尺數
Z|種類|起始車道-結束車道|起點公尺|終點公尺      CH 槽化線、MB 機車停等區、LT 待轉區（上游為負）
T|車道或車道範圍|文字|字的近端離停止線公尺（上游為負）|字長   字長選填，預設 2.5；路名目測多為 1.2
C|實際全景的緯度,經度（選填）
?|看不清楚的部分，10 字以內
```
- 列表用逗號分隔：`K|G,G,G`、`A|SL,S,SR`、`D|ISL,D,D,E`。
- 不知道的值整行省略，不要寫 `N|?`、`S|?`。N、K、A、D 一定要有；某車道箭頭看不清就填 `-`，某條分隔線看不清就填最可能的那種，並在 `?|` 註記。
- 停止線不在畫面內就省略 S，不要估。
- T 只記路面上的指示字（公車專用、慢、停等）。不記路名或路線編號，也不要從街景標題補字。
- 車道序號左＝內側起算：雙向路從中心線起，單行道從左側起。
- 相機約在停止線前 35 m；判斷距離用白虛線，4 m 一段加 6 m 間隔，10 m 一組。
- 街景若落在對向車道：自己這一側的 N、K、D 看得清楚才寫，並在 `?` 註記「街景在對向」。
- 有全景但讀不到這個目標（街景在路口內、只拍到外側機慢車道、對向看不清）：這個目標整段不寫，留給之後重讀。
  不要寫 `?|無街景`，那只用在真的沒有全景（或只有使用者上傳照片）的情況。

## 省 token 的規則
- 只回報數字和結果，不描述圖片，也不在對話裡複述判讀內容。
- 截圖一律 scale 0.5，不用 zoom，不 read_page。
- 判讀時不截自己的地圖；比對由人用 `#sv` 做，或每批最多抽查 3 個。
- 不畫比對圖，不重建車道圖磚，不讀 roadmarks.js。整批讀完只跑第 5 步。
- 一個 shot 失敗（沒全景、載入失敗）就在每個目標寫 `?|無街景`，直接跳下一個，不重試。
