# Weekend Pulse — System Architecture & Comparison vs. Strava

Weekend Pulse is a **local-first, offline-capable PWA** paired with a **stateless, ephemeral Node.js relay & WebSocket server**. Unlike cloud-centric fitness platforms such as Strava, every trip record, GPS track, media blob, split calculation, PR, and video render executes on the user's own device with zero mandatory account or database.

---

## 1. High-Level Architecture Diagram

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                        Browser / Home Screen PWA                           │
│                                                                            │
│  UI Screens (React 19 + Tailwind v4)                                       │
│   ├─ TrackScreen         (Live GPS, BLE HR/PWR/CAD, Course, Laps, Dim)     │
│   ├─ TripsScreen         (History, Log Activity, GPX/TCX/FIT, Insights)    │
│   ├─ TripSummaryView     (Map, Charts, Auto-Laps, Turn GPX, Z1-Z7, Video)  │
│   ├─ TripShowcaseView    (Editorial Template, PDF & Standalone HTML)       │
│   ├─ MediaGalleryScreen  (Photos/Clips Search, Captions, Lightbox)         │
│   ├─ LiveRoomScreen      (PTT Walkie-Talkie + Queue, Chat, 4-Cam WebRTC)   │
│   ├─ SafetyModeScreen    (Discreet Photo Album Pad / Parent Monitor)       │
│   └─ SettingsScreen      (Units, BLE HR/PWR/CAD, Runtime Diag, Privacy)    │
│                                                                            │
│  Client Services (Pure TypeScript, Zero Mandatory Cloud)                   │
│   ├─ nativeBridge.ts                       (Capacitor API/WS/BG-GPS/BLE)   │
│   ├─ sessionManager.ts + gpsFilter.ts      (Tracking, Laps & smoothing)    │
│   ├─ wearableBluetooth.ts                  (BLE HR, Power & Cadence)       │
│   ├─ fitParser.ts                          (Zero-dep binary .FIT decoder)  │
│   ├─ stravaAnalytics.ts                    (Splits, Auto/Manual Laps, Climbs+VAM, GAP, Z1-Z7 Zones, Real/Est Power NP/IF/TSS, CTL/ATL/TSB, Turn-Cue Course GPX, Sport Breakdown, PR Matrix) │
│   ├─ videoGenerator.ts + youtubeAuth.ts    (Canvas/MediaRecorder + OAuth)  │
│   ├─ syncArchiveService.ts                 (SHA-256 ZIP, GPX/TCX/FIT)      │
│   ├─ offlineMapPackService.ts              (Local GeoJSON vector + DEM)    │
│   ├─ elevationService.ts + geocodingService.ts (Local-first + fallback)    │
│   ├─ liveRoomClient.ts                     (WS PCM audio + WebRTC mesh)    │
│   └─ safetyClient.ts                       (WS breadcrumbs + 15s audio)    │
│                                                                            │
│  On-Device Persistence                                                     │
│   ├─ IndexedDB (BayPelotonDB) : sessions, gpsPoints, media, videos,        │
│   │                             mapAssets, syncJobs, preferences           │
│   └─ localStorage             : gear, goals/weight, privacyZones,          │
│                                 segments, defaultSport, voiceCues, course  │
└───────────────────┬───────────────────────────────┬────────────────────────┘
                    │ HTTPS (Optional / On-Demand)  │ WSS (Optional / Live)
                    ▼                               ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                   server.ts (Express + ws, Single Process)                 │
