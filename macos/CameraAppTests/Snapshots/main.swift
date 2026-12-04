import AppKit
import SwiftUI

// Renders the main window in the redesign's QA states, for webcap reports
// against the proposal's references:
//
//   bash scripts/snapshot-camera-app.sh <out-dir> [--appearance dark|light] [<state-id>…]
//
// Each state drives a CameraModel over the in-memory SnapshotHelper with a
// fixed clock and a still picture, hosts CameraView in an offscreen window
// as main.swift does, and draws the window's frame view, title bar included,
// at 1x into <out-dir>/<state-id>.png. It never starts the camera service,
// opens a capture device, asks for a permission or needs Screen Recording
// access. The window has to be key to draw as the person sees it, so the
// harness is the active app while it runs.

/// One reference state: how to reach it, and what to check before drawing.
struct SnapshotState {
    let id: String
    /// The reference's size in points, title bar included.
    let size: NSSize
    /// What this render can't show as the reference does.
    var note: String? = nil
    /// Whether the details panel is open, as the reference draws it.
    var details = true
    /// The panel's Your server section, checked while the panel is open.
    var server = ServerDetails(state: "Reachable", address: Sample.endpoint, viewer: URL(string: Sample.server + "/"))
    let prepare: @MainActor (SnapshotScene) async throws -> Void
    /// The model state the render must show, checked right before drawing.
    let expect: @MainActor (CameraModel) -> Bool
}

let mainWindow = NSSize(width: 1120, height: 600)
let smallestWindow = NSSize(width: 680, height: 476)

@MainActor func elapsed(_ model: CameraModel, since start: Date?) -> TimeInterval? {
    start.map { model.clock().timeIntervalSince($0) }
}

/// The status line the window's subtitle shows.
@MainActor func status(_ model: CameraModel) -> String { model.statusLine.text(at: model.clock()) }

/// The control bar while live: Stop Camera leads, the webcam and mic are
/// locked, and Share Link reads Sharing while a link is active.
@MainActor func showsLiveBar(_ model: CameraModel, sharing: Bool) -> Bool {
    let bar = model.controlBar
    return bar.stops && !bar.waiting && bar.primary.title == "Stop Camera" && bar.primary.enabled &&
        bar.webcam.title == Sample.webcam && !bar.webcam.enabled && bar.mic.title == "Mic" && !bar.mic.enabled &&
        bar.linkActive == sharing && bar.share.title == (sharing ? "Sharing" : "Share Link") && bar.call.enabled
}

/// The control bar while the stage shows a problem: every control dimmed in
/// place, Start Camera without its accent.
@MainActor func showsDimmedBar(_ model: CameraModel) -> Bool {
    let bar = model.controlBar
    return bar.waiting && [bar.webcam, bar.mic, bar.primary, bar.share, bar.call].allSatisfy { !$0.enabled } &&
        bar.primary.title == "Start Camera"
}

/// The details panel's Share link section with the sample link: 2 of 3
/// watching and 47 minutes left.
@MainActor func showsSampleLink(_ model: CameraModel) -> Bool {
    model.shareDetails(at: model.clock()) == ShareDetails(
        state: "Active", active: true,
        rows: [DetailsRow(title: "Watching", value: "2 of 3"), DetailsRow(title: "Expires", value: "in 47 min")],
        controls: true, help: "Public link. Video only. Guests don’t hear your mic.")
}

/// The panel's Share link and Call sections with no link and no call.
@MainActor func showsNoLinkOrCall(_ model: CameraModel) -> Bool {
    model.shareDetails(at: model.clock()) == ShareDetails(state: "Off", help: CameraModel.shareHelp) &&
        model.callDetails == CallDetails(state: "No call", help: CameraModel.callHelp)
}

@MainActor func liveAndSharing(_ scene: SnapshotScene) async throws {
    try await scene.launch()
    try await scene.goLive(for: 12 * 60 + 41)
    try await scene.share(viewers: 2, of: 3, endingIn: 47 * 60)
}

@MainActor func showsLiveAndSharing(_ model: CameraModel) -> Bool {
    model.capture.phase == .streaming && elapsed(model, since: model.streamingSince) == 761 &&
        model.capture.audioState == "live" && model.sharing.phase == .active &&
        model.sharing.share?.viewers == 2 && model.sharing.share?.viewerLimit == 3 &&
        model.sharing.deadline.map { $0.timeIntervalSince(model.clock()) } == 47 * 60 &&
        status(model) == "Live for 12:41 · 2 watching" && showsLiveBar(model, sharing: true) && showsSampleLink(model) &&
        model.callDetails == CallDetails(state: "No call", help: CameraModel.callHelp)
}

