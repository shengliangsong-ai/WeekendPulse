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
      Media["videoGenerator.ts + storyCardExport.ts<br/>youtubeAuth.ts (In-Memory OAuth)"]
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
    REST["REST Endpoints<br/>GET /api/health<br/>GET /api/elevation<br/>POST/GET /api/sync-relay* (30m TTL, ≤250MB)<br/>GET /api/team/feed (bay-peloton-feed-v1)<br/>POST /api/crew/sync & /clone-route"]
    WSLive["/ws/live-room<br/>In-Memory · ≤40 rooms · PTT · 4-cam signaling"]
    WSSafe["/ws/safety<br/>In-Memory · 2h TTL · Breadcrumbs · 15s audio"]
    TempDisk[("data/sync-relay/<br/>Auto-pruned temp ZIPs")]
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

  Rider->>Relay: Send to Computer (chunked SHA-256 ZIP, 30m TTL)
  Relay-->>Rider: 6-digit code + QR
  Desk->>Relay: GET /api/sync-relay/:code
  Relay-->>Desk: Verified ZIP bundle
  Desk->>IDB: Import transactionally (record lastBackup)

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
| **Live Tracking & Demo** | Live GPS/BLE (HR, Power, Cadence), **Route Simulator**, Ghost Pacer, Voice Splits, Auto/Manual Laps, Capacitor hooks | Live GPS + Routes API + **Ride Simulator** + BLE HR | Native CoreLocation/Foreground Service + ANT+/BLE |
| **Maps & Route Planning** | Offline GeoJSON vector packs, **Personal SVG Heatmap**, **Offline Route Sketcher** (Turn-Cue GPX) | Google Maps JS + Routes API Builder | Global vector tiles (Mapbox) + route builder |
| **Crew Federation** | **Crew Hub** (`bay-peloton-feed-v1` sync + route cloning via safe proxy + `team-links.json`) | **Team Hub** (`/api/team/feed` + route cloning + RSVP + 100-member leaderboard) | Social clubs, feed, kudos, global segments |
| **Analytics Compute** | Splits, Auto/Manual Laps, Climbs+VAM, GAP, Z1–Z7, Real/Est Power (`NP`/`IF`/`TSS`), `CTL`/`ATL`/`TSB`, Local Segments | Distance/elevation totals, elevation/HR charts, leaderboards | Cloud segments, GAP, Relative Effort, Fitness/Freshness |
| **Data Portability** | **GPX, TCX & binary `.FIT` import/export**, Turn-Cue & Reverse GPX, Merge 2 Trips, CSV, ZIP+SHA-256, PDF, **PNG Story Card**, HTML | JSON backup/restore, GPX/route share links | GPX, TCX, FIT, bulk export |
| **Video & Comms** | **100× Canvas/MediaRecorder** + YouTube OAuth + **PTT Walkie-Talkie / 4-cam WebRTC** + **Discreet Safety Mode** | Canvas flyover video + YouTube OAuth | Photo/video feed attachments + Beacon SMS |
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

> **Wave 8 Tooling:** `TripsScreen` supports atomic **Merge 2 Trips** (chronological GPS merge, media reassignment, recomputed totals/moving time/elevation/HR/power/cadence), grouped **`Import / Export ▾`** actions, and `TripSummaryView` consolidates secondary exports (`ZIP`, `PDF`, `GPX`, `TCX`, `FIT`, `Story Card`, `JSON`, `Crop`) under a clean **`Export ▾`** menu.

> **Chain Mesh Safety & Multi-Room Virtual Safe Teams:** `meshChainSafety.ts` computes connected peer-to-peer chains (`p1 ↔ p2 ↔ … ↔ p20`) from Haversine distances, flags bridge cut-edges (Tarjan's algorithm) and stretching links (`≥80%` range), and alerts isolated hikers with exact distance and compass bearing back to the nearest main-group member (haptic + optional voice alert). `multiRoomPool.ts` maintains up to `5` concurrent `/ws/live-room` WebSocket connections so users can join, leave, and switch across multiple Virtual Safe Team rooms simultaneously while keeping GPS sharing, unread badges, and separation alerts live in every room. `MeshRelayRouter` + `getNativeMeshRelayPlugin()` define the drop-in contract for zero-LTE native Capacitor builds (Apple Multipeer Connectivity / Google Nearby Connections).

---

## 5. Known Architectural Trade-Offs & Future Upgrade Path

| Area | Current Constraint | Upgrade Path if Needed |
| :--- | :--- | :--- |
| **Offline Phone-to-Phone Mesh (No LTE/5G)** | Web browsers cannot run Wi-Fi Direct or Bluetooth LE mesh relays without internet | Install native Capacitor iOS/Android shell implementing `MeshRelay` plugin (Apple Multipeer Connectivity / Google Nearby Connections `P2P_CLUSTER`, ~50–100 m hops; or external LoRa/Meshtastic radios for multi-km trails) |
| **Locked-Screen GPS / Safety** | iOS Safari suspends web GPS & mic after screen lock; OS privacy dots cannot be hidden | Wrap in a native Capacitor/iOS/Android shell with background location & push notifications |
| **Closed-App Safety Alerts** | Parent monitor tab must stay open or allow browser notifications | Add Web Push (VAPID) + SMS provider (e.g., Twilio) |
| **Cross-Device Auto-Sync** | Manual 6-digit relay or ZIP file between devices | Add opt-in encrypted cloud backup (e.g., Firestore/Drive) |
| **Large Live Video Rooms (>10 viewers)** | P2P WebRTC uploads 1 copy per viewer | Integrate an SFU/relay (LiveKit, Cloudflare Calls, or Mux) |
| **Wearable Ecosystem** | Manual `.FIT`/`TCX`/`GPX` import + Web Bluetooth HR & Power (`0x1818`) | Add optional Garmin/Coros/Strava cloud webhook bridge |
| **Multi-User Segments & Clubs** | Solo local PRs only | Add opt-in shared room/club segment store on a hosted DB |
