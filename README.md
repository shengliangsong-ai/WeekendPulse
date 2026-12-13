# Weekend Pulse — Weekend Team Sports Social, Health & Recharge PWA

**Weekend Pulse** is a free, owner-hosted web app and installable **iPhone Home Screen PWA** built for **weekend team sports social & work-life health balance**. Busy weeks deserve joyful recovery: gather friends on weekends for **Cycling, Hiking, Golf, Driving, Boating, Skiing, Running, or Other Sports**, log shared GPS routes and elevation climbs with **wearable heart rate & blood pressure health**, and start Monday recharged.

Instead of paying for a central database, **every crew member runs their own personal Weekend Pulse website + iPhone Home Screen app**:
- **Front-Page Weekend Sport Flashcards**: Launch straight into Live GPS or filtered session logs from one interactive flashcard per sport (front: sessions, miles, climbing `+ft`, avg `bpm` / `mmHg`; back: Google routing mode & wellness specs).
- **Wearable Biometrics Grounded in GPS & Elevation**: Stream live Heart Rate over **Web Bluetooth (`0x180D` / `0x2A37`)**, import **Apple Watch / Garmin / Strava GPX** files with `<gpxtpx:hr>` and blood pressure extensions, or log GPS/elevation-stamped **Heart Rate (bpm)** and **Blood Pressure (`SYS/DIA mmHg`)** check-ins to monitor cardiovascular recovery and work-life health balance.
- **Only you can update data on your website** (protected by a first-run **Owner Passcode** or `OWNER_PASSCODE` environment variable).
- **You upload weekend recap videos to your own YouTube account** directly from your browser via Google OAuth (complete with sport badge + HR/BP overlays).
- **Zero database fees**: All trips, routes, biometrics, and teammate links are stored as structured JSON files (`data/events/*.json`, `data/routes/*.json`, `data/teammates.json`) paired with browser **IndexedDB** for offline iPhone GPS recovery.
- **Federated Weekend Crew Hub**: Add links to friends' personal websites in **Team Hub**, sync everyone's public `/api/team/feed` (`bay-peloton-feed-v1`), and share combined group mileage, climbing, and joyful weekend recaps in one place.

---

## Features

- **Per-Sport Front-Page Flashcards & Mission Page**:
  - Dedicated interactive flashcards for **Cycling, Hiking, Golf, Driving, Boating, Skiing, Running, and Other Sport**, each showing live distance, climbing, and heart-rate/BP stats plus a card-flip specs view and 1-tap **Start GPS** / **Logs** launch.
  - Built-in **Mission** tab articulating open data ownership, wearable-terrain correlation, and $0/month sustainability.
- **Multi-Sport GPS + Multi-Modal Google Maps Routes & Elevation**:
  - Reads `navigator.geolocation.watchPosition` (coordinates + GPS altitude) and supplements missing/noisy altitude with **Google Maps Elevation API**.
  - Build and share custom routes using **Google Maps Routes API** (`BICYCLING` for cycling, `WALKING` for hiking/golf/running, `DRIVING` for road/canyon trips) and **96-sample elevation profiles**, or track freeform routes for boating, skiing, and custom sports.
- **Wearable Heart Rate & Blood Pressure Integration**:
  - Pair Bluetooth LE chest straps, armbands, or watches directly in Chrome/Android/desktop via **Web Bluetooth (`heart_rate` service `0x180D`)**.
  - Import GPX files exported from **Apple Health / Apple Watch / Garmin / Wahoo** (`<gpxtpx:hr>`, `<hr>`, `<sys>`, `<dia>`) and plot Heart Rate (bpm) right over the interactive Elevation Profile chart.
  - Record timestamped HR & Blood Pressure (`SYS/DIA mmHg`) check-ins pinned to exact GPS coordinates and elevation during live tracking.
- **100% Offline PWA & Vector Trail Map**:
  - Service Worker (`vite-plugin-pwa` + Workbox) precaches the app shell and `/api/*` data (`NetworkFirst`), paired with a **Prepare Offline** 1-tap pre-cache button.
  - Automatically falls back to an **Offline Vector Trail & GPS Map** with cached route elevation interpolation when cell service drops, and queues completed trips & biometrics into an **IndexedDB Outbox**.
