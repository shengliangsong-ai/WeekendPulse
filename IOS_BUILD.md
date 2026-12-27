# Converting Weekend Pulse to a Native iPhone App (Capacitor iOS Guide)

This guide walks step by step through converting the **Weekend Pulse** React/Vite web app into a real **native iPhone app (`.ipa`)** using **Capacitor 9**, which is already installed and configured in this repository (`capacitor.config.ts`, `@capacitor/core`, `@capacitor/cli`, and `@capacitor/ios` `^9.2.0`).

---

## How the Conversion Works

```mermaid
flowchart LR
  Web["React 19 + Vite App<br/>(src/)"] -->|"npm run build"| Dist["Static Bundle<br/>(dist/)"]
  Dist -->|"npx cap sync ios"| Xcode["Native Xcode Shell<br/>(ios/App/App.xcworkspace)"]
  Bridge["src/services/nativeBridge.ts"] <-->|"JS ↔ Swift"| Plugins["Native iOS Plugins<br/>Background GPS · CoreBluetooth<br/>Haptics · Multipeer Mesh"]
  Xcode -->|"Sign & Build"| iPhone["Physical iPhone<br/>(Local / TestFlight / App Store)"]
  iPhone -->|"HTTPS / WSS via VITE_API_BASE_URL"| Server["Hosted Server<br/>(/api/* · /ws/live-room · /ws/safety)"]
```

- **App ID:** `com.weekendpulse.app` (defined in `capacitor.config.ts`)
- **App Name:** `Weekend Pulse`
- **Scheme:** `capacitor://localhost` (offline app bundle loads directly from the iPhone with zero network required)
- **Live Server Features:** `/api/*`, `/ws/live-room`, `/ws/safety`, QR codes, and share links automatically route to `VITE_API_BASE_URL` via `src/services/nativeBridge.ts`. `server.ts` already allows CORS from Capacitor iOS origins.

---

## Why Convert? What Improves on Native iPhone

| Priority | Area | Current PWA Today | Capacitor Wrapper | Pure Swift / SwiftUI |
| :--- | :--- | :--- | :--- | :--- |
| **Highest** | **Locked-screen GPS & elevation** | Suspended by Safari on lock; uses Pocket Dim + Wake Lock | Background `CLLocationManager` plugin | Adds `CMAltimeter` barometer, motion auto-pause & best battery life |
| **Highest** | **Bluetooth LE sensors (HR / Power / Cadence)** | Not supported on iOS Safari (no Web Bluetooth) | `@capacitor-community/bluetooth-le` | Native `CoreBluetooth` with instant background reconnect |
| **High** | **Zero-eviction storage & native Photos** | IndexedDB (`Protect Data` helps, not guaranteed) | Native SQLite / Filesystem + `PHPhotoLibrary` save | `SwiftData`/SQLite + optional **iCloud/CloudKit** auto-sync |
| **High** | **Safety Mode closed-app alerts** | Open tab required; locked screen suspends PTT/mic | APNs Push / Critical Alerts via plugin | Full Critical Alerts (bypass Silent/Focus), reliable VoIP/PTT `AVAudioSession` |
| **High** | **Hardware recap video encoding** | Browser Canvas + `MediaRecorder` (6–180s clamp) | Same web encoder unless bridged | **AVFoundation / Metal** (5–10× faster 1080p/4K H.264/HEVC, background finish) |
| **Medium** | **Offline phone-to-phone mesh (zero LTE)** | Impossible in browser | `MeshRelayPlugin.swift` (Multipeer, ~30–100 m hops) | Full Multipeer + background BLE + LoRa/Meshtastic SDK |
| **Medium** | **Lock Screen, Action Button & Watch** | Not supported | Requires native Swift extension | **Live Activities / Dynamic Island**, Widgets, **Apple Watch**, **HealthKit** |
| **Medium** | **Camera & Offline Vector Maps** | WebRTC `getUserMedia` + SVG GeoJSON packs | WebView camera/SVG maps | Native `AVCaptureSession` (multi-lens/HEIC/60fps) + 60fps Metal vector tiles |
| **Medium** | **Feel & All-Day Battery Life** | Very good; minor WebView overhead | Great UI parity, moderate WebView draw | **120Hz ProMotion**, lowest idle GPS drain (all-day rides/hikes) |

