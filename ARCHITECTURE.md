# Weekend Pulse — System Architecture & Comparison vs. Strava

Weekend Pulse is a **local-first, offline-capable PWA** paired with a **stateless, ephemeral Node.js relay & WebSocket server**. Unlike cloud-centric fitness platforms such as Strava, every trip record, GPS track, media blob, split calculation, PR, and video render executes on the user's own device with zero mandatory account or database.

---

## 1. High-Level Architecture Diagram (Mermaid)

```mermaid
flowchart TB
  subgraph Client["Browser / Installable PWA / Capacitor iOS & Android"]
    direction TB
    subgraph UI["UI Screens (React 19 + Tailwind v4)"]
      Track["TrackScreen<br/>GPS · Simulator · BLE HR/PWR/CAD · Laps · Course"]
      Trips["TripsScreen<br/>History · Merge · Import/Export · Backup Reminder"]
      Summary["TripSummaryView<br/>Map · Charts · Wellness & BP · Video · Export Menu"]
      Showcase["TripShowcaseView<br/>Editorial Template · PDF · HTML"]
      Insights["TrainingInsightsPanel<br/>Goals · PRs · Gear Parts · Route Sketcher · Crew Hub"]
      Live["LiveRoomScreen + ChainSafetyPanel<br/>Multi-Room Teams · Chain Safety · PTT · 4-Cam"]
      Safety["SafetyModeScreen<br/>Discreet Photo Cover · Parent Monitor"]
      Settings["SettingsScreen<br/>Units · BLE · Privacy Zones · Runtime Diag"]
    end

    subgraph Svc["Client Services (Pure TypeScript)"]
      Bridge["nativeBridge.ts<br/>Capacitor API / WS / BG-GPS / BLE / MeshRelay"]
      Session["sessionManager.ts + gpsFilter.ts<br/>Tracking · Simulator · Smoothing"]
      Analytics["stravaAnalytics.ts<br/>Splits · Laps · GAP · Climbs · Z1-Z7 · Power · CTL/ATL/TSB"]
      Formats["fitParser.ts + fitEncoder.ts<br/>syncArchiveService.ts (ZIP/GPX/TCX/FIT)"]
      Media["videoGenerator.ts + storyCardExport.ts<br/>shareHelper.ts + youtubeAuth.ts (In-Memory OAuth)"]
      Offline["offlineMapPackService.ts<br/>elevationService.ts + backupStatus.ts"]
      Comms["liveRoomClient.ts + multiRoomPool.ts<br/>meshChainSafety.ts + safetyClient.ts"]
    end

    subgraph Store["On-Device Local-First Storage"]
      IDB[("IndexedDB (BayPelotonDB)<br/>sessions · gpsPoints · media · videos<br/>mapAssets · syncJobs · preferences")]
      LS[("localStorage<br/>gear + parts · goals · privacyZones · rooms<br/>segments · course · lastBackup · crew")]
    end

    UI --> Svc
    Svc --> Store
  end

  subgraph Server["server.ts (Express + ws, Stateless / Ephemeral)"]
    REST["REST Endpoints<br/>GET /api/health<br/>GET /api/elevation<br/>POST/GET/DELETE /api/sync-relay* & /api/sync-pair* (E2EE, 1-time pickup, ≤250MB)<br/>GET /api/team/feed (bay-peloton-feed-v1)<br/>POST /api/crew/sync & /clone-route"]
    WSLive["/ws/live-room<br/>In-Memory · ≤40 rooms · PTT · 4-cam signaling"]
    WSSafe["/ws/safety<br/>In-Memory · 2h TTL · Breadcrumbs · 15s audio"]
    TempDisk[("data/sync-relay/<br/>1-time auto-deleted E2EE blobs")]
    REST --> TempDisk
  end

  subgraph Ext["Optional External Services (User-Initiated Only)"]
    GElev["Google Elevation API"]
    YT["Google / YouTube Data API v3"]
    STUN["WebRTC Google STUN"]
    Peers["Teammate BayPeloton /<br/>Weekend Pulse Nodes"]
  end

  Svc -->|"HTTPS (On-Demand)"| REST
  Comms -->|"WSS (Live)"| WSLive
  Comms -->|"WSS (Safety)"| WSSafe
  REST --> GElev
  REST -->|"Validated Public URLs"| Peers
  Media -.->|"Direct OAuth"| YT
  Comms -.->|"P2P Signaling"| STUN
```