- **In-Browser Telemetry Recap Video & Personal YouTube Upload**:
  - Renders a 1280×720 animated GPS trace + elevation profile + sport & wearable HR/BP overlay video in the browser using HTML5 Canvas + `MediaRecorder`.
  - Sign in with **your own Google / YouTube account** (with account switching) and upload straight to YouTube.
- **Searchable Archive, 100-Member Leaderboard & Owner Lock**:
  - Filter trips by sport, region, date, or YouTube video status (`GET /api/events?activity=...`), inspect elevation vs. HR/BP tables in **Event Detail**, and keep visitor views read-only via scrypt + HMAC Bearer authentication.

## API Cost & Per-Event Breakdown

For a typical weekly Saturday ride (**2.5–3 hours, 25–30 miles**), the real-world cost for your personal website / iPhone Home Screen app is **$0 per event ($0/month)** because every service either has no monetary fee or stays comfortably inside Google's free monthly usage caps.

### 1. Service-by-Service Pricing

| Service / API | Tier & Free Monthly Cap | Rate After Free Cap | When Weekend Pulse Calls It |
| :--- | :--- | :--- | :--- |
| **Maps JavaScript API** (*Dynamic Maps*) | **10,000** map loads / month (Essentials) | **$7.00** per 1,000 loads | Only when an online map view mounts (Live Ride tab, Route Builder, or Event Detail modal). Dashboard, Archive, Leaderboard, Team Hub, and offline vector map = **0 calls**. |
| **Routes API** (`Route.computeRoutes` *Essentials*) | **10,000** calls / month (Essentials) | **$5.00** per 1,000 calls | **1 call** only when clicking **Calculate Google Maps Route** to create a brand-new route. Re-riding or sharing saved routes = **0 calls**. |
| **Elevation API** (*Elevation*) | **5,000** calls / month (Pro) | **$5.00** per 1,000 calls | **1 call** (`96` path samples) per newly built route. During live tracking, it calls at most **once every 12 seconds** *only if* the phone is online **and** iPhone GPS `altitude` is unavailable (outdoors on iPhone, native GPS `altitude` is normally present → **0 calls**). Offline mode uses cached route elevation (**0 calls**). |
| **YouTube Data API v3** | **10,000** free quota units / day | **$0** (quota-limited) | Uploading a recap video (`videos.insert`) uses ~1,600 units (~6 uploads/day free per Google Cloud project). |
| **iPhone GPS, Video Render, IndexedDB & JSON Files** | Unlimited | **$0** | Runs 100% on-device / on your own host (`navigator.geolocation`, Canvas + `MediaRecorder`, IndexedDB, local `./data/*.json`). |

### 2. Estimated Cost Per Saturday Ride (4 Saturdays / Month)

- **Setup A — Each Rider Runs Their Own App + Own Project *(Recommended)***:
  - **Dynamic Maps:** ~1–3 loads/Saturday (~4–12/mo vs. 10,000 free) → **$0**
  - **Routes API:** 0–1 call/Saturday (~0–4/mo vs. 10,000 free) → **$0**
  - **Elevation API:** 0–1 call/Saturday when iPhone native GPS `altitude` is present (and even if missing for an entire 3-hour ride at 1 call / 12 sec = 900 calls/Saturday → 3,600/mo, still under the 5,000 free monthly cap) → **$0**
  - **YouTube Upload & Storage:** **$0**
  - **Total per Saturday event:** **$0.00**
- **Setup B — 100 Riders Share One Single Website & One API Key**:
  - **Dynamic Maps:** ~300 loads/Saturday (~1,200/mo vs. 10,000 free) → **$0**
  - **Routes API:** ~1–2 new routes/Saturday (~4–8/mo vs. 10,000 free) → **$0**
  - **Elevation API:** ~1–5 calls/Saturday when riders use native iPhone GPS `altitude` or offline cached trail mode (**$0**). *(Note: if 25+ riders simultaneously tracked live online without native GPS `altitude` for 3 hours, they could trigger ~22,500 calls/Saturday = ~90,000/mo → after the 5,000 free cap, ~$425/mo or ~$106/Saturday. Having each rider deploy their own copy avoids this completely.)*