> **Recommended path:** Start with the **Capacitor iOS shell** (Sections 1–6 below) to unlock background GPS, CoreBluetooth sensors, native haptics, and optional Multipeer mesh immediately while keeping the single React codebase. Only rewrite core modules in **Swift / SwiftUI** if you need **AVFoundation** 4K video speed, **Apple Watch / HealthKit**, **Dynamic Island Live Activities**, or **all-day century-ride battery efficiency**.

---

## 1. Prerequisites

You need a **Mac** to compile and install native iPhone apps:

| Requirement | Details |
| :--- | :--- |
| **macOS + Xcode** | Xcode 15+ (free from the Mac App Store). Launch once to finish installing command-line tools. |
| **Node.js** | Node.js **22+** (`node -v`) |
| **CocoaPods** | Install via Homebrew (`brew install cocoapods`) or Ruby (`sudo gem install cocoapods`) |
| **Apple Account** | **Free Apple ID** works for local installs on your own iPhone (re-sign every **7 days**). **$99/yr Apple Developer Program** removes the 7-day limit and unlocks **TestFlight** and the **App Store**. |
| **Physical iPhone** | Connected by USB cable (first install) running iOS 15+ |

> **Windows / Linux users:** You cannot run Xcode locally. You can still use the repo from GitHub Actions (`macos-latest` runner), Codemagic, Ionic Appflow, or Expo EAS to generate signed iOS builds in the cloud.

---

## 2. Clone, Build & Create the Xcode Project

Run these commands on your Mac:

```bash
git clone https://github.com/shengliangsong-ai/WeekendPulse.git
cd WeekendPulse
npm install
```

Set your hosted backend URL so live rooms, safety alerts, elevation lookups, and transfer relays work inside the native app (skip this only if you want a 100% offline solo app):

```bash
export VITE_API_BASE_URL="https://weekend-pulse.ai.studio"
```

*(Tip: You can also save `VITE_API_BASE_URL=https://weekend-pulse.ai.studio` in a local `.env` file so Vite picks it up automatically on every build.)*

Now generate the `ios/` Xcode project and open it:

```bash
npm run cap:add:ios   # Run ONCE to create the ios/ folder
npm run cap:ios       # Runs: vite build && npx cap sync ios && npx cap open ios
```

Available npm scripts in `package.json`:

| Script | What It Does |
| :--- | :--- |
| `npm run cap:add:ios` | Creates `ios/` native Xcode project (one-time setup) |
| `npm run cap:sync` | Rebuilds `dist/` and copies web assets + plugins into `ios/` |
| `npm run cap:ios` | Runs `cap:sync` and opens `ios/App/App.xcworkspace` in Xcode |

---

## 3. Configure Signing & Run on Your iPhone

Inside Xcode (make sure you opened **`App.xcworkspace`**, not `App.xcodeproj`):

1. Select the **`App`** project in the left sidebar → **`Signing & Capabilities`** tab.
2. Check **Automatically manage signing**.
3. Choose your **Team** (sign in via *Xcode → Settings → Accounts* if not listed).
4. Confirm **Bundle Identifier** is `com.weekendpulse.app` (if taken on a free Apple ID, add your initials, e.g. `com.weekendpulse.yourname`).
5. Plug in your iPhone via USB, unlock it, and tap **Trust This Computer**.
6. On the iPhone, turn on **Developer Mode**:
   - *Settings → Privacy & Security → Developer Mode → On* (iPhone restarts once).
7. Select your iPhone in Xcode's top device picker and click **Run (▶)**.
8. First launch only — if iOS shows *"Untrusted Developer"*:
   - On your iPhone: *Settings → General → VPN & Device Management → Developer App → Trust*.

