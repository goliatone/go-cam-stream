import AppKit
import WebKit

// In-memory fixtures for the snapshot harness. The camera service answers
// from fixed values on the caller's turn, permissions never prompt, and the
// call page never loads, so no state can launch a process, open a device or
// reach the network.

/// The proposal's sample values, shared by every state.
enum Sample {
    static let webcam = "FaceTime HD Camera"
    static let webcamID = "uid:snapshot-facetime-hd"
    static let microphone = "MacBook Pro Microphone"
    static let microphoneID = "snapshot-built-in-microphone"
    static let server = "http://localhost:8081"
    /// The stream address the sample settings give.
    static let endpoint = "rtsp://192.168.1.20:8554/macbook"
    static let shareID = "k7"
    static let shareLink = "https://camera.example.com/s/k7#snapshot-token"
    static let roomID = String(repeating: "A", count: 43)
    /// 8:54 PM in UTC on the proposal's day. A link that ends in 47 minutes
    /// ends at 9:41 PM, as on the board.
    static let now = ISO8601DateFormatter().date(from: "2026-12-03T20:54:00Z")!
    static let locale = Locale(identifier: "en_US")
    static let timeZone = TimeZone(identifier: "UTC")!

    /// macbook on FaceTime HD Camera with the microphone, streamed to the LAN.
    static var configuration: CameraConfig {
        var config = CameraConfig()
        config.device = webcamID
        config.listen = "0.0.0.0"
        config.host = "192.168.1.20"
        config.port = 8554
        config.path = "macbook"
        config.audioEnabled = true
        config.audioDeviceID = microphoneID
        return config
    }

    static let streaming: [String: Any] = [
        "state": "streaming", "frames": 30, "audio": ["enabled": true, "state": "live", "packets": 240],
    ]

    /// Sharing set up with an HTTPS guest page and a relay.
    static let sharingSetup: [String: Any] = [
        "ingress_modes": [["mode": "external_https", "audience": "public"]],
        "ingress_mode": "external_https",
        "ingress_state": "ready",
        "relay_state": "ready",
        "saved": [
            "public_base_url": "https://camera.example.com", "guest_listen": "127.0.0.1:8890",
            "relay_mode": "cloudflare_turn", "relay_credential_set": true,
        ],
    ]

    static let noShare: [String: Any] = [
        "camera_id": SharingModel.cameraID, "state": "stopped", "media": "idle", "viewers": 0, "viewer_limit": 0,
    ]

    static func share(viewers: Int, limit: Int, expires: Date) -> [String: Any] {
        ["share_id": shareID, "camera_id": SharingModel.cameraID, "state": "available", "media": "live",
         "audience": "public", "expires_at": ISO8601DateFormatter().string(from: expires),
         "viewers": viewers, "viewer_limit": limit]
    }

    /// Start Call's reply: a hosted room on the sample server, whose
    /// invitation expires 52 minutes from `now`, as on the board.
    static var hostAdmission: [String: Any] {
        let page = "https://camera.example.com/r/" + roomID
        let room: [String: Any] = [
            "room_id": roomID, "version": 1, "state": "waiting", "generation": 1,
            "expires_at": "2026-12-03T21:46:00Z",
            "participants": [["role": "host", "joined": false, "publication": ["microphone": false, "camera": false]]],
        ]
        return ["result": ["page_url": page, "invitation_url": page + "#snapshot-invitation",
                           "admission": ["room": room, "role": "host", "token": "snapshot-grant"]]]
    }

    /// Start Call's reply when the guest link isn't reachable.
    static let unreachableCall: [String: Any] = [
        "error": ["code": "setup_failed", "retryable": true, "setup": "public_route_unreachable"],
    ]
}

/// Camera service stand-in. It speaks the camera, sharing and call
/// contracts of a current helper and replies at once, from fixed values.
final class SnapshotHelper: CameraHelper, SharingHelper, ConversationHelper {
    var onReady: (() -> Void)?
    var onEvent: (([String: Any]) -> Void)?
    var onFailure: ((HelperFailure) -> Void)?
    var onExit: (() -> Void)?
    var onSharingEvent: (([String: Any]) -> Void)?
    let previewVersion = 1
    let audioVersion = 1
    let sharingVersion = 1
    let conversationVersion = 1
    let callRecoveryVersion = 1
    var idle: Bool { true }

    var configuration = Sample.configuration
    /// What `status` reports. A state sets it to streaming.
    var status: [String: Any] = ["state": "stopped"]
    /// The share `sharing_status` reports, if any.
    var share: [String: Any]?
    /// Start Call's reply.
    var callReply: [String: Any] = ["error": ["code": "transport"]]

    func launch(executable: URL, directory: URL) { onReady?() }

    func request(_ method: String, config: CameraConfig?, previewGeneration: String?, completion: @escaping ([String: Any]) -> Void) {
        switch method {
        case "config": completion(["result": try! configuration.helperObject(audioSupported: true)])
        case "configure":
            if let config { configuration = config }
            completion(["result": try! configuration.helperObject(audioSupported: true)])
        case "devices": completion(["result": [["index": "0", "name": Sample.webcam, "id": Sample.webcamID]]])
        case "audio_devices": completion(["result": [["id": Sample.microphoneID, "name": Sample.microphone]]])
        case "start": status = ["state": "starting"]; completion(["result": status])
        case "status": completion(["result": status])
        case "stop": status = ["state": "stopped"]; completion(["result": status])
        // The preview is a still picture, and nothing is exported here.
        default: completion(["error": ["code": "preview_unavailable"]])
        }
    }

