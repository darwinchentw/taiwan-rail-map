# Taiwan Train Map: Setup Guide

Follow these steps to fetch the timetable data and preview the train map on your own computer, at no cost.

The process has three stages:

| Stage | What you do | Time |
|---|---|---|
| 1 | Register for a TDX account and get API keys | 10 minutes to fill in the form, then wait for approval |
| 2 | Install Node.js | 5 minutes |
| 3 | Fetch the data and preview the map on your computer | 15 minutes |

---

## Stage 1: Register for a TDX account and get API keys

1. Open https://tdx.transportdata.tw/register and sign up.
2. Click the link in the verification email.
3. **Wait for an administrator to approve the account.** You can't log in until it's approved; this usually takes a while, and you'll get another email when it's done.
4. Once approved, log in to TDX, go to the member centre and find the API key page (https://tdx.transportdata.tw/user/dataservice/key).
5. Create a key. Two strings appear on screen:
   - **Client Id** (looks like `xxxxx-12345678-abcd-...`)
   - **Client Secret** (a long random string)
6. Copy both and keep them in a text file for now. **Don't share the Client Secret or post it online.**

You don't need a paid plan; the default basic membership is enough.

---

## Stage 2: Install Node.js

1. Open https://nodejs.org, download the version marked **LTS**, and install it with the default options.
2. Check that it's installed:
   - **Windows**: press Start, search for "Command Prompt" or "PowerShell" and open it.
   - **Mac**: open Terminal (in Applications › Utilities).
3. Type this line and press Enter:
   ```
   node -v
   ```
   A version number of `v20.x.x` or newer means it worked. If you see "command not found", close the window, open it again and retry.

---

## Stage 3: Fetch the data and preview the map on your computer

### 1. Unzip the project

Unzip `taiwan-rail-map.zip` somewhere easy to find, for example a `taiwan-rail-map` folder on your desktop.

### 2. Create the key file `.env`

The folder contains a file called `.env.example`. Make a copy and rename it to `.env` (starting with a dot, with no other extension).

- **Can't see `.env.example` on a Mac?** In Finder, press `Cmd + Shift + .` to show hidden files.
- **Windows added `.txt` when renaming?** In File Explorer, open the View menu and tick "File name extensions", then make sure the name is `.env`, not `.env.txt`.

Open `.env` in Notepad (TextEdit on a Mac), paste the two keys from Stage 1 after the equals signs, and save:

```
TDX_CLIENT_ID=your Client Id
TDX_CLIENT_SECRET=your Client Secret
METRO_OPERATORS=TRTC,KRTC,NTMC,NTDLRT,NTALRT,TYMC,TMRT,KLRT
```

Don't put spaces around the equals signs.

### 3. Open the project folder in a terminal

- **Windows**: open the project folder, type `cmd` in the address bar at the top and press Enter. A Command Prompt opens in that folder.
- **Mac**: open Terminal, type `cd ` (cd followed by a space), drag the project folder from Finder into the Terminal window, and press Enter.

### 4. Fetch the data

The first time, install the packages (needed to decode terrain tiles) and download the terrain tiles (only needed once, about 50 MB):

```
npm install
npm run terrain
```

Then, each time you want to fetch data:

```
npm run data
```

- The first run takes about **7 minutes**, because the free plan allows only 5 calls a minute and the script paces itself. Lines such as `✓ tra-station` appear one by one as it goes.
- It has worked when you see a line like this at the end:
  ```
  Done: 1234 stations, 1300 segments, …; trips TRA 900, HSR 150, metro 2500
  ```
- The downloaded data is saved in `docs/data/`.

### 5. Preview the map

```
npm run serve
```

When you see "Open your browser at http://localhost:8000", open that address in your browser. If the footer at the bottom of the page names TDX as the data source and shows today's date, the map is using real data.

When you're done, go back to the terminal and press `Ctrl + C` to stop the preview.

**Note:** always open the map with `npm run serve`, not by double-clicking `index.html`. If you double-click it, the browser won't let the page read the data files and it falls back to demo data.

### If something goes wrong

| Message | Cause and fix |
|---|---|
| `TDX_CLIENT_ID or TDX_CLIENT_SECRET is missing` | `.env` isn't set up: check that the file is named `.env`, that it's in the top level of the project folder, and that the keys are pasted after the equals signs. |
| `Failed to get access token: HTTP 401` | The keys were pasted wrong, or the account hasn't been approved yet. Copy the keys again. |
| `Too many requests (429)` | The script waits 65 seconds and retries by itself; nothing to do. |
| `✗ metro-KRTC-…: HTTP 404` | TDX doesn't have this data; the script skips it and the rest is unaffected. |
| `Conversion produced no stations or trips` | The field names TDX returned don't match what the script expects. Paste the terminal output to Claude together with the relevant files from `data/raw/`. After it's fixed, run `npm run data:offline` to reconvert without calling TDX again. |
| Lines on the map are straight instead of following the tracks | The line shape data didn't match. Paste the start of `data/raw/tra-shape.json` to Claude. |

## Optional: Mapbox 3D city (with automatic fallback)

The map can use Mapbox GL JS with the Mapbox Standard style, which has Mapbox's 3D buildings and landmarks. If Mapbox can't start, the page falls back to MapLibre + OpenFreeMap, which is the setup used before this option existed. Mapbox can fail to start when there's no token, Mapbox refuses the token, the free allowance is used up, or the network is down.

1. Copy your public token from the [Mapbox Access Tokens page](https://console.mapbox.com/account/access-tokens/). It starts with `pk.`. Never use a token that starts with `sk.`.
2. In `docs/index.html`, find `const MAPBOX_TOKEN='';` and paste the token between the quotes.
3. Commit and push. GitHub Pages picks up the change.

Things to know:

- **The token is visible to anyone who opens the page source.** On a card-free trial account it can't be limited to your site's URL, so someone could copy it and use up your allowance. You won't be charged, because trial accounts have no payment method. The site switches to the fallback map instead.
- **Trial allowance:** 5,000 Mapbox map loads a month. Every page visit counts, including 2D-only visits.
- **When Mapbox refuses the token or the allowance is used up** (HTTP 401/402/403/429), each visitor's browser remembers this until midnight Taiwan time. Later visits that day go straight to the fallback, so they don't spend another map load.
- **Test the fallback:** open the map with `?engine=maplibre` added to the address.
- **Force a Mapbox retry today:** open it with `?engine=mapbox`.
- **In Mapbox mode, the Taoyuan Airport models are switched off.** Mapbox draws its own buildings there, and those can't be hidden one by one. The models still appear in the fallback mode.

---

## Live flights (optional): deploy the airspace Worker

Without this step the map shows **demo flights**. The Worker in `worker/` fetches live aircraft positions from adsb.lol (no key needed). TDX keys are optional: they add departure/arrival boards and each aircraft's route.

1. Create a free Cloudflare account at https://dash.cloudflare.com/sign-up.
2. In a terminal, open the `worker` folder and install its tools (wrangler needs Node 22.12 or newer):
   ```
   cd worker
   npm ci
   npx wrangler login
   ```
3. Deploy:
   ```
   npm run deploy
   ```
   It prints the Worker's address, for example `https://taiwan-rail-map-airspace.<your-name>.workers.dev`. Open `<address>/api/health` to check it answers.
4. Open `docs/index.html`, find `const AIRSPACE_API='';` and put that address between the quotes. Commit and push.

Live aircraft now work. The boards stay demo data until you add TDX keys.

### Adding TDX flight boards (optional)

The free TDX plan allows about **50 API calls a day per key**. The Worker is built for that:

- Visitors never cause TDX calls. A scheduled job (Cron Trigger) fetches all 17 airports' boards in 2 calls, every hour from 07:05 to 21:05 Taipei time: 30 calls a day, plus 2 calls once a week for airline and airport names.
- A daily counter refuses any call past `TDX_DAILY_LIMIT` (32, in `wrangler.toml`). The Worker uses the same TDX key as the daily train-data update (up to about 18 calls), so together they stay within 50.
- Boards can therefore be up to an hour old. Live aircraft positions are not affected (adsb.lol, every 8 seconds).

The Worker can use the same TDX key as the train-data update (the `TDX_CLIENT_ID` / `TDX_CLIENT_SECRET` GitHub secrets). Cloudflare cannot read GitHub secrets, so paste the same values again in step 2. If you later use a separate key, you can raise `TDX_DAILY_LIMIT` back to 50.

1. Create the KV store that holds the boards and the counter:
   ```
   npx wrangler kv namespace create EDGE_KV
   ```
   It prints an `id`. In `worker/wrangler.toml`, uncomment the `[[env.production.kv_namespaces]]` block and paste that id. The id is not a secret.
2. Store the keys as Worker secrets (paste each value when asked; nothing is shown as you paste):
   ```
   npx wrangler secret put TDX_CLIENT_ID --env production
   npx wrangler secret put TDX_CLIENT_SECRET --env production
   ```
3. Deploy again: `npm run deploy`.
4. The first boards appear after the next run at :05 past the hour (07:05–21:05 Taipei time). `<address>/api/health` shows `"fids":"tdx"`, when the boards were updated, and how many TDX calls were used today.

The deployed Worker only answers the GitHub Pages site (`https://darwinchentw.github.io`) and limits each visitor to 60 requests a minute.

**Live flights on your own computer (no Cloudflare account needed):** open two terminals. In the first, run `npm run dev` inside `worker/` and leave it running. In the second, run `npm run serve` in the project folder and open http://localhost:8000. When the page is opened from localhost it connects to the local Worker by itself; if that isn't running, it shows demo flights.

### Live rain (optional)

The map can show live rain from the CWA (Central Weather Administration) radar, the way Mini Tokyo 3D does: only while the clock is on the current time. Move the time bar away from now and the rain hides; press the clock button and it comes back. Without a key the map simply shows no rain.

1. Register at https://opendata.cwa.gov.tw (登入/註冊 → 氣象會員), then open 「API 授權碼」 and press 「取得授權碼」.
2. Store it as a Worker secret and deploy again:
   ```
   npx wrangler secret put CWA_API_KEY --env production
   npm run deploy
   ```
3. `<address>/api/health` shows `"cwaConfigured":true`, and `<address>/api/radar` returns the latest radar grid. The note at the bottom of the map shows 「雷達回波 HH:MM（中央氣象署）」 while rain is on.

The Worker fetches the radar grid (O-A0059-001, a new one every 10 minutes) at most once every 10 minutes, and only while someone has the map open, crops it to Taiwan, Penghu, Kinmen and Matsu, and caches it, so visitors never call CWA directly. Each grid is about 5 MB, so a full day of visitors uses at most about 144 fetches and 0.7 GB, within the 一般會員 allowance of 2 GB a day for file downloads (check it under 會員資訊 → 使用統計). Reading the ~5 MB grid takes about 10 ms of CPU; on the Workers Free plan (10 ms CPU per request) an occasional request may be cut off, in which case the rain simply stays off until the next try.

For local testing, add `CWA_API_KEY=...` to `worker/.dev.vars` (see `worker/.dev.vars.example`) before `npm run dev`.

### Rebuilding the aircraft layer

The aircraft code lives in `airspace/` (TypeScript) and is built into `docs/airspace/airspace.js`, which the page loads. After changing anything in `airspace/`:
```
cd airspace
npm install
npm test
npm run build
```
Then commit `docs/airspace/airspace.js` together with your changes. CI checks that the committed file is up to date.

---

## Data sources

- Transport data: Ministry of Transportation and Communications TDX (Open Government Data License)
- Aircraft positions: adsb.lol (ODbL)
- Radar: Central Weather Administration 雷達整合回波 (Open Government Data License). Rain rendering after Mini Tokyo 3D's precipitation plugin (MIT, Akihiko Kusanagi)
- Base map, real tracks, tunnels/bridges: OpenFreeMap, OpenStreetMap © OpenStreetMap contributors (ODbL)
- Bridge and tunnel structures: National Land Surveying and Mapping Center, Ministry of the Interior (Open Government Data License, version 1.0)
- Terrain: Mapterhorn
- Optional 3D city: Mapbox (© Mapbox, © OpenStreetMap)