---

## 4. Required `Info.plist` Permissions & Background Modes

Open `ios/App/App/Info.plist` (or use Xcode's **Info** tab) and add the required privacy strings so iOS permits GPS, camera, microphone, and Bluetooth sensors:

```xml
<key>NSLocationWhenInUseUsageDescription</key>
<string>Weekend Pulse records your route, speed, distance, and elevation during activities.</string>
<key>NSLocationAlwaysAndWhenInUseUsageDescription</key>
<string>Weekend Pulse continues recording GPS tracks and safety breadcrumbs when your screen is locked.</string>
<key>NSCameraUsageDescription</key>
<string>Weekend Pulse captures geotagged photos, video clips, and optional live group camera angles.</string>
<key>NSMicrophoneUsageDescription</key>
<string>Weekend Pulse uses the microphone for trip video audio, live push-to-talk rooms, and safety audio clips.</string>
<key>NSPhotoLibraryUsageDescription</key>
<string>Weekend Pulse lets you import trip photos and videos with GPS metadata.</string>
<key>NSPhotoLibraryAddUsageDescription</key>
<string>Weekend Pulse saves exported trip recap videos and story cards to your Photos library.</string>
<key>NSBluetoothAlwaysUsageDescription</key>
<string>Weekend Pulse pairs with Bluetooth heart rate monitors, cycling power meters, and cadence sensors.</string>
```

*(Optional — only needed if enabling the **Offline Multipeer Mesh** plugin in Section 8 below):*

```xml
<key>NSLocalNetworkUsageDescription</key>
<string>Weekend Pulse discovers nearby teammates directly without cell service to keep the group connected.</string>
<key>NSBonjourServices</key>
<array>
  <string>_wp-mesh._tcp</string>
  <string>_wp-mesh._udp</string>
</array>
```

Enable **Background Modes** in Xcode (*Target `App` → Signing & Capabilities → `+ Capability` → Background Modes*):

- **Location updates** — keeps GPS recording alive when the screen locks
- **Audio, AirPlay, and Picture in Picture** — keeps live walkie-talkie audio active
- **Uses Bluetooth LE accessories** — keeps heart rate / power meter telemetry connected

*(Optional for cleaner App Store review)* add this key to `Info.plist` if your app uses only standard HTTPS/TLS:

```xml
<key>ITSAppUsesNonExemptEncryption</key>
<false/>
```

---

## 5. App Icon & Splash Screen

This repo already includes high-resolution icons in `public/`:
- `public/pwa-512x512.png`
- `public/pwa-maskable-512x512.png`
- `public/apple-touch-icon.png`

### Option A — Automatic Generator (Recommended)
```bash
mkdir -p resources
cp public/pwa-512x512.png resources/icon-only.png
cp public/pwa-maskable-512x512.png resources/splash.png
npm install -D @capacitor/assets
npx capacitor-assets generate --ios
npm run cap:sync
```

### Option B — Manual in Xcode
1. Drag a **1024×1024 PNG** (no transparency / no rounded corners) into `ios/App/App/Assets.xcassets/AppIcon.appiconset`.
2. Customize `LaunchScreen.storyboard` background color (`#f8fafc` or `#0f172a`) to match the app.

---

## 6. Optional Native Hardware Plugins

The web build stays zero-dependency in browsers. After creating `ios/`, install any of these plugins to unlock full iOS hardware parity (all three are pre-wired in `src/services/nativeBridge.ts`):

| Capability | Install Command | Notes |
| :--- | :--- | :--- |
| **Locked-Screen Background GPS** | `npm install @capacitor-community/background-geolocation` | Automatically detected by `sessionManager.ts` when recording |
| **Native CoreBluetooth (HR / Power / Cadence)** | `npm install @capacitor-community/bluetooth-le` | Unlocks HR (`0x180D`), Power (`0x1818`), and Cadence (`0x1816`) on iPhone (iOS Safari lacks Web Bluetooth) |
| **Tactile Haptics** | `npm install @capacitor/haptics` | Native Taptic Engine feedback on Start/Lap/Finish & separation alerts |

After installing any plugin, run:

```bash
npm run cap:sync
```

Verify active plugins inside the running iPhone app under **Settings → Runtime Environment**.

---

## 7. Deep Links (Optional — `/?room=CODE`, `/?pair=ID`, `/?sync=CODE`, `/?safety=CODE`)

To make invite links or QR codes open straight inside the native app:

1. **Custom URL Scheme** (quickest setup):
   - In Xcode → *Target `App` → Info → URL Types → `+`*
   - Set **Identifier:** `com.weekendpulse.app`
   - Set **URL Schemes:** `weekendpulse`
2. **Universal Links (`https://weekend-pulse.ai.studio/...`)**:
   - In Xcode → *Signing & Capabilities → `+ Capability` → Associated Domains*
   - Add `applinks:weekend-pulse.ai.studio`
   - Host an `apple-app-site-association` JSON file at `https://weekend-pulse.ai.studio/.well-known/apple-app-site-association` matching your Apple Team ID and `com.weekendpulse.app`.

---

## 8. Offline Multi-Hop Mesh Radio Plugin (`MeshRelay`) — Zero LTE/5G

Standard web browsers cannot access Wi-Fi Direct or Bluetooth LE mesh relays without internet. `src/services/nativeBridge.ts` defines `NativeMeshRelayPluginLike` (`getNativeMeshRelayPlugin()`) and `src/services/meshChainSafety.ts` provides `MeshRelayRouter` (TTL forwarding, packet deduplication, room isolation).

To enable true zero-LTE phone-to-phone chains (`p1 ↔ p2 ↔ … ↔ p20`):

1. Add a Swift file `ios/App/App/MeshRelayPlugin.swift` to the `App` target in Xcode.
2. Add the matching Capacitor plugin registration (`MeshRelayPlugin.m` Objective-C macro or `CAPBridgedPlugin` conformance in Capacitor 6+/9+) so Capacitor exposes the plugin name **`MeshRelay`**.
3. Ensure `NSLocalNetworkUsageDescription` and `NSBonjourServices` from Section 4 are in `Info.plist`.

### iOS (Swift — Apple Multipeer Connectivity)
```swift
import Foundation
import Capacitor
import MultipeerConnectivity

@objc(MeshRelayPlugin)
public class MeshRelayPlugin: CAPPlugin, CAPBridgedPlugin, MCSessionDelegate, MCNearbyServiceAdvertiserDelegate, MCNearbyServiceBrowserDelegate {
    public let identifier = "MeshRelayPlugin"
    public let jsName = "MeshRelay"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startMesh", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopMesh", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "broadcastPacket", returnType: CAPPluginReturnPromise),
    ]

    private let serviceType = "wp-mesh" // <= 15 chars, lowercase/hyphen only
    private var myPeerId: MCPeerID?
    private var session: MCSession?
    private var advertiser: MCNearbyServiceAdvertiser?
    private var browser: MCNearbyServiceBrowser?
    private var activeRoomId: String = ""

    @objc func startMesh(_ call: CAPPluginCall) {
        let roomId = call.getString("roomId") ?? ""
        let peerId = call.getString("peerId") ?? UUID().uuidString
        let displayName = call.getString("displayName") ?? "Hiker"
        activeRoomId = roomId
        let id = MCPeerID(displayName: "\(peerId.prefix(12)):\(displayName.prefix(16))")
        myPeerId = id
        let sess = MCSession(peer: id, securityIdentity: nil, encryptionPreference: .required)
        sess.delegate = self
        session = sess
        let adv = MCNearbyServiceAdvertiser(peer: id, discoveryInfo: ["room": roomId], serviceType: serviceType)
        adv.delegate = self
        adv.startAdvertisingPeer()
        advertiser = adv
        let br = MCNearbyServiceBrowser(peer: id, serviceType: serviceType)
        br.delegate = self
        br.startBrowsingForPeers()
        browser = br
        call.resolve()
    }

    @objc func stopMesh(_ call: CAPPluginCall) {
        advertiser?.stopAdvertisingPeer()
        browser?.stopBrowsingForPeers()
        session?.disconnect()
        advertiser = nil; browser = nil; session = nil
        call.resolve()
    }

    @objc func broadcastPacket(_ call: CAPPluginCall) {
        guard let sess = session, !sess.connectedPeers.isEmpty,
              let json = call.getString("payloadJson"),
              let data = json.data(using: .utf8) else { call.resolve(); return }
        try? sess.send(data, toPeers: sess.connectedPeers, with: .reliable)
        call.resolve()
    }

    public func browser(_ browser: MCNearbyServiceBrowser, foundPeer peerID: MCPeerID, withDiscoveryInfo info: [String: String]?) {
        if info?["room"] == activeRoomId, let sess = session {
            browser.invitePeer(peerID, to: sess, withContext: nil, timeout: 15)
        }
    }
    public func advertiser(_ advertiser: MCNearbyServiceAdvertiser, didReceiveInvitationFromPeer peerID: MCPeerID, withContext context: Data?, invitationHandler: @escaping (Bool, MCSession?) -> Void) {
        invitationHandler(true, session)
    }
    public func session(_ session: MCSession, didReceive data: Data, fromPeer peerID: MCPeerID) {
        if let json = String(data: data, encoding: .utf8) {
            notifyListeners("packet", data: ["roomId": activeRoomId, "payloadJson": json])
        }
    }
    public func session(_ session: MCSession, peer peerID: MCPeerID, didChange state: MCSessionState) {
        notifyListeners("peersChanged", data: ["roomId": activeRoomId, "nearbyPeerIds": session.connectedPeers.map { $0.displayName }])
    }
    public func browser(_ browser: MCNearbyServiceBrowser, lostPeer peerID: MCPeerID) {}
    public func session(_ session: MCSession, didReceive stream: InputStream, withName streamName: String, fromPeer peerID: MCPeerID) {}
    public func session(_ session: MCSession, didStartReceivingResourceWithName resourceName: String, fromPeer peerID: MCPeerID, with progress: Progress) {}
    public func session(_ session: MCSession, didFinishReceivingResourceWithName resourceName: String, fromPeer peerID: MCPeerID, at localURL: URL?, withError error: Error?) {}
}
```

### Android Equivalent (Kotlin — Google Nearby Connections `P2P_CLUSTER`)
```kotlin
// Gradle: implementation("com.google.android.gms:play-services-nearby:19.3.0")
@CapacitorPlugin(name = "MeshRelay")
class MeshRelayPlugin : Plugin() {
    private val strategy = Strategy.P2P_CLUSTER
    private val connectedEndpoints = mutableSetOf<String>()
    private var activeRoomId = ""

    @PluginMethod fun startMesh(call: PluginCall) {
        activeRoomId = call.getString("roomId") ?: ""
        val name = call.getString("displayName") ?: "Hiker"
        val serviceId = "com.weekendpulse.mesh.$activeRoomId"
        val client = Nearby.getConnectionsClient(context)
        client.startAdvertising(name, serviceId, connCallback, AdvertisingOptions.Builder().setStrategy(strategy).build())
        client.startDiscovery(serviceId, discCallback, DiscoveryOptions.Builder().setStrategy(strategy).build())
        call.resolve()
    }

    @PluginMethod fun stopMesh(call: PluginCall) {
        Nearby.getConnectionsClient(context).stopAllEndpoints()
        connectedEndpoints.clear()
        call.resolve()
    }

    @PluginMethod fun broadcastPacket(call: PluginCall) {
        val json = call.getString("payloadJson") ?: return call.resolve()
        if (connectedEndpoints.isNotEmpty()) {
            Nearby.getConnectionsClient(context).sendPayload(
                connectedEndpoints.toList(),
                Payload.fromBytes(json.toByteArray(Charsets.UTF_8))
            )
        }
        call.resolve()
    }
    // In connCallback / discCallback: auto-accept connections within same roomId and
    // emit notifyListeners("packet", ...) when PayloadCallback.onPayloadReceived fires.
}
```

> **Range reality:** Phone Wi-Fi Direct / BLE / Multipeer hops typically cover **~30–100 m** in trees or canyon terrain. For **1–10+ km** mountain spacing, pair phones with external **LoRa / Meshtastic** radios.

---

## 9. Updating the iPhone App After Code Changes

Whenever you pull new web updates from GitHub:

```bash
git pull
npm install
export VITE_API_BASE_URL="https://weekend-pulse.ai.studio"
npm run cap:ios
```

Then click **Run (▶)** in Xcode. Your saved trips and settings in IndexedDB remain intact on the device as long as the **Bundle Identifier** stays the same.

---

## 10. TestFlight & App Store Submission Checklist

Requires a **$99/yr Apple Developer Program** membership:

1. **Create the App Record** in [App Store Connect](https://appstoreconnect.apple.com) using Bundle ID `com.weekendpulse.app`.
2. **Bump Version & Build Number** in Xcode (*Target `App` → General → Identity*):
   - Version: e.g. `1.0.0`
   - Build: increment every upload (`1`, `2`, `3`, …)
3. **Select Destination:** Choose **`Any iOS Device (arm64)`** in Xcode's top bar.
4. **Archive:** *Product → Archive*.
5. **Upload:** In Organizer, click **Distribute App → App Store Connect → Upload**.
6. **TestFlight:** Once processed (~5–15 min), invite up to 10,000 external testers.
7. **App Review Notes (recommended):**
   - Explain clearly that **offline GPS tracking, analytics, and video rendering require zero login**, and that **Live Rooms / Safety Mode** are user-initiated opt-in features.
   - Note that all `Info.plist` permission strings accurately describe why location, camera, mic, and Bluetooth are used.
   - Provide a short privacy policy URL matching the local-first storage model.

---

## 11. Common Troubleshooting

| Issue | Cause & Fix |
| :--- | :--- |
| **`pod install` fails** | Run `cd ios/App && pod repo update && pod install` (on Apple Silicon Macs, ensure CocoaPods isn't running under mismatched Rosetta architecture). |
| **Opening `App.xcodeproj` gives missing module errors** | Always open **`ios/App/App.xcworkspace`** (created by CocoaPods / `npm run cap:ios`). |
| **"Untrusted Developer" on iPhone** | On iPhone: *Settings → General → VPN & Device Management → Developer App → Trust*. |
| **App stops launching after 7 days** | Expected with a **free Apple ID**. Re-connect to Xcode and press **Run (▶)** to refresh the signing profile, or upgrade to the $99/yr Developer account. |
| **Live Rooms or Transfer Relay fail inside native app** | Verify `VITE_API_BASE_URL` was exported **before** running `npm run cap:sync`, and confirm `https://weekend-pulse.ai.studio/api/health` loads in Safari. |
| **GPS stops when iPhone screen locks** | Install `@capacitor-community/background-geolocation` (Section 6), add `NSLocationAlwaysAndWhenInUseUsageDescription`, and enable **Location updates** under **Background Modes**. |
| **Bluetooth HR / Power meter won't pair** | Install `@capacitor-community/bluetooth-le` (Section 6) and add `NSBluetoothAlwaysUsageDescription`. Standard `WKWebView` does not support Web Bluetooth. |
| **YouTube OAuth popup blocked in native shell** | External Google OAuth redirects inside `capacitor://localhost` require configuring an iOS OAuth client ID / ASWebAuthenticationSession flow, or using manual YouTube link pasting on device. |
| **Camera/Mic prompt never appears or shows unavailable** | Verify `NSCameraUsageDescription` and `NSMicrophoneUsageDescription` are present in `ios/App/App/Info.plist`, then delete & reinstall the app on a **physical iPhone**. (The Xcode **iOS Simulator** has no hardware camera and does not pass through your MacBook webcam.) |