### 3. Production Billing Notes

- Moving from a demo key to your own production Google Cloud project requires attaching a billing account (new Cloud accounts include a **$300 trial credit**), even when usage stays within the **$0** monthly free caps. Set a low Google Cloud billing alert (e.g., $1 or $5) for peace of mind.
- Official pricing references:
  - [Google Maps Platform Pricing](https://mapsplatform.google.com/pricing/?utm_campaign=gmp_mcp_codeassist_v1_aistudio)
  - [Google Maps Platform Core Services Pricing Sheet](https://cloud.google.com/maps-platform/pricing/sheet?utm_campaign=gmp_mcp_codeassist_v1_aistudio)
  - [Google Maps Billing & Pricing FAQ](https://developers.google.com/maps/billing-and-pricing/faq?utm_campaign=gmp_mcp_codeassist_v1_aistudio)

---

## How to Fork & Launch Your Own Site (First-Time Setup Only)

Each rider in the group gets their own personal website + iPhone Home Screen app. You only need to import from GitHub **once**:

1. **Fork the GitHub Repository**
   - Open this project's GitHub page and click **Fork** (top right) to create your own personal copy under your GitHub account.
2. **Load from GitHub into Google AI Studio (1st Time Only)**
   - Open [Google AI Studio](https://aistudio.google.com/) -> **Build**, choose **Import from GitHub** (or connect your GitHub account), and pick your forked repository.
   - AI Studio builds and hosts your personal copy automatically with its own live URL.
3. **Set Up Maps & Claim Your Owner Lock**
   - If prompted in AI Studio, accept the Google Maps setup (and optional YouTube OAuth if you want 1-tap YouTube uploads from your browser).
   - Open your live app URL, click **Claim Owner** in the top-right header, and choose your private **Owner Passcode** so all visitors are read-only and only you can edit your rides and routes.
4. **Install on Your iPhone & Link With the Team**
   - Open your live URL in iPhone **Safari** -> **Share** -> **Add to Home Screen**.
   - Share your website URL with your group so everyone can link each other in **Team Hub**.

---

## Weekly Workflow: Add a New Route or Clone a Teammate's Route

After your 1st-time setup, you never need to fork again. Each week, pick whichever method you prefer:

### Method 1: Directly in Your App (No AI Studio Needed)
1. Tap **Owner Lock** (top right) and enter your passcode.
2. Open **Live Ride -> Build Route**, enter your **Start**, **Climb/Scenic Waypoint**, and **Coffee Finish**.
3. Click **Calculate Google Maps Route** -> **Save & Share Club Route**, then tap **Share Route** to text the `?route=...` link to the group.

### Method 2: Just Open Google AI Studio & Paste a Prompt

Open your existing app project in Google AI Studio and paste either prompt below:

#### Prompt A — Add a Brand-New Multi-Sport Route
```text
Add a new multi-sport Bay Area route to my Weekend Pulse app:
- Sport / Activity: [Cycling / Hiking / Golf / Driving / Boating / Skiing / Running / Other Sport]
- Route Name: [e.g., Woodside Bakery to Skyline & Kings Mountain Loop]
- Region: [Marin / Peninsula / East Bay / San Francisco / South Bay]
- Meetup Spot: [e.g., Robert's Market, Woodside, CA]
- Route Stops: [Start location -> Climb / Scenic waypoint -> Finish]
- Target Trip: [~25-30 miles or trail distance]

Compute real path geometry and elevation samples using Google Maps Routes (BICYCLING / WALKING / DRIVING) & Elevation (never guess coordinates), save the route in server/seedData.ts and data/routes/, and make it available in the Dashboard flashcards and Live Track selector.
```

#### Prompt B — Clone Another Member's Route to Your Site
```text
Clone a route from my teammate's Weekend Pulse website onto my personal site:
- Teammate Website URL (or shared ?route= link): [PASTE TEAMMATE URL HERE]
- Route Name to Clone: [ROUTE NAME]

Fetch their public /api/routes JSON, copy that route's sport activityType, path, waypoints, distance, and elevation profile into my data/routes/ folder (and server/seedData.ts), and keep all my existing trips, biometrics, owner passcode, and teammate links intact.
```

---

## AI Prompt to Build From Scratch (Without Forking)

If someone wants to recreate the entire app from a blank Google AI Studio project instead of forking on GitHub, paste this prompt:

```text
Build a personal weekend team sports social web app and installable iPhone Home Screen PWA called "[MY NAME]'s Weekend Pulse" to help busy friends recharge outdoors and balance work life with personal health.

Core architecture & storage (keep it free, no Firestore or paid SQL DB):
- Use an Express + Vite + React + TypeScript + Tailwind CSS backend/frontend on port 3000.
- Store structured JSON files on disk in ./data/ (one JSON file per trip in data/events/*.json, routes in data/routes/*.json, group roster in data/riders.json, my profile in data/owner-profile.json, and teammate links in data/teammates.json).
- Cache routes, events, offline GPS breadcrumbs, and generated recap videos in browser IndexedDB.
- Enforce an Owner-Only write lock using a server-side OWNER_PASSCODE (or first-run "Claim Owner Passcode" UI with scrypt hashing + in-memory HMAC Bearer token) so visitors can view my trips and watch YouTube videos, while only I can edit or add sessions, routes, and crew links.

Maps, GPS & Elevation:
- Integrate Google Maps Platform (@vis.gl/react-google-maps) with Maps JavaScript API, AdvancedMarkerElement, Routes API (Route.computeRoutes with BICYCLING / WALKING / DRIVING), and Elevation API (ElevationService.getElevationAlongPath & getElevationForLocations).
- Read live iPhone GPS via navigator.geolocation.watchPosition, enrich altitude with Google Maps Elevation API, draw live elevation + heart rate charts, and include a Route Simulator.

Video Recap & Personal YouTube Upload:
- Generate an animated 1280x720 route flyover & elevation/HR recap video in-browser (Canvas + MediaRecorder).
- Allow signing in with my own personal Google / YouTube account (OAuth scopes youtube.upload and youtube.readonly, keeping the OAuth token strictly in JS memory with an option to switch accounts) and uploading directly to my YouTube channel, saving the YouTube watch link onto the event JSON.

iPhone PWA & Team Federation:
- Configure vite-plugin-pwa with 180x180 apple-touch-icon, 192x192 and 512x512 icons, and an explicit "Add to iPhone Home" guide in the UI.
- Include Front-Page Sport Flashcards, Searchable Past Sessions archive, 100-member Leaderboards, and a "Team Hub" tab.
- Expose a public read-only GET /api/team/feed JSON endpoint (schema: "bay-peloton-feed-v1") with my crew profile, totals, and recent YouTube links.
- In Team Hub, let me add links to my teammates' personal Weekend Pulse website URLs, sync their /api/team/feed safely (blocking private/loopback SSRF targets), combine our crew mileage/elevation totals, and export/import a team-links JSON file so our whole group stays connected.
```

---

## Quick Start (Local & Self-Hosting)

### 1. Prerequisites
- **Node.js 22+** (`npm`)
- A **Google Maps Platform API key** with:
  - Maps JavaScript API
  - Routes API
  - Elevation API
- *(Optional for direct browser YouTube uploads)* Set `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, and `VITE_FIREBASE_APP_ID` in Secrets / `.env` with Google Sign-In and YouTube Data API v3 enabled on your Cloud project.

### 2. Install & Configure Environment
```bash
git clone <your-fork-or-repo-url>
cd <repo-folder>
npm install
cp .env.example .env
```

Edit `.env`:
```env
VITE_GOOGLE_MAPS_API_KEY="YOUR_GOOGLE_MAPS_API_KEY"
APP_URL="https://your-deployed-site-url"
# Optional: set your owner passcode in env, OR leave empty to claim it in the UI on first launch
OWNER_PASSCODE="your-private-owner-passcode"
```

### 3. Run Locally
```bash
npm run dev
```
Open `http://localhost:3000`.

### 4. Production Build & Start
```bash
npm run build
npm start
```

---

## Installing on Your iPhone Home Screen

1. Open your deployed website URL in **Safari** on your iPhone (or tap **Add to iPhone Home** in the app's hero banner or **Team Hub**).
2. Tap the **Share** icon in Safari's bottom toolbar.
3. Scroll down and tap **Add to Home Screen** -> **Add**.
4. Launch **Weekend Pulse** from your Home Screen icon. Allow Location Services when starting a weekend session so Safari/PWA can read live GPS & elevation.

---

## Connecting Everyone's Apps Into One Team

1. Each rider forks/deploys their own personal copy of this app and sets their own **Owner Passcode** (so nobody else can overwrite their rides).
2. In **Team Hub**, unlock Owner mode and click **Edit Profile** to set your name, bike, pace group, and public app URL.
3. Click **Link Teammate** to add teammates' website URLs (or click **Import** using a shared `bay-peloton-team-links.json` file).
4. Click **Sync All** to pull each teammate's live totals and YouTube ride videos from their `GET /api/team/feed` endpoint.

---

## Project Structure

```text
├── server.ts                      # Express + Vite HTTP/WS server, structured JSON persistence, owner auth & /api/team/feed
├── server/
│   ├── seedData.ts                # Bay Area multi-sport seed routes, 100 members, and sample events
│   └── security.ts                # scrypt passcode claim/verify, HMAC Bearer tokens, SSRF URL validator
├── data/                          # Structured JSON files created at runtime (one JSON file per trip)
├── src/
│   ├── App.tsx                    # Top-level app shell, Google Maps APIProvider, responsive nav
│   ├── types/cycling.ts           # ActivityType, BiometricSample, CyclingRoute, RideEvent, OwnerProfile types
│   ├── components/
│   │   ├── DashboardView.tsx      # Front-page per-sport flashcards, club totals, weekly chart & recent recaps
│   │   ├── LiveRideTracker.tsx    # Multi-sport GPS, Web Bluetooth HR, BP check-ins, GPX & Google Routes builder
│   │   ├── EventsArchiveView.tsx  # Searchable multi-sport trip history + JSON/GPX export/import
│   │   ├── EventDetailModal.tsx   # Map, dual elevation/HR chart, BP correlation, Canvas video & YouTube upload
│   │   ├── LeaderboardView.tsx    # 100-member roster & sortable rankings
│   │   ├── TeamHubView.tsx        # Personal site profile, owner lock, backup/restore & federated node links
│   │   ├── MissionView.tsx        # Platform mission, wearable telemetry philosophy & heritage pace groups
│   │   ├── ArchitectureModal.tsx  # In-app system architecture, prompt library & API cost breakdown
│   │   ├── OwnerAuthModal.tsx     # First-run owner passcode claim & unlock dialog
│   │   ├── PWAInstallButton.tsx   # iPhone Home Screen install modal & offline banner
│   │   ├── BayAreaMap.tsx         # Google Maps JS API, Routes API & Elevation API hooks
│   │   └── ElevationProfileChart.tsx  # Interactive elevation + Heart Rate (bpm) overlay chart
│   └── services/
│       ├── wearableBluetooth.ts   # Web Bluetooth GATT Heart Rate (0x180D / 0x2A37) streaming client
│       ├── indexedDb.ts           # Offline caching for routes, events, GPS/biometric drafts & video blobs
│       ├── ownerSession.ts        # In-memory Bearer token session & ownerFetch wrapper
│       ├── youtubeAuth.ts         # Personal Google Sign-In & YouTube resumable upload
│       ├── videoGenerator.ts      # 1280x720 Canvas + MediaRecorder recap generator (with sport & HR/BP HUD)
│       └── geoUtils.ts            # Haversine distance, climb gain, GPX <hr>/<sys>/<dia> parser & exporter
└── .env.example
```

---

## Security Notes

- **API Keys & Secrets**: Private credentials (`OWNER_PASSCODE`, `OWNER_SESSION_SECRET`) remain strictly on the server via environment variables; the public Google Maps browser key should be restricted to your HTTP referrers and the Maps JS, Routes, and Elevation APIs.
- **Owner Write Protection**: All mutating endpoints (`POST`/`PATCH`/`DELETE`) verify a server-signed HMAC Bearer token kept strictly in browser JS memory.
- **SSRF & URL Validation**: Teammate website links and YouTube URLs are validated (`http:` / `https:` only), and server-side team feed syncing resolves DNS and blocks loopback, private, and link-local network addresses.