let snapshotStates: [SnapshotState] = [
    SnapshotState(id: "02a-main-live-sharing", size: mainWindow, prepare: liveAndSharing, expect: showsLiveAndSharing),
    SnapshotState(id: "02b-main-live", size: mainWindow, prepare: { scene in
        try await scene.launch()
        try await scene.goLive(for: 12 * 60 + 41)
    }, expect: { model in
        model.capture.phase == .streaming && elapsed(model, since: model.streamingSince) == 761 &&
            model.capture.audioState == "live" && model.sharing.phase == .idle && status(model) == "Live for 12:41" &&
            showsLiveBar(model, sharing: false) && showsNoLinkOrCall(model)
    }),
    SnapshotState(id: "02d-main-details-closed", size: mainWindow, details: false,
                  prepare: liveAndSharing, expect: showsLiveAndSharing),
    SnapshotState(id: "03b-small-setup-needed", size: smallestWindow, details: false, prepare: { scene in
        // A first run: the default webcam, before camera access.
        scene.helper.configuration.device = "auto"
        scene.permissions.video = "not_determined"
        scene.permissions.audio = "not_determined"
        try await scene.launch()
    }, expect: { model in
        // The stage's one fix.
        if case .needsAccess(let feedback) = model.stage {
            return feedback.actions == [.allowCamera] && status(model) == "Setup needed" && showsDimmedBar(model) &&
                model.controlBar.webcam.title == "Built-in camera"
        }
        return false
    }),
    SnapshotState(id: "03c-small-needs-attention", size: smallestWindow, details: false, prepare: { scene in
        try await scene.launch()
        try await scene.loseService()
    }, expect: { model in
        if case .serviceDown(let feedback) = model.stage {
            return feedback.actions == [.retryHelper] && model.canRetryHelper && status(model) == "Needs attention" &&
                showsDimmedBar(model)
        }
        return false
    }),
    SnapshotState(id: "03d-small-live-notice", size: smallestWindow, details: false, prepare: { scene in
        try await scene.launch()
        try await scene.failCallStart()
        try await scene.goLive(for: 3600 + 2 * 60 + 9)
    }, expect: { model in
        model.capture.phase == .streaming && elapsed(model, since: model.streamingSince) == 3729 &&
            model.banner?.source == .call && model.banner?.problem == true &&
            model.banner?.title == "Guests can't reach this Mac" && model.banner?.dismissible == true &&
            status(model) == "Live for 1:02:09" && showsLiveBar(model, sharing: false)
    }),
    SnapshotState(id: "04-call", size: mainWindow,
                  note: "The call page is a web page that the harness doesn't load, so its area draws black.",
                  server: ServerDetails(state: "Paused",
                                        help: "The stream paused for the call. Start Camera after the call to stream again."),
                  prepare: { scene in
        try await liveAndSharing(scene)
        try await scene.connectCall(for: 8 * 60 + 12)
    }, expect: { model in
        // The call page alone, and the panel with Call first: you, the guest
        // and the invitation, the stream paused and the link ended.
        model.stage == .call(.page) && model.conversationActivity?.phase == .connected &&
            model.conversationActivity?.camera == true && model.conversationActivity?.microphone == true &&
            elapsed(model, since: model.callConnectedSince) == 492 && status(model) == "In call for 8:12 · Guest connected" &&
            model.banner == nil &&
            model.callDetails == CallDetails(state: "Connected", active: true, rows: [
                DetailsRow(title: "You", value: "Camera on · Mic on"), DetailsRow(title: "Guest", value: "Connected"),
                DetailsRow(title: "Invitation", value: "Expires in 52 min"),
            ], copiesInvitation: true) &&
            model.shareDetails(at: model.clock()) == ShareDetails(state: "Off", help: "Sharing ended when the stream paused.")
    }),
]

struct HarnessError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

/// Polls until the condition holds. Fixture replies arrive at once, but the
/// model's own timer and SwiftUI each take a turn of the run loop.
@MainActor func until(_ what: String, timeout: TimeInterval = 5, _ condition: () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while !condition() {
        guard Date() < deadline else { throw HarnessError("timed out waiting for \(what)") }
        try await Task.sleep(for: .milliseconds(20))
    }
}