    func requestSharing(_ method: SharingMethod, arguments: NativeSharingRequest.Arguments?, completion: @escaping ([String: Any]) -> Void) {
        switch method {
        case .setup: completion(["result": Sample.sharingSetup])
        case .status: completion(["result": share ?? Sample.noShare])
        case .copyLink: completion(["result": ["url": Sample.shareLink]])
        default: completion(["error": ["code": "invalid_request"]])
        }
    }

    /// Tells the sharing model about the share, as the helper's event does.
    func publishShare() {
        onSharingEvent?(["version": 1, "event": "sharing_changed", "result": share ?? Sample.noShare])
    }

    func requestConversation(_ method: ConversationMethod, roomID: String?, invitation: String?,
                             completion: @escaping ([String: Any]) -> Void) {
        switch method {
        case .create: completion(callReply)
        case .checkRoute: completion(["result": true])
        case .end, .leave: completion(["result": ["state": "ended"]])
        default: completion(["error": ["code": "invalid_request"]])
        }
    }

    func recoverGuestDeparture(_ guest: NativeGuestDeparture, roomID: String, completion: @escaping ([String: Any]) -> Void) {
        completion(["error": ["code": "invalid_request"]])
    }

    func requestGuestAdmission(_ invitation: String, token: String, completion: @escaping ([String: Any]) -> Void) {
        completion(["error": ["code": "invalid_request"]])
    }

    func recoverGuestAdmission(_ invitation: String, token: String, completion: @escaping ([String: Any]) -> Void) {
        completion(["error": ["code": "invalid_request"]])
    }

    // No lock file: nothing else competes for the camera here.
    func reserveCallCapture(in directory: URL) -> (() -> Void)? { {} }

    func shutdown() { onExit?() }
}

/// Camera and microphone access as a state sets it. A request is recorded
/// and never answered; the harness fails a state that makes one.
final class SnapshotPermissions: CameraPermissions {
    var video = "authorized"
    var audio = "authorized"
    private(set) var requested: [CameraMedia] = []
    func status(_ media: CameraMedia) -> String { media == .audio ? audio : video }
    func request(_ media: CameraMedia, completion: @escaping () -> Void) { requested.append(media) }
}

/// Keeps the call page from loading. There is no call server here, and a
/// page that fails to load ends the call.
final class PageBlocker: NSObject, WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(.cancel)
    }
}

/// Covers the call page, which never loads here, in the stage's black.
final class BlankView: NSView {
    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.setFill()
        dirtyRect.fill()
    }
}

/// The time every state reads. States set it while they build up elapsed
/// time and leave it at `Sample.now`.
final class SnapshotClock {
    var now = Sample.now
}

enum Still {
    /// A plain room at the stream's 1280 × 720: a wall, a window and a person
    /// at a desk. It stands in for the camera picture and draws the same
    /// way every run.
    static func picture() -> CGImage {
        let width = 1280, height = 720
        let w = CGFloat(width), h = CGFloat(height)
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        func color(_ hex: UInt32) -> CGColor {
            CGColor(srgbRed: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255,
                    blue: CGFloat(hex & 0xff) / 255, alpha: 1)
        }
        func gradient(_ from: UInt32, _ to: UInt32) -> CGGradient {
            CGGradient(colorsSpace: space, colors: [color(from), color(to)] as CFArray, locations: [0, 1])!
        }
        // The wall, lighter toward the ceiling.
        context.drawLinearGradient(gradient(0x4d453c, 0x26211c), start: CGPoint(x: 0, y: h), end: .zero, options: [])
        // Daylight through a window on the left.
        let window = CGRect(x: w * 0.07, y: h * 0.36, width: w * 0.25, height: h * 0.5)
        context.saveGState()
        context.addPath(CGPath(roundedRect: window, cornerWidth: 6, cornerHeight: 6, transform: nil))
        context.clip()
        context.drawLinearGradient(gradient(0xcdd7de, 0x8d9eab), start: CGPoint(x: window.minX, y: window.maxY),
                                   end: CGPoint(x: window.maxX, y: window.minY), options: [])
        context.restoreGState()
        context.setFillColor(color(0x3a332c))
        context.fill(CGRect(x: window.midX - 4, y: window.minY, width: 8, height: window.height))
        context.fill(CGRect(x: window.minX, y: window.midY - 4, width: window.width, height: 8))
        // A shelf on the right.
        context.setFillColor(color(0x1f1b17))
        context.fill(CGRect(x: w * 0.74, y: h * 0.62, width: w * 0.2, height: 10))
        context.setFillColor(color(0x5e6b4f))
        context.fillEllipse(in: CGRect(x: w * 0.78, y: h * 0.62 + 10, width: 70, height: 60))
        // The desk.
        context.setFillColor(color(0x18140f))
        context.fill(CGRect(x: 0, y: 0, width: w, height: h * 0.12))
        // The person: shoulders, neck, hair and face.
        context.setFillColor(color(0x2f4459))
        context.fillEllipse(in: CGRect(x: w * 0.5 - 260, y: -h * 0.2, width: 520, height: h * 0.52))
        context.setFillColor(color(0xa9846a))
        context.fill(CGRect(x: w * 0.5 - 42, y: h * 0.26, width: 84, height: 70))
        context.setFillColor(color(0x2a201a))
        context.fillEllipse(in: CGRect(x: w * 0.5 - 104, y: h * 0.4, width: 208, height: 236))
        context.setFillColor(color(0xc09a7c))
        context.fillEllipse(in: CGRect(x: w * 0.5 - 92, y: h * 0.33, width: 184, height: 224))
        return context.makeImage()!
    }
}