### Data Flow & Federation Sequence (Mermaid)

```mermaid
sequenceDiagram
  autonumber
  actor Rider as Rider (Phone / PWA)
  participant Track as Track / Simulator
  participant IDB as IndexedDB (Local)
  participant Relay as server.ts (/api/sync-relay)
  participant Desk as Computer Browser
  participant Crew as Teammate Node (/api/team/feed)

  Rider->>Track: Record live GPS/BLE or Simulate Demo Route
  Track->>IDB: Save session, gpsPoints, media blobs
  Note over Rider,IDB: Analytics, Wellness/BP, PRs & Video render run 100% locally

  Desk->>Relay: POST /api/sync-pair (hashed upload & pickup tokens)
  Relay-->>Desk: pairId (Receiver shows QR with AES-256 key in #fragment)
  Rider->>Relay: Scan QR, confirm & upload E2EE WPENC1 blob (≤250MB)
  Desk->>Relay: GET /api/sync-pair/:pairId/download (1-time auto-delete)
  Relay-->>Desk: Encrypted blob (server never sees key)
  Desk->>IDB: Decrypt locally, verify SHA-256, import trips & optional settings

  Desk->>Relay: POST /api/crew/sync (public URL)
  Relay->>Crew: GET /api/team/feed (validated public host)
  Crew-->>Relay: bay-peloton-feed-v1 JSON + shared routes
  Relay-->>Desk: Sanitized crew totals & cloneable routes
```

---

## 2. Architecture Comparison: Weekend Pulse vs. BayPeloton vs. Strava