│                                                                            │
│  REST Endpoints (Stateless / Short-TTL Disk)                               │
│   ├─ GET  /api/health                  (Version & build check)             │
│   ├─ GET  /api/elevation               (Cached Google Elevation proxy)     │
│   └─ POST/GET /api/sync-relay*         (Chunked ZIP relay, 30m TTL, ≤250MB)│
│        └─ data/sync-relay/             (Auto-pruned temp disk slots)       │
│                                                                            │
│  WebSocket Hubs (Ephemeral In-Memory State, No Database)                   │
│   ├─ /ws/live-room  (Max 40 rooms, 100 peers/room, 4 cam streams, PTT)     │
│   └─ /ws/safety     (2h TTL, 5m/20s breadcrumb dedupe, 12 audio clips)     │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ Optional Direct Browser Calls
                                     ▼
        ┌────────────────────────────────────────────────────────┐
        │ External Services (Optional & User-Initiated Only)     │
        │  ├─ Google Elevation API (via /api/elevation proxy)    │
        │  ├─ Google/YouTube OAuth (in-memory token only)        │
        │  └─ WebRTC Google STUN (P2P video signaling only)      │
        └────────────────────────────────────────────────────────┘
```

---

## 2. Architecture Differences: Weekend Pulse vs. Strava

| Architecture Layer | Weekend Pulse | Strava | Key Difference / Impact |
| :--- | :--- | :--- | :--- |
| **Core Model** | Local-first PWA + optional stateless relay | Cloud-first multi-tenant SaaS platform | Zero account or server DB required in Weekend Pulse |
| **Client Runtime** | React 19 + Vite + Service Worker (installable PWA) | Native iOS/Android apps + server-backed Web app | PWA installs instantly anywhere; native apps own OS background GPS |
| **Primary Database** | Browser **IndexedDB** (`BayPelotonDB`) + `localStorage` | Distributed cloud databases (relational + spatial + object store) | Data stays private on-device; Strava syncs automatically across devices |
| **Server State & Ops** | Single Node/Express process (`server.ts`), in-memory WS, 30-min temp ZIP disk | Microservices, message queues, persistent cloud pipelines | Tiny hosting footprint & cost; WS state resets on restart |
| **Device Sync / Transfer** | 6-digit **Transfer Relay** (QR + chunked ZIP, SHA-256 verified, 30m TTL) | Always-on cloud API sync (Garmin, Wahoo, Coros, Apple Watch) | Manual phone→computer handoff vs. automatic wearable ingestion |
| **Auth & Security** | No mandatory login; optional YouTube OAuth kept **in memory only** | Mandatory user account, OAuth/session tokens, cloud RBAC | Minimal attack surface; no cross-device password/account recovery |
| **Background GPS & OS Access** | `watchPosition` + Wake Lock + checkpoint recovery | Native CoreLocation / Android Foreground Service | iOS Safari pauses web GPS when screen locks; native apps record continuously |
| **Sensors & Telemetry** | GPS (web + **native `BackgroundGeolocation` hook**), Barometer, **BLE / CoreBLE HR (`0x180D`), Power (`0x1818`), & Cadence (`0x1816`)**, **Voice Split Cues**, **Auto/Manual Laps**, **`.FIT` Power/Cadence (NP/IF/TSS)** | GPS, HR, power meters, cadence, footpods, ANT+/BLE | Web + Capacitor native plugin adapters ready for iOS CoreBluetooth & background GPS |
| **Analytics Compute** | **100% client-side** (`stravaAnalytics.ts`: Splits, **Auto & Manual Laps**, **Interactive HR/Power/Cadence Charts**, **Turn-Cue Course GPX & Ghost Pacer**, **All-Time PR Matrix**, **12-wk Sport Volume**, **Streaks**, **GAP**, **Relative Effort**, **CTL/ATL/TSB**, **Coggan Power Zones Z1–Z7**, **Real/Est Power Curve + FTP**, **Matched Compare**, **Climbs + VAM**, **Local Segments**) | Cloud batch + stream processing (Global Segments, GAP, Relative Effort, Fitness/Freshness, Matched Runs/Rides) | Near-full solo parity with zero paywall; no global stranger leaderboards |
| **Maps & Heatmaps** | Cached local GeoJSON vector packs + **local SVG Personal Heatmap** (zero API quota) | Global vector tiles (Mapbox) + aggregated billions-of-tracks heatmaps | Works offline for $0; no global community route discovery |
| **Privacy Zones** | **Client-side start/end circle trim** applied at GPX/TCX export (raw DB intact) | Server-side privacy zones masking public maps & shared feeds | User retains un-trimmed archive locally; no public map leaks |
| **Data Formats & Portability** | **GPX, TCX & binary `.FIT` import & export** (CRC-16), Turn-Cue Course GPX, Splits/Trips CSV, ZIP+SHA-256, JSON, PDF, **PNG Story Card**, standalone HTML | GPX, TCX, FIT, bulk account export archive | Full round-trip Garmin/Wahoo/Zwift/Strava `.FIT` compatibility with zero lock-in |
| **Video & Media Pipeline** | **On-device Canvas + MediaRecorder** (100× fast-forward map + photos + audio) + direct YouTube upload | Cloud photo/video attachments on activity feed (no route video renderer) | Built-in recap video creation with zero server encoding bill |
| **Real-Time Group Comms** | `/ws/live-room`: server-gated 16 kHz PCM **walkie-talkie PTT + FIFO queue**, chat, **4-cam P2P WebRTC** | None (async comments & kudos only) | Built for live coordinated rides/events |
| **Safety Architecture** | `/ws/safety`: **discreet Photo Album cover**, eyes-free trigger, live trail, **rolling 15s audio clips** (2h TTL) | **Beacon**: cloud SMS link showing live GPS dot | Discreet cover + rolling audio vs. native closed-phone SMS delivery |
| **Video Scaling** | P2P WebRTC mesh (4 broadcasters; ~2–10 viewers smoothly) | Cloud CDN media fan-out (millions of viewers) | Weekend Pulse needs an SFU (LiveKit/Mux/Cloudflare) for 100+ live viewers |
| **Monetization & Cost** | Free & open-source; near-zero infra cost (no DB/CDN encoding) | Subscription paywall (`Strava Summit/Premium`) funding cloud scale | Zero paywall for solo tracking; cloud scale requires recurring revenue |

---

## 3. Data Flow Comparison

### Activity Recording & Analytics
- **Weekend Pulse:** `GPS / BLE HR` → `gpsFilter.ts` → `IndexedDB` → `stravaAnalytics.ts` (computed live in browser) → `TripSummaryView` / `TrainingInsightsPanel` → optional `GPX / TCX / CSV / ZIP / Video`.
- **Strava:** `Watch / Phone / Head Unit` → `Vendor Cloud` → `Strava Ingest Pipeline` → `Segment Matcher + Analytics Workers` → `Cloud DB` → `Mobile/Web Feed & Leaderboards`.

### Privacy & Sharing
- **Weekend Pulse:** Raw track **never leaves IndexedDB** unless the user chooses to export (`Privacy Zones` trim start/end before downloading GPX/TCX), send a 30-min encrypted-by-code ZIP relay to their own computer, or upload a rendered video to their own YouTube channel.
- **Strava:** Every activity is uploaded to Strava servers first, then visibility controls and privacy circles hide portions from other users and public heatmaps.

### Real-Time Safety & Group Coordination
- **Weekend Pulse:** Uses ephemeral WebSocket rooms (`/ws/live-room` and `/ws/safety`) in RAM on `server.ts`. No persistent database rows are written; safety data auto-expires after 2 hours and transfer relay ZIPs auto-delete after 30 minutes.
- **Strava:** Beacon pushes live location through Strava cloud servers and sends SMS links to emergency contacts, which works reliably even when the sender locks their phone inside the native app (no walkie-talkie, no video, no discreet cover mode).

---

## 4. Storage Layout (Local-First)

| Store | Engine | Contents |
| :--- | :--- | :--- |
| `sessions` | IndexedDB (`BayPelotonDB`) | `TrackingSession` metadata (`activityType`, `gearId`, `effortLevel`, `caloriesEst`, `movingDurationSec`, `notes`, `youtubeUrl`, totals) |
| `gpsPoints` | IndexedDB (`BayPelotonDB`) | Timestamped `GpsPointRecord` coordinates, altitude, speed, accuracy, optional `heartRateBpm`, `powerWatts`, `cadenceRpm` |
| `media` | IndexedDB (`BayPelotonDB`) | Captured/imported photos & video blobs with GPS coords, captions, MIME type |
| `videos` | IndexedDB (`BayPelotonDB`) | Rendered trip recap video blobs (`MP4`/`WebM`) |
| `mapAssets` | IndexedDB (`BayPelotonDB`) | Offline GeoJSON vector packs & elevation DEM tiles |
| `syncJobs` | IndexedDB (`BayPelotonDB`) | ZIP import/export history with SHA-256 checksums |
| `preferences` | IndexedDB (`BayPelotonDB`) | Units (`mph`/`kmh`), auto-pause, Wake Lock, online fallback toggles |
| `weekend_pulse_gear_v1` | `localStorage` | Gear items (`GearItem[]`: bikes/shoes, wear thresholds, replaceable `components[]` mileage logs) |
| `weekend_pulse_goals_v1` | `localStorage` | Weekly goals, max heart rate & rider/bike weight (`TrainingGoals`) |
| `weekend_pulse_privacy_zones_v1` | `localStorage` | Export trim circles (`PrivacyZoneConfig[]`) |
| `weekend_pulse_segments_v1` | `localStorage` | Saved private cross-trip segments (`LocalSegment[]`) |
| `weekend_pulse_default_sport_v1` | `localStorage` | Remembered pre-ride sport selection on `TrackScreen` |
| `weekend_pulse_voice_cues_v1` | `localStorage` | Opt-in Web Speech API voice split announcement toggle on `TrackScreen` |
| `weekend_pulse_active_course_v1` | `localStorage` | Saved followable course (`ActiveCourse` from past trips or **Offline Route Sketcher**) for live Ghost Pacer on `TrackScreen` |
| `weekend_pulse_last_backup_v1` | `localStorage` | Last ZIP or Transfer Relay backup timestamp & reminder state (`14-day` overdue nudge) |

> **Wave 8 Tooling:** `TripsScreen` supports atomic **Merge 2 Trips** (chronological GPS merge, media reassignment, recomputed totals/moving time/elevation/HR/power/cadence), grouped **`Import / Export ▾`** actions, and `TripSummaryView` consolidates secondary exports (`ZIP`, `PDF`, `GPX`, `TCX`, `FIT`, `Story Card`, `JSON`, `Crop`) under a clean **`Export ▾`** menu.

---

## 5. Known Architectural Trade-Offs & Future Upgrade Path

| Area | Current Constraint | Upgrade Path if Needed |
| :--- | :--- | :--- |
| **Locked-Screen GPS / Safety** | iOS Safari suspends web GPS & mic after screen lock; OS privacy dots cannot be hidden | Wrap in a native Capacitor/iOS/Android shell with background location & push notifications |
| **Closed-App Safety Alerts** | Parent monitor tab must stay open or allow browser notifications | Add Web Push (VAPID) + SMS provider (e.g., Twilio) |
| **Cross-Device Auto-Sync** | Manual 6-digit relay or ZIP file between devices | Add opt-in encrypted cloud backup (e.g., Firestore/Drive) |
| **Large Live Video Rooms (>10 viewers)** | P2P WebRTC uploads 1 copy per viewer | Integrate an SFU/relay (LiveKit, Cloudflare Calls, or Mux) |
| **Wearable Ecosystem** | Manual `.FIT`/`TCX`/`GPX` import + Web Bluetooth HR & Power (`0x1818`) | Add optional Garmin/Coros/Strava cloud webhook bridge |
| **Multi-User Segments & Clubs** | Solo local PRs only | Add opt-in shared room/club segment store on a hosted DB |
