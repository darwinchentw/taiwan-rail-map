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

---

## Data sources

- Transport data: Ministry of Transportation and Communications TDX (Open Government Data License)
- Base map, real tracks, tunnels/bridges: OpenFreeMap, OpenStreetMap © OpenStreetMap contributors (ODbL)
- Bridge and tunnel structures: National Land Surveying and Mapping Center, Ministry of the Interior (Open Government Data License, version 1.0)
- Terrain: Mapterhorn
