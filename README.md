# Taiwan Train Map (台灣列車動態地圖): User Guide

**English** | [繁體中文](README.zh-TW.md)

Taiwan Train Map shows every scheduled train in Taiwan moving across a map, minute by minute. It covers Taiwan Railway (台鐵), High Speed Rail (高鐵) and the metro and light-rail systems: Taipei, New Taipei, Taoyuan Airport, Taichung and Kaohsiung. You can watch the trains in real time, replay any time of day, click a train to see where it's going, or ride along with it in 3D.

The map runs in a web browser, so there's nothing to install. It works on computers, tablets and phones.

> The interface is in Traditional Chinese. This guide gives each button's Chinese label so you can match it to the screen.

---

## The screen at a glance

| Where | What's there |
|---|---|
| **Top left** | The title, the system tabs (全部 / 台鐵 / 高鐵 / 捷運), the clock, and a count of trains running right now (運行中 N 列) for each system |
| **Right edge** | Map buttons: zoom in **+**, zoom out **−**, **3D**, **透** (underground view), **光** (sunlight), and the compass |
| **Right side** (a drawer at the bottom on phones) | The info card for the train or station you click |
| **Bottom** | The time controls: play/pause, the 24-hour timeline, the speed buttons and **現在** (Now). The data source and timetable date are shown below them. |

### What the map shows

- **Coloured lines** are the railway lines, in each system's colours: TRA blue, HSR orange, and each metro line in its own colour.
- **Dots** are trains. When you zoom in, they become train-shaped models whose length and car count match the real train.
- **Lines with a dark outline** are elevated or on an embankment. **Dashed lines** are underground.
- The map uses a dark theme automatically if your device is set to dark mode.

---

## Moving around the map

| To… | On a computer | On a phone or tablet |
|---|---|---|
| Move the map | Click and drag | Drag with one finger |
| Zoom | Scroll wheel, or **+** / **−** | Pinch, or **+** / **−** |
| Rotate and tilt | Right-click and drag, or hold Ctrl and drag | Twist or slide with two fingers |
| Face north again | Click the compass (red arrow) | Tap the compass |

---

## Choosing which trains to show

Use the tabs at the top left:

- **全部** (All): every system
- **台鐵** (TRA): Taiwan Railway only
- **高鐵** (HSR): High Speed Rail only
- **捷運** (Metro): metro and light rail only

The train count next to the clock always shows the totals for all three systems.

---

## Controlling time

When the map opens, it starts at the **current time in Taiwan** and runs in real time, so where a train sits on the map is where it should be according to the timetable.

| Control | What it does |
|---|---|
| ▶ / ⏸ (play/pause) | Starts or stops the clock. You can also press the **Space bar**. |
| Timeline (0–24) | Drag it to jump to any time of day, for example to see the morning rush hour at 08:00 or the last trains after midnight. |
| **1× 10× 30× 60×** | Playback speed. At 60×, one minute of train time passes every second. Choosing a speed also starts playback. |
| **現在** (Now) | Returns to the current time. |

---

## Looking up a train

Click (or tap) any train. A card opens with:

| Field | Meaning |
|---|---|
| **車型** (Rolling stock) | The type of train, such as EMU3000, Puyuma (普悠瑪), Taroko (太魯閣), Chu-Kuang (莒光) or HSR 700T |
| **編組** (Formation) | The number of cars and the train's total length |
| **車次 / 班次** (Train no. / Run) | The train number. Metro trains have no numbers, so the card shows which run of the day it is instead, for example "往淡水 今日第 35 班（共 180 班）" (to Tamsui, the 35th of 180 runs today). |
| **起訖** (From–To) | The starting and terminal stations with their times |
| **速度** (Speed) | Approximate current speed in km/h, or 停靠中 (stopped at a station) |
| **下一站** (Next stop) | The next station and the time it's due |
| **進度** (Progress) | How many stops the train has passed |

Below these, a status line says whether the train is running, stopped at a station, not yet departed or already at its terminus. The full list of stops follows: stations already passed are dimmed, and the next stop is highlighted.