/// A model over the fixtures, with the server and clock the window reads.
@MainActor final class SnapshotScene {
    let helper: SnapshotHelper
    let permissions: SnapshotPermissions
    let clock: SnapshotClock
    let model: CameraModel
    let server: ServerMonitor
    private var blocker: PageBlocker?
    private var callLease: UUID?

    init(defaults: UserDefaults, directory: URL) {
        let helper = SnapshotHelper(), permissions = SnapshotPermissions(), clock = SnapshotClock()
        self.helper = helper
        self.permissions = permissions
        self.clock = clock
        model = CameraModel(client: helper, permissions: permissions, directory: directory,
                            openBrowser: { _ in false }, defaults: defaults)
        // Checked once: the next check is an hour away.
        server = ServerMonitor(defaults: defaults, interval: .seconds(3600), probe: { _ in .reachable })
        server.address = Sample.server
        model.clock = { clock.now }
        model.sharing.clock = { clock.now }
        model.sharing.locale = Sample.locale
        model.sharing.timeZone = Sample.timeZone
        model.writeClipboard = { _ in }
        model.sharing.writeLink = { _ in }
    }

    func launch() async throws {
        model.launch()
        try await until("the camera service") { model.ready && model.saved != nil && !model.working }
    }

    /// Starts the camera, live for `elapsed` seconds at `Sample.now`.
    func goLive(for elapsed: TimeInterval) async throws {
        try await until("Start Camera") { model.canStartCamera && !model.dirty }
        clock.now = Sample.now.addingTimeInterval(-elapsed)
        model.startCamera()
        helper.status = Sample.streaming
        model.tick()
        try await until("the stream to go live") { model.capture.phase == .streaming }
        clock.now = Sample.now
    }

    func share(viewers: Int, of limit: Int, endingIn seconds: TimeInterval) async throws {
        helper.share = Sample.share(viewers: viewers, limit: limit, expires: Sample.now.addingTimeInterval(seconds))
        helper.publishShare()
        try await until("the share link") { model.sharing.phase == .active }
    }

    /// The camera service stops answering and its process ends.
    func loseService() async throws {
        helper.onFailure?(.timeout)
        helper.onExit?()
        try await until("the camera service to read as lost") { model.canRetryHelper }
    }

    /// Start Call fails because guests can't reach this Mac.
    func failCallStart() async throws {
        try await until("calls") { model.canStartConversation }
        helper.callReply = Sample.unreachableCall
        model.startConversation()
        try await until("the call problem") { model.banner?.source == .call }
    }

    /// Hosts a call with the camera and mic on, connected for `elapsed`
    /// seconds at `Sample.now`. A stream that runs stops for it, once Start
    /// Call's question is confirmed, and its link ends with it.
    func connectCall(for elapsed: TimeInterval) async throws {
        try await until("calls") { model.canStartConversation }
        helper.callReply = Sample.hostAdmission
        model.confirm = { _, confirmed in confirmed() }
        model.startCall()
        try await until("the stream to stop") { !model.capture.active }
        // The camera service ends the link with the stream.
        helper.share = nil
        helper.publishShare()
        guard let surface = model.conversationSurface else { throw HarnessError("the call page didn't open") }
        let blocker = PageBlocker()
        self.blocker = blocker
        surface.view.navigationDelegate = blocker
        surface.view.underPageBackgroundColor = .black
        let blank = BlankView(frame: surface.view.bounds)
        blank.autoresizingMask = [.width, .height]
        surface.view.addSubview(blank)
        model.requestConversationCapture(stop: {}) { [weak self] lease in self?.callLease = lease }
        try await until("the call to get the camera") { callLease != nil }
        clock.now = Sample.now.addingTimeInterval(-elapsed)
        model.reportConversationState(ConversationCallState(role: .host, phase: .connected, camera: true, microphone: true),
                                      from: surface)
        clock.now = Sample.now
    }

    func close() {
        server.setVisible(false)
        _ = model.quit()
    }
}