| Architecture Layer | Weekend Pulse (This App) | BayPeloton (Reference Node) | Strava |
| :--- | :--- | :--- | :--- |
| **Core Model** | Local-first PWA + stateless relay & WS server | Personal JSON-disk node + Owner Passcode lock | Cloud-first multi-tenant SaaS |
| **Primary Database** | Browser **IndexedDB** (`BayPelotonDB`) + `localStorage` | Server `./data/*.json` files + browser IndexedDB cache | Distributed cloud DBs (relational + spatial + object) |
| **Auth & Security** | Zero mandatory login; in-memory YouTube OAuth | Server `scrypt` + HMAC Bearer Owner Passcode | Mandatory cloud account + RBAC |
| **Sports & Wellness** | **10 sports** (`Ride`, `Run`, `Hike`, `Walk`, `E-Bike`, `Ski`, `Golf`, `Boat`, `Drive`, `Other`), RPE, **Wellness (1–5)** & **BP** | 8 sports (`Cycling`, `Hiking`, `Golf`, `Driving`, `Boating`, `Skiing`, `Running`, `Other`), Wellness & BP | 30+ sports, RPE, no BP/wellness readiness check-in |
| **Live Tracking & Demo** | Live GPS/BLE (HR `0x180D`, Power `0x1818`, Cadence `0x1816`), **Pocket Dim Mode**, **Back-to-Start compass**, **Max Trip Length**, **Route Simulator**, Ghost Pacer, Voice Splits, Auto/Manual Laps, Capacitor hooks | Live GPS + Routes API + **Ride Simulator** + BLE HR | Native CoreLocation/Foreground Service + ANT+/BLE |
| **Maps & Route Planning** | Offline GeoJSON vector packs, **wheel/pinch/keyboard zoom + dynamic scale bar**, **Personal SVG Heatmap**, unit-aware **Offline Route Sketcher** (Turn-Cue GPX) | Google Maps JS + Routes API Builder | Global vector tiles (Mapbox) + route builder |
| **Crew Federation** | **Crew Hub** (`bay-peloton-feed-v1` sync + route cloning via safe proxy + export/Share/import `team-links.json`) | **Team Hub** (`/api/team/feed` + route cloning + RSVP + 100-member leaderboard) | Social clubs, feed, kudos, global segments |
| **Analytics Compute** | Splits, Auto/Manual Laps, Climbs+VAM, GAP, Z1–Z7, Real/Est Power (`NP`/`IF`/`TSS`), `CTL`/`ATL`/`TSB`, Local Segments, **Gear + Component Wear Logs** | Distance/elevation totals, elevation/HR charts, leaderboards | Cloud segments, GAP, Relative Effort, Fitness/Freshness |
| **Data Portability** | **GPX, TCX & binary `.FIT` import/export** (privacy-trimmed), Turn-Cue & Reverse GPX, Merge 2 Trips, CSV, **ZIP+SHA-256**, **Settings JSON backup/restore**, **Reset Preferences**, **one-tap Share parity**, PDF, **PNG Story Card**, HTML | JSON backup/restore, GPX/route share links | GPX, TCX, FIT, bulk export |
| **Media, Video & Comms** | Pinch/swipe gallery, single/batch **Move to trip** + **100× Canvas/MediaRecorder** + YouTube OAuth + **PTT Walkie-Talkie / 4-cam WebRTC** + **Multi-Room Chain Safety** + **Discreet Safety Mode** | Canvas flyover video + YouTube OAuth | Photo/video feed attachments + Beacon SMS |
| **UX, Safeguards & Accessibility** | `ErrorBoundary`, `beforeunload`, `Protect Data` persistent storage, **6s Undo Delete**, inline Delete/Clear/Reset confirmations, `prefers-reduced-motion`, `aria-live`, `aria-current`, Skip link, `@media print`, PWA shortcuts | Basic responsive web UI | Native platform accessibility & dialogs |
| **Monetization & Cost** | Free & open-source; near-zero infra | Free personal node ($0/weekend within Maps free cap) | Subscription paywall (`Premium`) |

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
| `weekend_pulse_joined_rooms_v1` | `localStorage` | Saved simultaneous Virtual Safe Team room memberships (max `5` rooms) |
| `weekend_pulse_hop_range_m_v1` | `localStorage` | Selected peer-to-peer safe hop range (`50 m`, `100 m`, `200 m`, or `500 m`) |
| `weekend_pulse_crew_v1` | `localStorage` | Saved **Crew Hub** friend node URLs (`bay-peloton-feed-v1`) |
| `weekend_pulse_auto_dim_sec_v1` | `localStorage` | Auto-enter **Pocket Dim Mode** idle timer (seconds) on `TrackScreen` |
| `weekend_pulse_dim_gps_alert_v1` | `localStorage` | **Pocket Dim Mode** GPS lock chime toggle on `TrackScreen` |
| `weekend_pulse_camera_grid_v1` | `localStorage` | Rule-of-thirds camera viewfinder grid overlay toggle on `TrackScreen` |
| `weekend_pulse_auto_start_countdown` | `localStorage` | Auto-start tracker toggle when a Live Room synchronized countdown hits zero |

> **Wave 8 Tooling:** `TripsScreen` supports atomic **Merge 2 Trips** (chronological GPS merge, media reassignment, recomputed totals/moving time/elevation/HR/power/cadence), unified E2EE **`Sync Devices`** (bidirectional QR pairing, native `BarcodeDetector` + `jsQR` scanner with camera flip & photo scan, optional settings sync, `Synced`/`Edited`/`Unsynced` tracking across trip and media edits, chunk retries, Wake Lock, early 250 MB size estimate with one-tap retry without videos, and streaming async server assembly with safe one-time auto-delete), grouped **`Files & Backup ▾`** actions, and `TripSummaryView` consolidates secondary exports (`ZIP`, `PDF`, `GPX`, `TCX`, `FIT`, `Story Card`, `JSON`, `Crop`) under a clean **`Export ▾`** menu.

