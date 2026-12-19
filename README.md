# Weekend Pulse — Offline GPS, Sync & Trip Video PWA

**Weekend Pulse** is an offline-first outdoor activity tracker and installable **iPhone / Android Home Screen PWA** built around a clean three-part workflow:

1. **Offline Recording:** Collect structured GPS tracks, elevation, speed, optional Web Bluetooth heart rate, and geo-tagged photos and video clips directly in browser **IndexedDB**.
2. **Phone-to-Computer Sync:** Move complete trips (with SHA-256 verification) from phone to computer using a temporary 6-digit **Transfer Relay** (QR code + chunked uploads up to **250 MB**) or portable **ZIP / GPX / JSON / PDF** exports.
3. **Video Generation, Showcase & YouTube Publishing:** Render a customizable fast-forward trip recap video in the browser (default **100×** speed scale), present the trip in a dynamic **Showcase View**, and upload directly to your own **YouTube** channel with auto-generated chapters.

---

## Core Features

### 1. Offline Field Recording (`Track` Tab)
- **Live GPS & Telemetry:** Uses `navigator.geolocation.watchPosition` with smoothing, accuracy filtering, auto-pause, Wake Lock, and crash/interrupt session recovery.
- **Elevation Sources:** Uses native GPS altitude when available, plus cached offline DEM tiles and optional server-proxied **Google Elevation API** backfill.
- **Full-Screen Camera & Zoom:** Single-stream `<video>` preview toggling cleanly into a full-screen modal (prevents iOS stream drop) with hardware/digital **1×–4× zoom** (preset chips, slider, pinch-to-zoom), front/rear camera flip, torch toggle (where supported), shutter flash, and MIME-aware media saving (`MP4` on iPhone Safari, `WebM` elsewhere).
- **Pocket Dim Mode:** OLED-friendly dark overlay that keeps GPS tracking and Wake Lock active while saving battery.
- **Optional Heart Rate:** Pairs Bluetooth LE heart rate monitors via Web Bluetooth (`0x180D` / `0x2A37`).
- **Offline Map Packs:** Stores regional vector features (roads, trails, water) and elevation tiles locally so routes render without cell service.

### 2. Phone-to-Computer Sync (`Trips` Tab)
- **6-Digit Transfer Relay (`/api/sync-relay*`):** Sends selected trips from phone to computer via a temporary 30-minute verified ZIP bundle and QR code (`/?sync=123456`). Archives larger than 8 MB upload automatically in **4 MB chunks** (up to **250 MB** total) with live progress.
- **Selective Media & Storage Cleanup:** Toggle **Include videos in sync/ZIP** before transferring, and use one-tap **Clear Videos** buttons (with confirmation) to free phone storage after syncing.
- **Portable Exports & Imports:** Export or import verified **ZIP** archives, import **GPX** files, and download individual **JSON**, **GPX**, or printable **PDF** trip summaries.

### 3. Media Gallery, Video Studio, Showcase & YouTube
- **Media Gallery (`Media` Tab):** Browse saved photos and clips with caption/trip search, sorting (newest, oldest, largest file), MIME-aware download, file size badges, inline caption editing, keyboard preview navigation (`Esc` / arrows), and delete confirmation.
- **Trip Video Studio (`Trips` → select trip):**
  - **Fast-Forward Pacing:** Default **100×** time scale (presets `10×`–`400×`, custom scale, or fixed length `12s`–`45s`), clamping route playback between 6s and 180s for reliable browser encoding.
  - **Full-Trip Elevation & Route Coloring:** Evenly downsamples the entire trip's elevation profile (start to finish) with a live cursor readout, and optionally color-codes the route line by **Speed** (`Slow → Fast`) or **Elevation** (`Low → Peak`) over cached offline map features.
  - **Selective Media Inclusion & Persistence:** Choose **All Captured**, **Photos Only**, **Selected Checkboxes** (per-item toggle on each media card), or **Map & Stats Only**. Nearby clustered photos/clips pick the closest match during route playback and play in a **full-frame outro slideshow** at the end. Generated videos are saved offline in **IndexedDB** (with one-tap removal).
  - **Audio, Notes & File Size Control:** Blend recorded clip audio with built-in or custom MP3 background music, edit persistent **Trip Notes**, cap output size (**Auto / 10 / 25 / 50 / 100 MB**) with pre-render bitrate estimation, and cancel renders cleanly at any time.
- **Dynamic Trip Showcase (`Showcase View`):** Editorial presentation template for any trip (`?trip=<id>&view=showcase` on the same device), displaying the saved or YouTube video, key metrics, interactive map + elevation/speed chart, chronological photo/clip timeline with telemetry, **Export HTML** (self-contained offline HTML report with embedded SVG route/charts & compact photo thumbnails), and PDF/print export.
- **YouTube Publishing:** Direct browser OAuth upload (in-memory token only) with **auto-generated chapter timestamps**, progress bar, **Cancel Upload**, expired-session recovery (**Reconnect Google**), automatic thumbnail resizing under YouTube's **2 MB limit**, and manual YouTube link saving when OAuth isn't configured.

---

## Quick Start

### 1. Prerequisites
- **Node.js 22+** (`npm`)
- *(Optional)* A **Google Maps Platform API key** with the **Elevation API** enabled (used by `/api/elevation` for optional elevation backfill).
- *(Optional)* Firebase Web Auth credentials (`VITE_FIREBASE_*`) with Google Sign-In and **YouTube Data API v3** enabled for direct browser YouTube uploads.

### 2. Install & Configure
```bash
npm install
cp .env.example .env
```