Close the card with **×** or the **Esc** key.

### Following a train with the camera

The drop-down menu on the train card (跟車鏡頭) makes the camera follow the train:

| Option | Camera |
|---|---|
| 不跟車 | Don't follow |
| 跟車（自由視角） | Keep the train centred, but leave the angle and zoom to you |
| 車後 / 車前 | Low view from behind / in front of the train |
| 車後上方 / 車前上方 | Raised view from behind / in front |
| 直升機環繞 | Helicopter: circle slowly around the train |
| 空拍機 | Drone: closer, faster orbit |
| 自動運鏡 | Auto: the camera keeps changing its angle and height by itself |

Every option except the free view switches the map to 3D. Drag the map at any time to stop following. Your chosen camera is remembered for next time.

---

## Looking up a station

Click a station to see its departure board (即將發車): the next 14 departures in the coming 90 minutes, each with its train name, destination and time. Click a departure to open that train's card.

If nothing leaves in that window, the card says 接下來 90 分鐘沒有班次 (no departures in the next 90 minutes).

---

## 3D and display options

### 3D (3D view)

Tilts the map and adds terrain, 3D buildings, viaducts and bridges, and detailed train models. Buildings appear when you're zoomed in to street level. This needs an internet connection that can reach the map tile service. If it can't, a message says 3D buildings aren't available.

### 透 (Underground view)

Underground trains are semi-transparent by default. Turn on 透 to fade the ground, buildings and above-ground lines, and show underground tracks and trains in solid colour. This makes it easy to follow the metro under the city. Turn it off to return to the ground view.

### 光 (Sunlight)

Lights buildings, viaducts and trains according to the time on the clock: bright at noon, low warm light in the evening, dark at night. Try it together with a fast playback speed to watch a full day pass.

The 3D, 透 and 光 settings are remembered in your browser for next time.

---

## About the data

- **Timetables** come from the Ministry of Transportation and Communications' TDX open data platform and are **updated automatically every morning at 04:20**.
- **The footer shows the timetable date.** If it says 不是今天的時刻表 (not today's timetable), the daily update hasn't run yet or failed, and the map is showing an older day's schedule.
- **Positions follow the timetable, not live tracking.** Trains are placed where the schedule says they should be, so delays and cancellations aren't shown.
- **Metro times are estimated** from each line's published service intervals (捷運班次依班距推算), because TDX doesn't publish exact metro departure times.
- **Platform and track use inside stations is calculated** by the map's own scheduling model. It's a realistic estimate, not the railway's actual assignment.
- **Train colours are illustrative**, not official liveries.
- If the footer says 示範資料 (demo data), the real timetable couldn't be loaded and the map is showing sample trains with approximate times. Refresh the page or try again later.

---

## If something looks wrong

| What you see | What to do |
|---|---|
| The map stays on 正在載入地圖… (loading) | Check your internet connection and refresh the page. |
| 地圖函式庫載入失敗 (map library failed to load) | The map software couldn't be downloaded. Check your connection, then refresh. |
| The footer says 示範資料 (demo data) | The timetable didn't load. Refresh. If it persists, tell the site's maintainer. |
| The footer says 不是今天的時刻表 | Today's update hasn't arrived yet. The times shown are from the date in the footer. |
| No buildings appear in 3D | Zoom in further. If they still don't appear, your network may be blocking the map tile service. |
| Underground trains are hard to see | Turn on **透**. |
| The camera won't stop moving | Drag the map, or choose 不跟車 on the train card. |
| The map is slow on an older phone | Turn off **3D** and **光**, or choose one system with the tabs. |

---

## Data sources

- Transport data: Ministry of Transportation and Communications TDX (Open Government Data License)
- Base map, real tracks, tunnels/bridges: OpenFreeMap, OpenStreetMap © OpenStreetMap contributors (ODbL)
- Bridge and tunnel structures: National Land Surveying and Mapping Center, Ministry of the Interior (Open Government Data License, version 1.0)
- Terrain: Mapterhorn

---

**For maintainers:** to fetch the data and run the map on your own computer, see [SETUP.md](SETUP.md).
