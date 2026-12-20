# 臺北標線街景判讀：作業說明

每個工作階段讀一個批次（`batches.json`，B01–B40）。開工只要讀這份說明，再跑
`python3 scripts/taipei-sv-batch.py B05`。

## 檔案
- `{行政區}.json`：判讀目標（scripts/taipei-sv-targets.py 產生）。每筆有 id、key（區塊代碼）、dir（f／b）、heading、
  width、osm、sig、cam（有時另有 view、near：[經度,緯度,heading]）。相機在停止線上游 35 m、該方向車道中間，pitch -15、fov 90。
- `batches.json`：批次。phase 1 是有號誌的路口（B01–B34），phase 2 是其餘的（B35–B40）。一個 shot 是一張截圖，
  相機相距 15 m 內、方向差 20° 內的目標共用一張。
- `readings/{批次}.txt`：判讀原文。一個批次一個檔，例如 `readings/B05.txt`。
- `../../docs/data/taipei-marks/`：地圖讀的資料，由下面的指令產生，不要手改。

## 流程
1. `python3 scripts/taipei-sv-batch.py B05`：列出還沒讀的 shot，每行是 shot 編號、這張圖要讀的目標、站點（緯度,經度、heading、pitch、fov）。
2. 一次做 3 個 shot，每個是：到站點 → 等全景載完 → 截圖（scale 0.6）。每個 shot 只截一張；超過 6 車道才補一張。
3. 共用一張圖的目標，每個都要寫一段判讀。看不到的就寫 `?`，不要為了它補截圖。
4. 判讀直接追加到 `readings/B05.txt`，每讀完 10 段存一次，避免中斷時遺失。
5. 整批讀完後：
   - `python3 scripts/taipei-marks.py`：從所有 readings 重建每個行政區的 json。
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
T|車道或車道範圍|文字|字的近端離停止線公尺|字長   字長選填，預設 2.5；路名目測多為 1.2
?|看不清楚的部分，10 字以內
```
- T 只記路面上的指示字（公車專用、慢、停等）。不記路名或路線編號，也不要從街景標題補字。
- 車道序號左＝內側起算：雙向路從中心線起，單行道從左側起。
- 相機約在停止線前 35 m；判斷距離用白虛線，4 m 一段加 6 m 間隔，10 m 一組。
- 街景若落在對向車道或路口內，照看得到的讀，並在 `?` 註記（例如「街景在對向」）。

## 省 token 的規則
- 只回報數字和結果，不描述圖片，也不在對話裡複述判讀內容。
- 截圖一律 scale 0.6，不用 zoom，不 read_page。
- 不畫比對圖，不重建車道圖磚，不讀 roadmarks.js。整批讀完只跑第 5 步。
- 一個 shot 失敗（沒全景、載入失敗）就在每個目標寫 `?|無街景`，直接跳下一個，不重試。