Environment variables (see `.env.example`):
- `GOOGLE_MAPS_API_KEY` (or `VITE_GOOGLE_MAPS_API_KEY`) — Optional server-side key for `/api/elevation` proxy lookups.
- `APP_URL` — Hosted app URL (injected automatically in AI Studio).
- `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` — Optional client config enabling direct Google / YouTube OAuth uploads.

### 3. Run & Build
```bash
npm run dev    # Starts Express + Vite on http://localhost:3000
npm run lint   # Runs tsc --noEmit
npm run build  # Builds production assets
npm start      # Runs production server
```

---

## Server API Endpoints

| Endpoint | Method | Purpose |
| :--- | :--- | :--- |
| `/api/health` | `GET` | Health check returning `{ ok: true, app: 'weekend-pulse', version }` for Home Screen update checks. |
| `/api/elevation` | `GET` | Cached Google Elevation API proxy (`?lat=&lng=` or `?diagnostic=1`). |
| `/api/sync-relay` | `POST` | Single-request verified ZIP upload (≤ 60 MB) returning a 6-digit code (30-min TTL). |
| `/api/sync-relay/init` | `POST` | Initializes a chunked relay upload session (up to 250 MB total). |
| `/api/sync-relay/:code/chunk` | `POST` | Uploads an individual binary ZIP chunk (≤ 8 MB per chunk). |
| `/api/sync-relay/:code/complete` | `POST` | Assembles uploaded chunks, verifies ZIP magic bytes, and marks ready. |
| `/api/sync-relay/:code` | `GET` | Downloads the relayed ZIP archive to the receiving computer. |

All relay files are stored temporarily in `data/sync-relay/`, rate-limited, path-confined, and automatically pruned after 30 minutes (max 15 active slots).

---

## Project Structure

```text
├── server.ts                          # Express + Vite server (/api/health, /api/elevation, /api/sync-relay*)
├── src/
│   ├── App.tsx                        # App shell, tab navigation, ?sync= & ?trip=&view=showcase deep-links
│   ├── types/
│   │   ├── tracking.ts                # TrackingSession, GpsPointRecord, MediaRecord, VideoExportConfig
│   │   └── cycling.ts                 # Shared ElevationSample / LatLngPoint & legacy compatibility types
│   ├── components/
│   │   ├── TrackScreen.tsx            # Live GPS recording, full-screen zoom camera, flip/torch, dim mode
│   │   ├── TripsScreen.tsx            # Trip history, 6-digit relay send/receive, QR code, ZIP/GPX sync
│   │   ├── TripSummaryView.tsx        # Trip studio: map, charts, media filter, video studio & YouTube upload
│   │   ├── TripShowcaseView.tsx       # Dynamic editorial trip template with video hero & moment timeline
│   │   ├── MediaGalleryScreen.tsx     # Saved photos/clips gallery with search, sort, captions & keyboard preview
│   │   ├── SettingsScreen.tsx         # Units, sensors, offline packs, per-trip storage breakdown & version updates
│   │   ├── OfflineTrailMap.tsx        # Offline vector & Google Map renderer with Route/Speed/Elev coloring
│   │   ├── ElevationProfileChart.tsx  # Interactive elevation chart synced with map hover
│   │   ├── SpeedProfileChart.tsx      # Interactive speed chart synced with map hover
│   │   └── PWAInstallButton.tsx       # Home Screen install prompt & offline helper
│   └── services/
│       ├── sessionManager.ts          # GPS tracking state machine, auto-pause, Wake Lock & recovery
│       ├── gpsFilter.ts               # Filtering, distance/gain math, unit formatting
│       ├── indexedDb.ts               # Persistent IndexedDB storage for sessions, GPS points & media blobs
│       ├── mediaCaptureService.ts     # Camera stream, digital/hardware zoom, canvas recorder, imports
│       ├── offlineMapPackService.ts   # Cached offline vector trail/road/water features & DEM tiles
│       ├── elevationService.ts        # Multi-source elevation lookup & backfill
│       ├── geocodingService.ts        # Optional reverse geocoding for start/end addresses
│       ├── exifGps.ts                 # EXIF GPS extraction for imported photos
│       ├── syncArchiveService.ts      # SHA-256 ZIP export/import (incl. recap video), GPX & chunked relay client
│       ├── pwaUpdate.ts               # Build version metadata, /api/health update check & safe cache reload
│       ├── tripHtmlExport.ts          # Standalone offline HTML showcase exporter
│       ├── tripPdfService.ts          # Printable PDF summary generator (incl. Trip Notes)
│       ├── videoGenerator.ts          # Canvas + MediaRecorder video renderer, size cap & YouTube chapters
│       ├── wearableBluetooth.ts       # Optional Web Bluetooth heart rate monitor client
│       └── youtubeAuth.ts             # In-memory Google OAuth, resumable upload, cancel & thumbnail resize
├── .env.example
└── metadata.json
```

---

## Privacy & Security Notes

- **Local-First Storage:** Trips, GPS points, photos, and videos stay in your browser's IndexedDB unless you explicitly export them, send them through the temporary 30-minute transfer relay, or upload a rendered video to your own YouTube channel.
- **Credentials & Tokens:** Server-side API keys stay in environment variables (`process.env`), and Google/YouTube OAuth access tokens are kept strictly in JavaScript memory (never written to `localStorage` or `sessionStorage`).
- **Temporary Relay Safeguards:** Relay uploads check ZIP magic bytes (`PK\x03\x04`), enforce size and rate limits, prevent path traversal, and auto-expire after 30 minutes.