> **Chain Mesh Safety & Multi-Room Virtual Safe Teams:** `meshChainSafety.ts` computes connected peer-to-peer chains (`p1 ↔ p2 ↔ … ↔ p20`) from Haversine distances, flags bridge cut-edges (Tarjan's algorithm) and stretching links (`≥80%` range), and alerts isolated hikers with exact distance and compass bearing back to the nearest main-group member (haptic + optional voice alert). `multiRoomPool.ts` maintains up to `5` concurrent `/ws/live-room` WebSocket connections so users can join, leave, and switch across multiple Virtual Safe Team rooms simultaneously while keeping GPS sharing, unread badges, and separation alerts live in every room. `MeshRelayRouter` + `getNativeMeshRelayPlugin()` define the drop-in contract for zero-LTE native Capacitor builds (Apple Multipeer Connectivity / Google Nearby Connections).

> **Wave 9 UX, Accessibility & Data-Safety Standards:**
> - **Resilience:** `ErrorBoundary.tsx` wraps `<main>` (keyed by active tab with one-tap recovery to Trips); `beforeunload` warnings guard active recording/paused trips and in-progress video renders / YouTube uploads; Settings offers one-tap `Protect Data` (`navigator.storage.persist()`).
> - **Destructive-Action Safety:** 6-second **Undo Delete** toasts (with unmount flush) cover single & batch deletes in `TripsScreen` and `MediaGalleryScreen`; two-step inline **Delete / Clear / Reset** confirmations guard every other destructive action (`TrackScreen` preview & strip, `TripSummaryView` media & saved recap video, `TrainingInsightsPanel` gear/components/segments, `RouteSketcher` Clear, `SettingsScreen` map packs, privacy zones, clear all, and reset preferences).
> - **Universal Share / Export Parity (`shareHelper.ts`):** Uses the native Web Share sheet (`navigator.share` with `files`) with automatic blob download fallback across Trip ZIP, GPX, TCX, FIT, JSON, Story Card PNG, Splits CSV, Trips ZIP & CSV, Media Gallery single/batch, Route Sketcher GPX, Crew Hub `team-links.json`, Settings full backup ZIP, and Settings JSON backup/restore (`preferences`, `goals`, `gear`, `privacyZones`, `segments`).
> - **Map & Gallery Interactions:** `OfflineTrailMap` supports wheel/pinch/drag/double-click zoom, keyboard shortcuts (`+`/`-`/`0`/`Escape`), dynamic distance scale bar, North compass, reactive `useOnlineStatus()`, fullscreen portal, coordinate Copy/Maps links, and backdrop click-to-close. `MediaGalleryScreen` adds pinch/double-tap zoom (`1–4×`), drag pan, touch horizontal swipe, GPS filter (`All / Has GPS / No GPS`), filtered count/bytes summary, and single + batch **Move to trip**.
> - **Accessibility & Print:** Global `@media (prefers-reduced-motion: reduce)`, `@media print` (hidden header/footer/nav chrome for clean trip printouts), `aria-current="page"` on active tabs, **Skip to main content** link, `role="status"` / `role="alert"` + `aria-live` on banners & toasts, `role="dialog" aria-modal="true"` with backdrop & `Escape` dismissal across modals, and PWA manifest shortcuts (`?tab=track|trips|live|media`).
> - **Unit Consistency:** `RouteSketcher`, `OfflineTrailMap` scale bar, `TripsScreen`, `TripSummaryView`, and `TrainingInsightsPanel` all follow the user's `mph` / `kmh` preference dynamically.

---

## 5. Known Architectural Trade-Offs & Future Upgrade Path

| Area | Current Constraint | Upgrade Path if Needed |
| :--- | :--- | :--- |
| **Offline Phone-to-Phone Mesh (No LTE/5G)** | Web browsers cannot run Wi-Fi Direct or Bluetooth LE mesh relays without internet | Install native Capacitor iOS/Android shell implementing `MeshRelay` plugin (Apple Multipeer Connectivity / Google Nearby Connections `P2P_CLUSTER`, ~50–100 m hops; or external LoRa/Meshtastic radios for multi-km trails) |
| **Locked-Screen GPS / Safety** | iOS Safari suspends web GPS & mic after screen lock; OS privacy dots cannot be hidden | Wrap in a native Capacitor/iOS/Android shell with background location & push notifications |
| **Closed-App Safety Alerts** | Parent monitor tab must stay open or allow browser notifications | Add Web Push (VAPID) + SMS provider (e.g., Twilio), or APNs Critical Alerts on native iOS |
| **Storage Eviction (Safari ITP)** | `Protect Data` (`navigator.storage.persist()`) reduces risk, but Safari can still evict under low-disk pressure | Native SQLite / Documents directory + optional **iCloud/CloudKit** backup |
| **Video Recap Encoding & Camera** | Browser Canvas + `MediaRecorder` (slower, 6–180s clamp, pauses on lock); WebRTC camera can drop in background | Native **AVFoundation / Metal** (5–10× faster 1080p/4K H.264/HEVC) & `AVCaptureSession` (multi-lens/HEIC/60fps) |
| **Cross-Device Sync Transport** | Uses an **E2EE one-time HTTPS relay** (`/api/sync-pair`, `/api/sync-relay`) + offline **ZIP/AirDrop**, not BLE or Wi-Fi Direct | Optional **WebRTC DataChannel** (same-Wi-Fi browser-to-browser, QR for handshake only) or native **Multipeer Connectivity / Nearby Connections** via Capacitor `MeshRelay` for zero-internet transfers; opt-in encrypted cloud backup for auto-sync |
| **Large Live Video Rooms (>10 viewers)** | P2P WebRTC uploads 1 copy per viewer | Integrate an SFU/relay (LiveKit, Cloudflare Calls, or Mux) |
| **Wearable Ecosystem** | Manual `.FIT`/`TCX`/`GPX` import + Web Bluetooth HR (`0x180D`), Power (`0x1818`) & Cadence (`0x1816`) (unsupported on iOS Safari) | Add native **CoreBluetooth** (`@capacitor-community/bluetooth-le`) + **HealthKit / Apple Watch** companion app or Garmin/Coros/Strava cloud bridge |
| **Multi-User Segments & Clubs** | Solo local PRs + Crew Hub feed/route cloning only | Add opt-in shared room/club segment store on a hosted DB |

### Why E2EE HTTPS Relay Instead of BLE or Wi-Fi Direct?

| Transport | Status in Weekend Pulse | Trade-Offs |
| :--- | :--- | :--- |
| **E2EE HTTPS Relay + QR (`WPENC1`)** | **Active default** (`Sync Devices`) | Works across all 4 directions (`Phone ↔ Computer`, `Phone ↔ Phone`, `Computer ↔ Computer`) and different networks with zero router setup. Data is encrypted client-side with AES-256-GCM; the key stays in the QR `#fragment` so the server never sees plaintext. Temp blobs auto-delete after one complete download (or expiry). |
| **Offline ZIP / AirDrop** | **Active offline option** (`Export ZIP` / `Share Backup ZIP`) | Zero server or internet required. Best for Apple-to-Apple (AirDrop), Files, USB, or archival backups. |
| **BLE (Bluetooth Low Energy)** | Used for sensors only (HR / Power / Cadence), **not** trip sync | Too slow for photos and videos (a 50 MB trip would take 10–40+ minutes), and iOS Safari blocks Web Bluetooth. |
| **Wi-Fi Direct / Local LAN** | **Not used** in web app | Browsers (especially iOS Safari) do not expose Wi-Fi Direct APIs, and isolated hotel/office Wi-Fi networks frequently block direct device-to-device discovery. |
| **WebRTC DataChannel** | *Possible browser upgrade* | Streams trips directly between browsers on the same Wi-Fi without uploading the archive to the server; still uses a quick QR/server handshake. |
| **Multipeer Connectivity / Nearby Connections** | *Planned native option* (`MeshRelay` hook in `nativeBridge.ts`) | True zero-internet peer-to-peer transfer inside a compiled Capacitor iOS/Android app (`IOS_BUILD.md` §8). |

---

## 6. What Gets Better as a Native iPhone App

Weekend Pulse already supports wrapping the web bundle in **Capacitor iOS** (`capacitor.config.ts`, `IOS_BUILD.md`). Converting further — from a **Home Screen PWA** → **Capacitor iOS shell** → **Full Native Swift / SwiftUI app** — unlocks major real-world improvements on iPhone:

| Capability | Home Screen PWA (Today) | Capacitor iOS Wrapper (Low Effort) | Pure Native Swift / SwiftUI (High Effort) |
| :--- | :--- | :--- | :--- |
| **Background GPS (locked screen / pocket)** | Suspended by iOS Safari after screen lock; relies on Pocket Dim Mode + Wake Lock | **True `CLLocationManager` background GPS** via `@capacitor-community/background-geolocation` (plus barometric `CMAltimeter` if bridged) | Best-in-class battery efficiency, `CMAltimeter` elevation, motion co-processor auto-pause, zero WebView overhead |
| **Bluetooth Sensors (HR / Power / Cadence)** | Unsupported in iOS Safari (no Web Bluetooth API) | **Full CoreBluetooth** via `@capacitor-community/bluetooth-le` | Direct `CoreBluetooth` + instant reconnect + background sensor logging |
| **Storage Reliability & Media** | IndexedDB subject to Safari quota pressure / ITP limits (`Protect Data` helps, not guaranteed) | Native SQLite / File System + Photos library saving | **Unlimited native Documents + SwiftData/SQLite**, direct Photos (`PHPhotoLibrary`), zero eviction, optional **iCloud/CloudKit** sync |
| **Video Recap Rendering** | Browser Canvas + `MediaRecorder` (slower, 6–180s clamp, WebM/MP4 limits, pauses if backgrounded) | Same web encoder (unless bridged to native) | **Hardware `AVFoundation` / Metal** rendering: 5–10× faster, crisp 1080p/4K H.264/HEVC MP4, background finish, native music library |
| **Camera Experience** | `getUserMedia` WebRTC preview (can drop on iOS background/lock, limited zoom/HDR) | Improved stability, still WebView-bound unless native plugin | **Native `AVCaptureSession`**: ProRAW/HEIC, smooth multi-lens ultrawide/tele zoom, 60fps stabilized video, zero stream drops |
| **Live Activities, Widgets & Lock Screen** | Not supported | Limited (requires native Swift widget extension) | **Dynamic Island & Lock Screen Live Activity** (distance, pace, timer, pause), Home Screen widgets, **Action Button** & **Siri Shortcuts** |
| **Apple Watch & HealthKit** | Not supported | Requires native Swift bridge | **HealthKit workouts** (rings/calories/HR), native **Apple Watch** companion with wrist GPS & haptics |
| **Offline Maps** | Lightweight SVG GeoJSON vector packs | Same SVG packs or native map plugin | **Smooth 60fps Metal vector tiles** (MapKit / MapLibre) with offline caching & terrain/contours |
| **Safety Mode & Live Walkie-Talkie** | Requires open tab for parent alerts; locked screen suspends PTT/audio | Background audio + `CallKit` / APNs push possible via plugins | **APNs Critical Alerts** (bypass Silent/Focus mode for closed parent phones), reliable VoIP/PTT audio (`AVAudioSession`), **iOS 18+ Emergency/Satellite** coexistence |
| **Offline Phone-to-Phone Mesh (Zero LTE)** | Impossible in browser | **Apple Multipeer Connectivity** (`MeshRelayPlugin.swift`, ~30–100 m hops) | Full **Multipeer Connectivity** + background BLE discovery + external LoRa/Meshtastic Bluetooth SDK |
| **Feel & Battery Life** | Very good; minor WebView scroll/render overhead | Great UI parity, moderate WebView battery draw | **120Hz ProMotion**, native haptics/navigation gestures, lowest idle GPS battery drain (all-day century rides/hikes) |