/// Stays where it is put, offscreen, at any size.
final class OffscreenWindow: NSWindow {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

/// Glass draws wrongly offscreen: the title bar's platters as plain discs,
/// and the details panel's column as its lensing map. Before drawing, the
/// harness hides the platters, whose items still draw, and the column's own
/// drawing, so the panel draws over the window's background.
func offscreenGlass(in window: NSWindow) -> [NSView] {
    guard let glass = NSClassFromString("NSGlassEffectView"), let frame = window.contentView?.superview else { return [] }
    func all(_ view: NSView) -> [NSView] { (view.isKind(of: glass) ? [view] : []) + view.subviews.flatMap(all) }
    let titleBar = window.contentLayoutRect.maxY
    return all(frame).flatMap { view -> [NSView] in
        if view.convert(view.bounds, to: nil).minY >= titleBar { return [view] }
        // Below the title bar, the subview that holds the glass's content stays.
        guard view.responds(to: Selector(("contentView"))), let content = view.value(forKey: "contentView") as? NSView else { return [] }
        return view.subviews.filter { !content.isDescendant(of: $0) }
    }
}

/// Lets the toolbar and SwiftUI settle with the window key, so it draws as
/// the person sees it. Another app can take focus meanwhile, for example
/// the one the last run handed it back to, so this asks again a few times.
@MainActor func settleAsKey(_ window: NSWindow, _ id: String) async throws {
    for _ in 1...3 {
        try await until("the window to be key", timeout: 10) {
            if !NSApp.isActive { NSApp.activate(ignoringOtherApps: true) }
            if NSApp.isActive, !window.isKeyWindow { window.makeKeyAndOrderFront(nil) }
            return NSApp.isActive && window.isKeyWindow
        }
        try await Task.sleep(for: .seconds(1))
        window.makeFirstResponder(nil)
        if NSApp.isActive, window.isKeyWindow { return }
    }
    throw HarnessError("\(id): another app kept taking focus, so the window wouldn't stay key")
}

/// The view at 1x: one pixel per point.
func png(of view: NSView) throws -> Data {
    let size = view.bounds.size
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height),
                                     bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                     colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else {
        throw HarnessError("couldn't allocate a \(Int(size.width)) × \(Int(size.height)) image")
    }
    rep.size = size
    view.cacheDisplay(in: view.bounds, to: rep)
    guard let data = rep.representation(using: .png, properties: [:]) else { throw HarnessError("couldn't encode the PNG") }
    return data
}

/// CameraView as the window hosts it. In a window smaller than the content's
/// minimum, the content keeps that minimum from the top and is cut at the
/// bottom, rather than centered under the title bar. Otherwise it changes
/// nothing.
struct SnapshotRoot: View {
    let model: CameraModel
    let server: ServerMonitor
    var body: some View {
        CameraView(model: model, server: server)
            .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity, alignment: .top)
            .clipped()
    }
}

/// Renders one state and returns what the render can't show as the
/// reference does.
@MainActor func render(_ state: SnapshotState, appearance: NSAppearance.Name, defaults: UserDefaults,
                       directory: URL, to file: URL) async throws -> [String] {
    let scene = SnapshotScene(defaults: defaults, directory: directory)
    defer { scene.close() }
    try await state.prepare(scene)
    scene.model.preview.showStill(Still.picture())
    scene.model.showsDetails = state.details

    // The window as main.swift builds it, except its size: the reference's.
    let content = NSHostingController(rootView: SnapshotRoot(model: scene.model, server: scene.server))
    content.sceneBridgingOptions = [.title, .toolbars]
    content.sizingOptions = []
    let window = OffscreenWindow(contentViewController: content)
    window.styleMask = [.titled, .closable, .miniaturizable, .resizable]
    window.toolbarStyle = .unified
    window.title = "Camstream Camera"
    window.isReleasedWhenClosed = false
    window.appearance = NSAppearance(named: appearance)
    window.setFrame(NSRect(origin: NSPoint(x: -20000, y: -20000), size: state.size), display: false)
    window.makeKeyAndOrderFront(nil)
    defer { window.orderOut(nil) }
    scene.model.setWindowVisible(true)
    scene.server.setVisible(true)

    try await until("the server check") { scene.server.status == .reachable && !scene.server.checking }
    try await settleAsKey(window, state.id)
    guard window.frame.size == state.size else {
        throw HarnessError("\(state.id): the window is \(window.frame.size), not \(state.size)")
    }
    guard state.expect(scene.model) else { throw HarnessError("\(state.id): the model isn't in this state") }
    guard !state.details || scene.model.serverDetails(scene.server) == state.server else {
        throw HarnessError("\(state.id): the panel's Your server section isn't \(state.server)")
    }
    guard window.subtitle == status(scene.model) else {
        throw HarnessError("\(state.id): the subtitle reads \"\(window.subtitle)\", not \"\(status(scene.model))\"")
    }
    guard scene.permissions.requested.isEmpty, scene.model.webcamPreview.surface == nil,
          !scene.model.webcamPreview.ownsCapture else {
        throw HarnessError("\(state.id): the state asked for a permission or opened the webcam")
    }
    let frame = window.contentView!.superview!
    for view in offscreenGlass(in: window) { view.isHidden = true }
    try png(of: frame).write(to: file, options: .atomic)

    var notes = state.note.map { [$0] } ?? []
    let room = content.view.bounds.size
    let needs = NSHostingController(rootView: CameraView(model: scene.model, server: scene.server)).sizeThatFits(in: .zero)
    if needs.width > room.width + 0.5 || needs.height > room.height + 0.5 {
        notes.append("The window's content needs at least \(Int(needs.width)) × \(Int(needs.height)) points and has " +
                     "\(Int(room.width)) × \(Int(room.height)) here, so the bottom is cut.")
    }
    return notes
}

