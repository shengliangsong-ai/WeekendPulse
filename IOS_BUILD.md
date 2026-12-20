# Compiling Weekend Pulse to a Native iOS App (Capacitor)

Weekend Pulse is configured with **Capacitor** (`capacitor.config.ts`) and a runtime bridge (`src/services/nativeBridge.ts`) so the Vite `dist/` bundle packages cleanly into a native Xcode iOS project without changing the web UI.

## Prerequisites (on a Mac)
- **macOS** with **Xcode 15+** (free from the Mac App Store)
- **Node.js 22+** and **CocoaPods** (`brew install cocoapods`)
- An **Apple Developer Account** (free Apple ID works for local 7-day device installs; $99/yr required for TestFlight and App Store)

---

## 1. Quick Start: Generate & Open the Xcode Project

```bash
git clone https://github.com/shengliangsong-ai/WeekendPulse.git
cd WeekendPulse
npm install
```

*(Optional — for `/api/elevation`, `/api/sync-relay`, `/ws/live-room`, `/ws/safety`, and share/QR links inside the native app)* set your hosted backend URL before building:

```bash
export VITE_API_BASE_URL="https://weekend-pulse.ai.studio"
```

Then generate the iOS project, sync the web build, and open Xcode:

```bash
npm run cap:add:ios   # Run once to create ios/
npm run cap:ios       # Runs vite build + cap sync ios + opens Xcode
```

Whenever you pull new web changes later, just run:

```bash
npm run cap:ios
```

---

## 2. Required `Info.plist` Permissions (Xcode → `ios/App/App/Info.plist`)

Add these privacy descriptions so iOS permits GPS, camera, mic, and Bluetooth sensors:

```xml
<key>NSLocationWhenInUseUsageDescription</key>
<string>Weekend Pulse records your route, speed, distance, and elevation during activities.</string>
<key>NSLocationAlwaysAndWhenInUseUsageDescription</key>
<string>Weekend Pulse continues recording GPS tracks and safety breadcrumbs when your screen is locked.</string>
<key>NSCameraUsageDescription</key>
<string>Weekend Pulse captures geotagged photos, video clips, and optional live group camera angles.</string>
<key>NSMicrophoneUsageDescription</key>
<string>Weekend Pulse uses the microphone for trip video audio, live push-to-talk rooms, and safety audio clips.</string>
<key>NSBluetoothAlwaysUsageDescription</key>
<string>Weekend Pulse pairs with Bluetooth heart rate monitors and cycling power meters.</string>
```

Enable **Background Modes** in Xcode (*Signing & Capabilities → + Capability → Background Modes*):
- **Location updates** (continuous GPS when locked)
- **Audio, AirPlay, and Picture in Picture** (live room walkie-talkie audio)
- **Uses Bluetooth LE accessories** (HR & power sensors)

---

## 3. Optional Native Plugins (True Locked-Screen GPS & iOS Bluetooth)

The web build stays zero-dependency in browsers. Once your `ios/` folder exists on your Mac, install these Capacitor plugins to unlock full iOS hardware parity:

- **Background GPS (locked-screen tracking):**
  ```bash
  npm install @capacitor-community/background-geolocation
  npx cap sync ios
  ```
- **Native CoreBluetooth (HR `0x180D` & Power Meter `0x1818` on iPhone, since iOS Safari lacks Web Bluetooth):**
  ```bash
  npm install @capacitor-community/bluetooth-le
  npx cap sync ios
  ```

`src/services/nativeBridge.ts`, `src/services/sessionManager.ts`, and `src/services/wearableBluetooth.ts` are already pre-wired to automatically activate `BackgroundGeolocation` and `BluetoothLe` (HR `0x180D`, Power `0x1818`, Cadence `0x1816`) once installed in Xcode. Check **Settings → Runtime Environment** to confirm which native plugins are active.

---

## 4. Notes for Native Networking & Deployment
- When `VITE_API_BASE_URL` is set, all `/api/*`, `/ws/*`, and generated QR/invite share URLs automatically target that HTTPS/WSS origin instead of `capacitor://localhost`.
- `server.ts` already allows CORS on `/api/*` for native Capacitor origins (`capacitor://localhost`, `ionic://localhost`, and `https://localhost`).
- Purely offline features (GPS tracking, IndexedDB history, GPX/TCX/FIT import/export, Splits/Zones/Power analytics, video rendering, PDF/HTML export) work completely offline with zero server needed.
