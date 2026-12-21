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

---

## 5. Offline Multi-Hop Mesh Radio Plugin (`MeshRelay`) — Zero LTE/5G

Standard mobile web browsers cannot access Wi-Fi Direct or Bluetooth LE mesh relays without internet. `src/services/nativeBridge.ts` defines `NativeMeshRelayPluginLike` (`getNativeMeshRelayPlugin()`) and `src/services/meshChainSafety.ts` provides `MeshRelayRouter` (TTL forwarding, packet deduplication, room isolation).

Register a Capacitor plugin named **`MeshRelay`** in your native shell to enable phone-to-phone chains (`p1 ↔ p2 ↔ … ↔ p20`) with zero cell signal:

### iOS (Swift — Apple Multipeer Connectivity)
```swift
import Foundation
import Capacitor
import MultipeerConnectivity

@objc(MeshRelayPlugin)
public class MeshRelayPlugin: CAPPlugin, MCSessionDelegate, MCNearbyServiceAdvertiserDelegate, MCNearbyServiceBrowserDelegate {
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
*(Add `NSLocalNetworkUsageDescription` and `NSBonjourServices` = `_wp-mesh._tcp` & `_wp-mesh._udp` to `Info.plist`.)*

### Android (Kotlin — Google Nearby Connections `P2P_CLUSTER`)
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

> **Range reality:** Phone Wi-Fi Direct / BLE hops typically cover ~30–100 m in forest or canyon terrain. For 1–10+ km mountain spacing, pair phones with external **LoRa / Meshtastic** radios.
