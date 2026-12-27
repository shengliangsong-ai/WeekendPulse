# Weekend Pulse — Offline GPS, Sync & Trip Video PWA

**Weekend Pulse** is an offline-first outdoor activity tracker and installable **iPhone / Android Home Screen PWA** built around a clean three-part workflow:

1. **Offline Recording:** Collect structured GPS tracks, elevation, speed, optional Web Bluetooth heart rate, and geo-tagged photos and video clips directly in browser **IndexedDB**.
2. **Phone-to-Computer Sync:** Move complete trips (with SHA-256 verification) from phone to computer using a temporary 6-digit **Transfer Relay** (QR code + chunked uploads up to **250 MB**) or portable **ZIP / GPX / JSON / PDF** exports.
3. **Video Generation, Showcase & YouTube Publishing:** Render a customizable fast-forward trip recap video in the browser (default **100×** speed scale), present the trip in a dynamic **Showcase View**, and upload directly to your own **YouTube** channel with auto-generated chapters.
4. **Live Walkie-Talkie & Multi-Cam Rooms *(Optional)*:** Coordinate group outings in real time with a push-to-talk audio channel (FIFO talk queue), room text chat, and up to **4 simultaneous live camera angles**.

> **Source Code & Clone:** [`https://github.com/shengliangsong-ai/WeekendPulse`](https://github.com/shengliangsong-ai/WeekendPulse)

---

## Core Features

### 1. Offline Field Recording (`Track` Tab)
- **Live GPS & Telemetry:** Uses `navigator.geolocation.watchPosition` with smoothing, accuracy filtering, auto-pause, Wake Lock, and crash/interrupt session recovery.
- **Elevation Sources:** Uses native GPS altitude when available, plus cached offline DEM tiles and optional server-proxied **Google Elevation API** backfill.
- **Full-Screen Camera & Zoom:** Single-stream `<video>` preview toggling cleanly into a full-screen modal (prevents iOS stream drop) with hardware/digital **1×–4× zoom** (preset chips, slider, pinch-to-zoom), front/rear camera flip, torch toggle (where supported), shutter flash, and MIME-aware media saving (`MP4` on iPhone Safari, `WebM` elsewhere).
- **Pocket Dim Mode:** OLED-friendly dark overlay that keeps GPS tracking and Wake Lock active while saving battery.
- **Optional Heart Rate, Live Power Meter, Manual Laps, Voice Splits, Simulator & Ghost Pacer:** Pairs Bluetooth LE heart rate monitors (`0x180D` / `0x2A37`), **cycling power meters (`0x1818` / `0x2A63`)**, and **cadence sensors (`0x1816` / `0x2A5B`)** via Web Bluetooth, supports one-tap **Lap** markers while recording, offers an opt-in **Voice Splits** toggle (`speechSynthesis`), includes a **Simulate Demo Route** button for indoor GPS/chart/video testing, and overlays any saved **Active Course** as a dashed route line on the map with live **On/Off Course** status, remaining distance, and **Ghost Pacer (±time)** delta.
- **Offline Map Packs:** Stores regional vector features (roads, trails, water) and elevation tiles locally so routes render without cell service.

### 2. End-to-End Encrypted Device Sync & Crew Federation (`Trips` Tab)
- **Unified `Sync Devices` Flow (Phone ↔ Computer ↔ Phone):** Works in all four directions with zero login over an **E2EE one-time HTTPS relay** (not BLE or Wi-Fi Direct; see `ARCHITECTURE.md` for trade-offs). **Receive (Show QR)** displays a one-time encrypted pairing QR (`/?pair=<id>#k=<key>&u=<token>`) with live auto-expiring countdown and one-tap **Share**; **Send Trips** supports scanning via hardware `BarcodeDetector` (with `jsQR` fallback, camera flip, dark-mode inversion, and **Scan Photo / Screenshot**), creating a one-time send QR/link (`/?sync=<code>#k=<key>&p=<token>`), **Select Unsynced** filtering (trips edited or with changed media automatically flip to **Edited**), optional **Include settings, gear & goals**, chunked uploads up to **250 MB** with automatic retries, request timeouts, **Cancel Upload**, **Screen Wake Lock**, an early size check with one-tap **Retry without videos**, **Cancel & Delete** revocation, and low-storage warnings at **≥80%**. Encryption keys stay inside the URL `#fragment` (never sent to the server); payloads are encrypted locally with **AES-256-GCM** (`WPENC1`) and deleted from the server only after a complete, uninterrupted download.
- **Selective Media & Storage Cleanup:** Toggle **Include videos** before transferring, and use one-tap **Clear Videos** buttons (with confirmation) to free phone storage after syncing.
- **Portable Exports, Imports, Merge & Backup Reminders:** Filter trips by **date range** (`Any Time / 7 Days / 30 Days / This Year`), batch **Delete** selected trips with a 6-second **Undo Delete** toast, export or import verified **ZIP** archives (grouped cleanly under **`Files & Backup ▾`** on `Trips` and **`Export ▾`** on each trip summary — with one-tap **Share** on ZIP, GPX, TCX, FIT, JSON, Story Card PNG, Splits CSV, and All Trips CSV), track **Last Backup** age with a gentle 14-day reminder nudge, select any 2 trips to **Merge 2 Trips** atomically (preserving all media & recomputing stats), import **GPX**, **TCX**, and binary **`.FIT`** files (Garmin/Wahoo/Coros/Suunto — incl. HR, cadence, power watts, elevation, sport, and calories), use **Log Activity** for manual workouts, use **Crop** to trim start/end points, and download **JSON**, **GPX** (incl. **Turn-Cue & Reverse Course GPX**), **TCX**, **FIT**, **PNG Story Card**, **Splits CSV**, **All Trips CSV**, or **PDF** trip summaries.
- **Training Insights, Wellness & Crew Hub:** Pre-ride **Sport & Gear** selector on `Track` with live pace for runs/hikes/walks across **10 sports** (`Ride`, `Run`, `Hike`, `Walk`, `E-Bike`, `Ski`, `Golf`, `Boat`, `Drive`, `Other`). Track **Wellness Check-In** (`Stress Reset`, `Joy`, `Monday Readiness`, 1–5) and optional **Blood Pressure (`mmHg`)** inside every trip, plus **Moving Time**, **Auto & Manual Laps**, **Grade-Adjusted Pace (GAP)**, **Relative Effort** + **12-Week Training Load Chart**, **12-Week Volume by Sport** stacked breakdown, **Fitness, Fatigue & Form (`CTL`/`ATL`/`TSB`)**, **Live BLE / `.FIT` Power Metrics (`NP`, `IF`, `TSS`, Cadence)** or physics-estimated **Power Curve (`5s`–`20m` & FTP)** using **Rider & Bike Weight**, **Calories**, and **RPE (1–10)**. Inspect per-mile/km **Splits**, **All-Time Distance Best Efforts Matrix** (`1 km`–`100 km`), **Auto-Detected Climbs** (`Notable` / `Cat 4`–`HC`) with **VAM (`m/h`)**, **Offline Route Sketcher** (unit-aware `mph`/`kmh`, inline Clear confirmation, click waypoints over cached map vectors & past trips → save as **Active Course**, download or **Share Turn-Cue GPX**), **Crew Hub** (link **BayPeloton** or **Weekend Pulse** friend URLs, sync `/api/team/feed`, export/**Share**/import `team-links.json`, and clone shared routes into your Active Course), **Follow as Course / Reverse**, **Matched Activities** with **side-by-side comparison**, **Local Personal Segments**, **HR / Power (Coggan Z1–Z7) / Speed Zones switcher**, **Longest Streak / Biggest Week / All-Time Totals**, **Weekly/Monthly/Yearly Goals**, **12-Week Consistency Calendar**, **Gear & Component Maintenance Tracker** (per-part mileage, wear bars, inline delete confirmations, and one-tap **Reset**), and a local **Personal Route Heatmap**.
- **Privacy Zones & Settings Backup:** Configure home/office circles in **Settings** (with inline delete confirmations) to automatically trim start/end GPS points from exported **GPX**, **TCX**, and **FIT** files while preserving complete raw tracks in IndexedDB. **Export / Share / Import Settings (JSON)** backs up preferences, goals, gear, privacy zones, and segments; **Protect Data** requests persistent browser storage; **Reset Preferences** restores defaults without wiping saved trips or media.

### 3. Media Gallery, Video Studio, Showcase & YouTube
- **Media Gallery (`Media` Tab):** Browse saved photos and clips with caption/trip search, **GPS filter** (`All / Has GPS / No GPS`), sorting (newest, oldest, largest file), filtered item count & size summary, multi-select batch **Share**, **Download**, **Move to trip…**, and **Delete** (with 6-second **Undo Delete** toast). Preview photos with **pinch/double-tap zoom (`1×–4×`)**, drag pan, **touch horizontal swipe**, **Move to trip** selector, clickable GPS Copy & Google Maps links, inline caption editing, keyboard navigation (`Esc` / arrows), and tap-outside-to-close.
- **Trip Video Studio (`Trips` → select trip):**
  - **Fast-Forward Pacing:** Default **100×** time scale (presets `10×`–`400×`, custom scale, or fixed length `12s`–`45s`), clamping route playback between 6s and 180s for reliable browser encoding.
  - **Full-Trip Elevation & Route Coloring:** Evenly downsamples the entire trip's elevation profile (start to finish) with a live cursor readout, and optionally color-codes the route line by **Speed** (`Slow → Fast`) or **Elevation** (`Low → Peak`) over cached offline map features.
  - **Selective Media Inclusion & Persistence:** Choose **All Captured**, **Photos Only**, **Selected Checkboxes** (per-item toggle on each media card), or **Map & Stats Only**. Nearby clustered photos/clips pick the closest match during route playback and play in a **full-frame outro slideshow** at the end. Generated videos are saved offline in **IndexedDB** (with one-tap removal).
  - **Audio, Notes & File Size Control:** Blend recorded clip audio with built-in or custom MP3 background music, edit persistent **Trip Notes**, cap output size (**Auto / 10 / 25 / 50 / 100 MB**) with pre-render bitrate estimation, and cancel renders cleanly at any time.
- **Dynamic Trip Showcase (`Showcase View`):** Editorial presentation template for any trip (`?trip=<id>&view=showcase` on the same device), displaying the saved or YouTube video, key metrics, interactive map + elevation/speed chart, chronological photo/clip timeline with telemetry, **Export HTML** (self-contained offline HTML report with embedded SVG route/charts & compact photo thumbnails), and PDF/print export.
- **YouTube Publishing:** Direct browser OAuth upload (in-memory token only) with **auto-generated chapter timestamps**, progress bar, **Cancel Upload**, expired-session recovery (**Reconnect Google**), automatic thumbnail resizing under YouTube's **2 MB limit**, and manual YouTube link saving when OAuth isn't configured.

### 4. Live Walkie-Talkie & Multi-Cam Rooms (`Live` Tab)
- **Unique Room Codes (`YYXXXXXX-N`):** Each device generates a persistent crypto-random prefix (2-digit year + 6 unambiguous base32 chars, >1 billion combinations/year) followed by sequential room numbers `-1`, `-2`, … (`Next Room` increments; `New prefix` rotates). Share rooms via one-tap **Invite Link** (`/?room=CODE`) or QR code.
- **Push-to-Talk Walkie-Talkie with Queue:** Server-authoritative single-speaker floor control with a **60-second safety lease**, live audio level meters, **Hold to Talk**, desktop `Space` shortcut, hands-free **Tap-to-Talk** toggle, speaker mute, and iOS **Enable Sound** unlock. If someone else is talking, others automatically enter a **FIFO wait queue** and receive the mic in order when the speaker releases or disconnects.
- **Room Text Chat:** Real-time WebSocket chat with idempotent message deduplication, rate limiting (6 messages per 4 seconds per user), a 100-message in-memory history buffer sent on join/reconnect, quick trail check-in buttons (`👍 Ready`, `✋ Wait up`, `🚴 On my way`, `⚠️ Regroup`), and one-tap **Export .txt** chat log download.
- **Remote Groups & Multi-City Simultaneous Events:** Groups in different cities or countries can join the same room to share live tracking progress side by side (optional city/group label, distance, speed, elevation gain, elapsed time, combined distance, **Post to Chat** summary, and **Export CSV** results) with zero GPS coordinate exposure. Tap **Start Together (5s)** for a server-synced UTC countdown across time zones (with an **Auto-start tracker** toggle).
- **One-Tap Room Switching:** Use **Recent Rooms**, the **Switch Room** header menu, or clickable **Join** buttons automatically detected inside chat messages to hop between rooms.
- **Up to 4 Simultaneous Live Video Angles:** Any **4 participants** can broadcast camera-only WebRTC video at the same time (with **Flip Cam** support). Everyone else can view all 4 angles simultaneously in a responsive grid or tap any stream to spotlight it. Voice stays on the push-to-talk channel to prevent multi-camera audio echo.
- **Optional Live Group Location Map:** Off by default for privacy. Turning on **Share My Location** grabs an immediate one-shot GPS fix and updates automatically while tracking (throttled and validated on the server) onto a lightweight SVG map with distance-to-teammates and automatic **Multi-City / Remote** labeling when pins span >50 km (zero Google Maps API quota usage).
- **Multi-Room Virtual Safe Teams (Up to 5 Simultaneous Rooms):** Join and stay connected to multiple team rooms at once (`Join & Keep Current`), switch your focused walkie-talkie/video/chat room with one tap, or leave any room individually. Unread badges and separation alerts stay live across all joined rooms simultaneously.
- **Team Chain Safety & Separation Alerts:** Models hikers sharing GPS as a peer-to-peer chain (`p1 ↔ p2 ↔ p3 … ↔ p20`) with a configurable safe hop range (`50 m`, `100 m`, `200 m`, `500 m`), highlights weak/bridge links whose break would split the group, and triggers a high-contrast **Walk Back** alert (with distance, compass bearing, haptic pulse, and optional spoken voice cue) if you or a teammate drift out of range. *Note: Web browsers require cell/Wi-Fi relay; true zero-LTE Wi-Fi Direct / Bluetooth multi-hop mesh requires a native Capacitor iOS/Android build implementing the `MeshRelay` plugin (Apple Multipeer Connectivity / Google Nearby Connections).*
- **Background Listening & Mini-Bar:** Switching between **Live** and **Track** keeps the room connection and audio listener active, displaying a persistent mini-bar (active speaker, live synchronized start countdown, unread message badge, quick mute, and one-tap return to **Live**).

#### Live Room Limits & Scaling Notes

| Metric / Scenario | Current Status | Details & Limitations |
| :--- | :--- | :--- |
| **Active rooms** | `40` max | Ephemeral in-memory state on the Node server (cleared on server restart). |
| **Participants per room** | `100` max | Hard-capped in `server.ts` (`MAX_PEERS_PER_ROOM`). |
| **Simultaneous video broadcasters** | `4` max | Strictly enforced server-side (`MAX_VIDEO_STREAMS_PER_ROOM`). |
| **PTT speaker lease / audio** | `60s` max | 16 kHz mono Int16 PCM over WebSocket; audio from non-speakers is dropped and rate-limited (`20` packets/sec). |
| **Chat history / length** | `100` msgs / `500` chars | Rate-limited to `6` messages per `4s` per participant. |
| **Small group (~2–10 viewers)** | **Works well today** | Peer-to-peer WebRTC uses Google STUN servers with zero extra media server cost. |
| **Medium event (~25–100 viewers)** | **Video does NOT scale P2P** | Chat and 1-speaker PTT audio support up to `100` people (~26 Mbps outbound on the server for 100 PCM listeners), **but P2P WebRTC video fails**: uploading 100 separate ~1 Mbps copies from a single phone requires ~100 Mbps mobile upload. A heads-up banner appears automatically once >10 people join. |
| **TikTok-scale (100–10,000+ viewers)** | **Needs SFU / relay** | Requires a dedicated media server or streaming service such as **LiveKit**, **Cloudflare Stream / Calls**, **Mux**, or **YouTube Live (RTMP/HLS)** so broadcasters upload **once** and the server fans out video to all viewers with optional recording/replay. |

Additional practical limitations:
- **Strict NATs / Firewalls:** Direct peer-to-peer WebRTC video uses STUN only (no TURN relay). Restrictive corporate Wi-Fi or certain cellular carriers may block direct video connections; audio and text chat continue over WebSocket.
- **Mobile Backgrounding & Battery:** Streaming live video and GPS simultaneously drains battery quickly and uses mobile data. On iOS Safari, locking the screen may suspend audio/camera capture.
- **Cross-Device Persistence:** Room messages and state are live-only (not stored in IndexedDB or a database).
- **Testing Status:** Multi-client WebSocket behavior (join/presence, PTT floor & FIFO queue, binary audio gating, duplicate chat rejection, 4-camera cap, and WebRTC signaling relay) has been verified with automated server tests. Real-world audio/video across multiple physical phones on cellular networks should still be field-tested before large events.

### 5. Child Safety Mode (`Album` Header Button)
- **Discreet Peaceful Photo Cover (Eyes-Free Trigger):** In Child Mode, the eyes-free trigger pad displays **only a peaceful nature photo** (`Morning Lake` or `Sunny Meadow`) with zero safety, GPS, recording, or alert text. Pressing and holding **1.5 seconds** *or* tapping **3 times quickly** anywhere on the photo silently starts GPS tracking, best-effort audio clips, and alerts the parent—expanding immediately into a **full-screen photo-only view** with **Screen Wake Lock** and the tab title disguised as **Photo Album**. Parent alert banners and recording strips are suppressed on the child device (and acknowledgement chimes respect **Silent Mode**). Tap the **top-right corner 5 times** (or press `Esc`) to exit full-screen view; tap **Options** (optionally protected by a **4-digit Album PIN** that auto-locks when backgrounded) to reveal parent setup, **Test GPS & Mic** pre-flight check, contact links, and `"I'm Safe / Stop Alert"`.
- **Automatic GPS Tracking & Resilient Parent Alerts:** Triggering starts GPS tracking automatically and notifies connected parents over `/ws/safety` using a private code (`SAFE-YYXXXXXX`). Active alerts automatically reassert after dead zones or server restarts (with instant reconnect on `online` and buffered latest coordinates). Built-in **Call Parent** (`tel:`) and **Text Parent Location** (`sms:` with Google Maps coordinate link) buttons provide carrier backup inside setup. Pin the **1-Tap Discreet Launch URL** (`/?safety=CODE&sos=1`) to an iPhone Action Button / Siri Shortcut or Android Home Screen to launch straight into the peaceful photo frame.
- **Parent Monitor (`/?safety=CODE`):** Shows a high-contrast active alert banner, audible chime, optional browser `Notification` API alert (including once per alert for late-joining parents), **Signal Stale** warning (>25s), live battery %, GPS accuracy, tracked distance, estimated movement speed (`Stationary` / `Walking` / `Fast / bike?` / `Vehicle?`), SVG breadcrumb trail map, **Copy Coords**, **Export GPX**, **Export Summary (.txt)**, optional **Call Child**, **Acknowledge Alert**, and **Clear Alert** (which automatically stops the child's microphone).
- **Best-Effort Rolling Audio Clips:** When microphone permission is granted, records rolling **15-second** clips (`audio/webm;codecs=opus` with `audio/mp4` fallback for iOS) and sends them strictly to parents (latest 12 clips retained in server memory for 2 hours, never re-broadcast on GPS ticks) with inline playback, **Latest** badge, **Download**, and **Download All**. Degrades gracefully to GPS-only tracking if microphone access is denied, interrupted by a call, or unsupported.

#### Honest Browser / PWA Safety Limitations
- While this app shows only a peaceful photo on screen, **iOS and Android display built-in OS location/microphone privacy dots** that no web app can hide.
- This is a best-effort check-in tool, **not a replacement for 911** or native OS Emergency SOS. A web/PWA app cannot silently wake a locked phone or guarantee background GPS/microphone capture after the screen locks on iOS Safari.
- Browser alerts and chimes require the **Parent Monitor tab to stay open** (or allowed browser notifications). Automatic SMS/push delivery to a completely closed parent phone requires external services (e.g., Twilio or Web Push VAPID). Always configure the **Call** and **Text Location** backup phone number.
- Safety room state, breadcrumbs, and rolling audio clips live in ephemeral server memory for up to **2 hours** (cleared on server restart).

---

## Weekend Pulse vs. Strava

| Feature | Weekend Pulse | Strava |
| :--- | :--- | :--- |
| **Pricing & Paywalls** | **Free & open-source**; all analytics unlocked | Free tier limited; full analytics/routes/heatmaps paid |
| **Privacy & Data Ownership** | **Local-first IndexedDB**; zero mandatory account; **Protect Data** persistent storage | Cloud-hosted social account; platform owns sync graph |
| **Offline Recording & Maps** | Offline vector packs + local GPS/DEM + **Pocket Dim Mode** + **Back-to-Start compass** + **wheel/pinch/keyboard zoom & scale bar** | Offline recording; maps/routes strongest on paid mobile app |
| **Activity Types, Wellness & Cues** | **10 sports** (`Ride`, `Run`, `Hike`, `Walk`, `E-Bike`, `Ski`, `Golf`, `Boat`, `Drive`, `Other`), **Wellness (1–5) & BP**, **Manual Log**, **Lap Button**, **Crop**, **Voice Splits**, **Course Overlay, Reverse GPX & Ghost Pacer** | 30+ sports, manual entry, crop, laps, route guidance & audio cues (no BP/wellness readiness) |
| **Splits, Power Curve & Form** | Splits, Laps, **All-Time PR Matrix**, **GAP**, **Rel. Effort + 12-wk load & sport breakdown**, **CTL/ATL/TSB**, **Live BLE / `.FIT` Power (`NP`/`IF`/`TSS`/Cadence) + Power Curve**, **Climbs (Cat 4–HC) + VAM**, **HR / Coggan Power Z1–Z7 / Speed Zones switcher** | Global segments, ANT+/BLE sensors & Fitness/Freshness |
| **Goals, PRs, Matches & Segments** | Goals, PR badges, **Longest Streak / Biggest Wk**, 12-wk grid, **Matched Activities + Side-by-Side Compare**, **Local Personal Segments** | Training log, challenges, clubs, matched routes & global leaderboards |
| **Gear / Component Tracking** | Bikes/shoes mileage, pre-ride gear picker, threshold alerts & **per-component wear bars with one-tap Reset** | Full component-level tracking & reminders |
| **Personal Route Heatmap & Sketcher** | Local SVG multi-trip overlay + unit-aware **Offline Route Sketcher** (`mph`/`kmh`, Turn-Cue GPX) — zero API quota | High-res global + personal vector heatmaps & paid route builder |
| **Privacy Zones (Start/End Trim)** | Applied to **GPX, TCX & `.FIT`** exports (raw DB preserved) | Applied server-side to public maps & shared activities |
| **Files & Backup, Sync & Share** | **E2EE `Sync Devices` QR pairing** (all 4 directions, `BarcodeDetector`/`jsQR` + photo scan, camera flip, chunk retries, Wake Lock, cancel/timeout, `Synced`/`Edited`/`Unsynced` tracking, one-time auto-delete, optional settings bundle), **GPX, TCX & binary `.FIT` import/export**, Turn-Cue & Reverse GPX, **Merge 2 Trips**, **PNG Story Card**, Splits/Trips CSV, **ZIP+SHA-256**, **Settings JSON backup/restore**, PDF + **one-tap Share sheet** | GPX, TCX, FIT, bulk archive export |
| **Media Gallery & Video Recap** | Pinch/swipe gallery, GPS filter, single/batch **Move to trip** + **100× map+photo+audio video studio + direct YouTube upload** | Photo/video feed attachments; no built-in map video renderer |
| **Group Comms & Discreet Safety** | **Walkie-talkie PTT, 4-cam WebRTC, Multi-Room Chain Safety, Crew Hub (`bay-peloton-feed-v1`), discreet Photo Album safety mode** | Beacon live tracking link (no walkie-talkie/video/discreet cover) |
| **UX, Safeguards & Accessibility** | Per-tab `ErrorBoundary`, **6s Undo Delete**, inline Delete/Clear/Reset confirmations, `prefers-reduced-motion`, `aria-live`, `aria-current`, Skip link & `@media print` | Mature native mobile UI & accessibility |
| **Social Graph, Watch & Native iOS** | Live BLE **HR, Power & Cadence** + manual `.FIT`/TCX/GPX import + **Crew Hub**; locked-screen GPS/CoreBluetooth on iOS requires **Capacitor / native build** | **Massive community, clubs, global segments, Garmin/Apple Watch auto-sync & native iOS/Android** |

**Where Weekend Pulse wins:** Privacy, zero subscription cost, local-first offline ownership, wellness/BP check-ins, built-in fast-forward trip video & YouTube studio, universal Share/JSON/ZIP portability, live walkie-talkie/multi-cam rooms, and discreet Photo Album safety mode.  
**Where Strava wins:** Global community/clubs, competitive segment leaderboards, automatic wireless watch/bike-computer cloud sync (Garmin, Wahoo, Coros, Apple Watch), ANT+ sensor support, native locked-screen iOS GPS/CoreBluetooth without a wrapper, and automatic cloud backup across devices.

> See **[`ARCHITECTURE.md`](./ARCHITECTURE.md)** for the full system diagram, **Architecture Comparison Table**, **Known Trade-Offs**, and **PWA vs. Capacitor vs. Pure Swift iPhone gap matrix** (also summarized in **[`IOS_BUILD.md`](./IOS_BUILD.md)**).

---

## Quick Start

### 1. Prerequisites
- **Node.js 22+** (`npm`)
- *(Optional)* A **Google Maps Platform API key** with the **Elevation API** enabled (used by `/api/elevation` for optional elevation backfill).
- *(Optional)* Firebase Web Auth credentials (`VITE_FIREBASE_*`) with Google Sign-In and **YouTube Data API v3** enabled for direct browser YouTube uploads.

### 2. Clone, Install & Configure
```bash
git clone https://github.com/shengliangsong-ai/WeekendPulse.git
cd WeekendPulse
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

### 4. Native iOS App (Capacitor)
This repo includes `capacitor.config.ts`, `src/services/nativeBridge.ts`, and helper scripts (`npm run cap:add:ios`, `npm run cap:sync`, `npm run cap:ios`) to compile the app into a native Xcode iOS project. See **[`IOS_BUILD.md`](./IOS_BUILD.md)** for Mac/Xcode steps, `Info.plist` permissions, `VITE_API_BASE_URL`, optional background GPS / CoreBluetooth / Multipeer plugins, and a comparison of **PWA vs. Capacitor vs. Pure Swift** native capabilities (also summarized in **[`ARCHITECTURE.md`](./ARCHITECTURE.md#6-what-gets-better-as-a-native-iphone-app)**).

---

## Server API Endpoints

| Endpoint | Method | Purpose |
| :--- | :--- | :--- |
| `/api/health` | `GET` | Health check returning `{ ok: true, app: 'weekend-pulse', version }` for Home Screen update checks. |
| `/api/elevation` | `GET` | Cached Google Elevation API proxy (`?lat=&lng=` or `?diagnostic=1`). |
| `/api/sync-relay` | `POST` | Single-request E2EE (`WPENC1`) or legacy ZIP upload (≤ 60 MB) with hashed upload/pickup tokens (30-min TTL). |
| `/api/sync-relay/init` | `POST` | Initializes a chunked relay upload session (up to 250 MB total) with hashed token auth. |
| `/api/sync-relay/:code/chunk` | `POST` | Uploads an individual binary chunk (≤ 8 MB) authenticated with `X-Upload-Token`. |
| `/api/sync-relay/:code/complete` | `POST` | Assembles chunks, validates `WPENC1`/ZIP header, and marks ready. |
| `/api/sync-relay/:code` | `GET` / `DELETE` | Rate-limited one-time pickup (`X-Pickup-Token`, auto-deletes after download) or sender revoke (`X-Upload-Token`). |
| `/api/sync-pair` | `POST` | Creates a 15-min receiver-QR pairing session using SHA-256 hashed upload/receive tokens. |
| `/api/sync-pair/:pairId/*` | `GET` / `POST` / `DELETE` | Token-gated pairing check (`/info`), single/chunked E2EE upload, status polling (`/status`), one-time `/download`, and cancel (`DELETE`). |
| `/ws/live-room` | `WS` | Real-time Live Room hub (presence, push-to-talk floor & queue, binary PCM audio, chat, and WebRTC video signaling). |
| `/ws/safety` | `WS` | Real-time Child Safety hub (eyes-free alert trigger, live GPS breadcrumbs, parent acknowledge/clear, and rolling 15s audio clips; 2h TTL). |

All relay files are stored temporarily in `data/sync-relay/`, rate-limited, path-confined, locked/deleted after 5 invalid token attempts, deleted immediately on download completion, and auto-pruned on expiry (max 20 active slots).

---

## Project Structure

```text
├── ARCHITECTURE.md                    # System diagram, Weekend Pulse vs. Strava architecture table & storage layout
├── server.ts                          # Express + Vite server (/api/*, /ws/live-room & /ws/safety WebSocket hubs)
├── src/
│   ├── App.tsx                        # App shell, 5-tab nav + Album/Safety Mode, ?sync=, ?room=, ?safety=, ?sos= deep-links
│   ├── types/
│   │   ├── tracking.ts                # TrackingSession, ActivityType, GearItem, TrainingGoals, PrivacyZoneConfig
│   │   ├── liveRoom.ts                # Shared Live Room WebSocket, PTT, chat & WebRTC signaling types
│   │   ├── safety.ts                  # Child Safety Mode alert, breadcrumb, audio clip & room state types
│   │   └── cycling.ts                 # Shared ElevationSample / LatLngPoint & legacy compatibility types
│   ├── components/
│   │   ├── TrackScreen.tsx            # Live GPS recording, full-screen zoom camera, flip/torch, dim mode
│   │   ├── TripsScreen.tsx            # Trip history, activity filters, CSV export, relay send/receive, QR code, ZIP/GPX sync
│   │   ├── TrainingInsightsPanel.tsx  # Goals & 12-week calendar, PR cards, gear tracker & local SVG personal heatmap
│   │   ├── TripSummaryView.tsx        # Trip studio: sport/gear/RPE, splits, best efforts, zones, TCX/GPX, video & YouTube
│   │   ├── TripShowcaseView.tsx       # Dynamic editorial trip template with video hero & moment timeline
│   │   ├── LiveRoomScreen.tsx         # Push-to-talk walkie-talkie + queue, chat & 4-angle WebRTC live video grid
│   │   ├── SafetyModeScreen.tsx       # Discreet Photo Album eyes-free trigger pad, parent monitor, SVG trail & audio clips
│   │   ├── MediaGalleryScreen.tsx     # Saved photos/clips gallery: pinch zoom, swipe, batch move/share/download, GPS filter, undo delete
│   │   ├── SettingsScreen.tsx         # Units, sensors, offline packs, privacy zones, JSON backup/restore, reset prefs & version updates
│   │   ├── OfflineTrailMap.tsx        # Offline vector & Google Map with wheel/pinch/keyboard zoom, scale bar & Speed/Elev coloring
│   │   ├── ErrorBoundary.tsx          # Per-tab crash guard with one-tap recovery back to Trips
│   │   ├── ElevationProfileChart.tsx  # Interactive elevation chart synced with map hover
│   │   ├── SpeedProfileChart.tsx      # Interactive speed chart synced with map hover
│   │   └── PWAInstallButton.tsx       # Home Screen install prompt & offline helper (Escape & backdrop dismissal)
│   └── services/
│       ├── sessionManager.ts          # GPS tracking state machine, auto-pause, Wake Lock & recovery
│       ├── gpsFilter.ts               # Filtering, distance/gain math, unit formatting
│       ├── fitParser.ts               # Zero-dependency binary Garmin/Wahoo/Coros .FIT file decoder
│       ├── stravaAnalytics.ts         # Splits, Laps, Climbs+VAM, GAP, Z1–Z7 Zones, Real/Est Power (NP/IF/TSS), CTL/ATL/TSB, Course/Ghost/Rev GPX, Sport Breakdown, PR Matrix & TCX/CSV exports
│       ├── indexedDb.ts               # Persistent IndexedDB storage (incl. lightweight key/cursor stats)
│       ├── liveRoomClient.ts          # WebSocket room client, PCM walkie-talkie audio & WebRTC video mesh
│       ├── safetyClient.ts            # /ws/safety client, haptic/alert chime, notifications & rolling audio capture
│       ├── mediaCaptureService.ts     # Camera stream, digital/hardware zoom, canvas recorder, imports
│       ├── offlineMapPackService.ts   # Cached offline vector trail/road/water features & DEM tiles
│       ├── elevationService.ts        # Multi-source elevation lookup & backfill
│       ├── geocodingService.ts        # Optional reverse geocoding for start/end addresses
│       ├── exifGps.ts                 # EXIF GPS extraction for imported photos
│       ├── shareHelper.ts             # Native Web Share sheet helper with automatic blob download fallback
│       ├── syncArchiveService.ts      # SHA-256 ZIP export/import (incl. recap video), GPX & chunked relay client
│       ├── pwaUpdate.ts               # Build version/buildTime metadata, /api/health check & safe cache reload
│       ├── tripHtmlExport.ts          # Standalone offline HTML showcase exporter
│       ├── tripPdfService.ts          # Printable PDF summary generator (incl. Trip Notes)
│       ├── videoGenerator.ts          # Canvas + MediaRecorder video renderer, size cap & YouTube chapters
│       ├── wearableBluetooth.ts       # Optional Web Bluetooth HR (0x180D) & Cycling Power (0x1818) client
│       ├── clipboard.ts               # Safe clipboard copy helper with fallback
│       └── youtubeAuth.ts             # In-memory Google OAuth, resumable upload, cancel & thumbnail resize
├── .env.example
└── metadata.json
```

---

## Privacy & Security Notes

- **Local-First Storage:** Trips, GPS points, photos, and videos stay in your browser's IndexedDB unless you explicitly export them, send them through the temporary 30-minute transfer relay, or upload a rendered video to your own YouTube channel.
- **Credentials & Tokens:** Server-side API keys stay in environment variables (`process.env`), and Google/YouTube OAuth access tokens are kept strictly in JavaScript memory (never written to `localStorage` or `sessionStorage`).
- **Temporary Relay Safeguards:** Relay uploads check ZIP magic bytes (`PK\x03\x04`), enforce size and rate limits, prevent path traversal, and auto-expire after 30 minutes.
- **Live Room Safeguards:** Room codes, names, and chat messages are sanitized and length-limited on the server; chat renders strictly as plain text; push-to-talk audio forwarding, the FIFO queue, and the 4-camera cap are all enforced server-side.