struct Options {
    let output: URL
    let appearance: NSAppearance.Name
    let states: [SnapshotState]
    static let usage = "usage: snapshot-camera-app <out-dir> [--appearance dark|light] [<state-id>…]"

    init(_ arguments: [String]) throws {
        var rest = arguments[...]
        guard let output = rest.popFirst(), !output.hasPrefix("-") else { throw HarnessError(Self.usage) }
        var appearance = NSAppearance.Name.darkAqua
        var ids: [String] = []
        while let argument = rest.popFirst() {
            if argument == "--appearance" {
                switch rest.popFirst() {
                case "dark": appearance = .darkAqua
                case "light": appearance = .aqua
                default: throw HarnessError("--appearance takes dark or light\n" + Self.usage)
                }
            } else if argument.hasPrefix("-") {
                throw HarnessError("unknown option \(argument)\n" + Self.usage)
            } else {
                ids.append(argument)
            }
        }
        let unknown = ids.filter { id in !snapshotStates.contains { $0.id == id } }
        guard unknown.isEmpty else {
            throw HarnessError("unknown state \(unknown.joined(separator: ", ")); states: " +
                               snapshotStates.map(\.id).joined(separator: ", "))
        }
        self.output = URL(fileURLWithPath: output, isDirectory: true)
        self.appearance = appearance
        self.states = ids.isEmpty ? snapshotStates : snapshotStates.filter { ids.contains($0.id) }
    }
}

@MainActor final class Harness: NSObject, NSApplicationDelegate {
    static let suite = "com.goliatone.camstream.camera.snapshots"
    let options: Options

    init(options: Options) { self.options = options }

    func applicationDidFinishLaunching(_ notification: Notification) {
        Task { @MainActor in
            do {
                try await run()
                exit(0)
            } catch {
                FileHandle.standardError.write(Data("snapshot-camera-app: \(error)\n".utf8))
                exit(1)
            }
        }
    }

    private func run() async throws {
        // Settings live in a scratch domain, empty for each run and removed after.
        guard let defaults = UserDefaults(suiteName: Self.suite) else { throw HarnessError("no defaults suite") }
        defaults.removePersistentDomain(forName: Self.suite)
        defer { defaults.removePersistentDomain(forName: Self.suite) }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("camstream-snapshots-\(getpid())")
        try FileManager.default.createDirectory(at: options.output, withIntermediateDirectories: true)
        NSApp.activate(ignoringOtherApps: true)
        let appearance = options.appearance == .darkAqua ? "dark" : "light"
        var notes: [String] = []
        for state in options.states {
            let file = options.output.appendingPathComponent(state.id + ".png")
            let found = try await render(state, appearance: options.appearance, defaults: defaults,
                                         directory: directory, to: file)
            notes += found.map { "note: \(state.id): \($0)" }
            print("\(file.path)  \(Int(state.size.width)) × \(Int(state.size.height))  \(appearance)")
        }
        notes.forEach { print($0) }
    }
}

let options: Options
do {
    options = try Options(Array(CommandLine.arguments.dropFirst()))
} catch {
    FileHandle.standardError.write(Data("\(error)\n".utf8))
    exit(64)
}
let app = NSApplication.shared
let harness = MainActor.assumeIsolated { Harness(options: options) }
app.delegate = harness
app.setActivationPolicy(.regular)
app.run()
