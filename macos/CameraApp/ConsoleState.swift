import Foundation

/// The Settings window's panes, in toolbar order. One-time setup lives
/// here; the main window keeps only what changes while you use the camera.
/// The raw value is the pane's tab index.
enum SettingsPane: Int, CaseIterable {
    case general, camera, network, server, sharing, calls

    var title: String {
        switch self {
        case .general: return "General"
        case .camera: return "Camera"
        case .network: return "Network"
        case .server: return "Server"
        case .sharing: return "Sharing"
        case .calls: return "Calls"
        }
    }
    var symbol: String {
        switch self {
        case .general: return "gearshape"
        case .camera: return "video"
        case .network: return "network"
        case .server: return "server.rack"
        case .sharing: return "link"
        case .calls: return "phone"
        }
    }
}

/// What the stage draws: one state at a time. States with a fix carry the
/// message and actions, which show on the stage. A call takes the stage from
/// the camera while it opens, runs or ends.
enum StageState: Equatable {
    case serviceStarting(String)
    case serviceDown(Feedback)
    case needsAccess(Feedback)
    case off(webcam: String, name: String)
    case starting, stopping, live
    case problem(Feedback)
    case call(CallStage)

    var feedback: Feedback? {
        switch self {
        case .serviceDown(let feedback), .needsAccess(let feedback), .problem(let feedback): return feedback
        default: return nil
        }
    }
}

/// The call on the stage.
enum CallStage: Equatable {
    /// Starting a call or opening an invitation, with what it waits for.
    case opening(String)
    /// The call page, with its own video and controls.
    case page
    /// Admitted, but the call isn't open here or in the browser yet.
    case ready(host: Bool)
    /// The host controls are open in the browser, with the room's state.
    case browser(String)
    /// Closing, or the camera is still leaving the call.
    case ending
}

/// The status line: the window's subtitle, and the menu bar popover's status.
/// A state, how long it has lasted, and what goes with it, for example
/// "Live for 12:41 · 2 watching".
struct StatusLine: Equatable {
    enum Tone: Equatable { case neutral, live, attention }
    /// For example "Live", "Off" or "Setup needed".
    let state: String
    let tone: Tone
    /// A live stream or a connected call counts from here.
    var since: Date?
    /// What goes with the state, for example "FaceTime HD Camera",
    /// "Guest connected" or "2 watching".
    var extras: [String] = []

    func text(at now: Date) -> String {
        var first = state
        if let since { first += " for " + Self.elapsed(now.timeIntervalSince(since)) }
        return ([first] + extras).joined(separator: " · ")
    }

    /// "4:05", or "1:02:09" past an hour.
    static func elapsed(_ interval: TimeInterval) -> String {
        let seconds = max(0, Int(interval))
        let (hours, minutes, rest) = (seconds / 3600, seconds / 60 % 60, seconds % 60)
        return hours > 0 ? String(format: "%d:%02d:%02d", hours, minutes, rest) : String(format: "%d:%02d", minutes, rest)
    }
}

/// The notice over the top of the picture, or above the call page: one at a
/// time, problems first. Camera and service problems draw on the stage
/// instead, with their fix; call problems bring their fixes here.
struct ConsoleBanner: Equatable {
    enum Source: Equatable { case camera, sharing, call }
    let source: Source
    let text: String
    let problem: Bool
    /// A problem's name, shown before its cause.
    var title: String?
    /// At most two fixes; the first is the banner's prominent button.
    var actions: [Feedback.Action] = []
    /// A condition that clears by itself, such as an unreachable guest link,
    /// stays until it does.
    var dismissible = true
    /// The notice's accessibility identifier, where its source's doesn't fit.
    var id: String?

    /// What VoiceOver says when the notice appears.
    var announcement: String { title.map { $0 + ". " + text } ?? text }
}

extension CameraModel {
    var stage: StageState {
        guard ready else {
            if let feedback = helperFeedback { return .serviceDown(feedback) }
            return .serviceStarting(helperBlockedReason ?? "Starting the camera service…")
        }
        if let call = callStage { return .call(call) }
        switch capture.phase {
        case .streaming: return .live
        case .starting: return .starting
        case .stopping: return .stopping
        case .error:
            return .problem(cameraFeedback ?? Feedback(tone: .problem, title: "Camera needs attention",
                                                       message: capture.problem ?? cameraMessage("capture_failed"), actions: []))
        case .stopped:
            if let feedback = cameraAccessFeedback { return .needsAccess(feedback) }
            return .off(webcam: webcamName, name: shownConfig.path)
        }
    }

    /// A problem that stops the camera, which the stage shows with its fix
    /// and VoiceOver announces. Camera access is set up, not a failure, so
    /// the stage shows it without an announcement.
    var stageProblem: Feedback? {
        switch stage {
        case .serviceDown(let feedback), .problem(let feedback): return feedback
        default: return nil
        }
    }

    /// The settings the window shows: the draft, or the saved settings while
    /// the draft couldn't apply.
    private var shownConfig: CameraConfig { configurationProblem == nil ? config : saved ?? config }

    /// The webcam's name, as the stage, the status line and the control bar say it.
    var webcamName: String {
        let device = shownConfig.device
        if device == "auto" || device.isEmpty { return "Built-in camera" }
        if let known = devices.first(where: { $0.selector == device }) { return known.label(in: devices) }
        return device.hasPrefix("uid:") ? "Selected webcam" : device
    }

    /// The welcome guide's step while it shows. It needs the camera service,
    /// and gives way to a call, such as an invitation opened on first run.
    var welcomeShown: WelcomeStep? { ready && callStage == nil ? welcome : nil }

    /// The call on the stage, or nil while the stage shows the camera.
    var callStage: CallStage? {
        if closingConversation { return .ending }
        if openingConversation { return .opening(conversationProgress?.message ?? "Opening the invitation…") }
        guard let prejoin = conversationPrejoin else { return conversationCapture ? .ending : nil }
        if conversationSurface != nil { return .page }
        if hostInBrowser { return .browser(Self.browserStatus(conversationActivity?.phase)) }
        return .ready(host: prejoin.admission.role == .host)
    }

    /// A browser-hosted room's state, from the owner's status.
    static func browserStatus(_ phase: ConversationActivity.Phase?) -> String {
        switch phase {
        case .waiting?: return "Waiting for your guest"
        case .connecting?: return "Your guest is joining"
        case .connected?: return "Your guest is connected"
        case .reconnecting?: return "Reconnecting to your guest"
        default: return "Hosting in your browser"
        }
    }

    var statusLine: StatusLine {
        guard ready else {
            return helperFailure != nil ? StatusLine(state: "Needs attention", tone: .attention) : StatusLine(state: "Starting…", tone: .neutral)
        }
        let call = conversationActivity
        var line: StatusLine
        switch capture.phase {
        case .streaming:
            line = StatusLine(state: "Live", tone: .live, since: streamingSince)
            if call != nil { line.extras.append("In call") }
        case .starting: line = StatusLine(state: "Starting…", tone: .neutral)
        case .stopping: line = StatusLine(state: "Stopping…", tone: .neutral)
        case .error: line = StatusLine(state: "Needs attention", tone: .attention)
        case .stopped:
            if let call { line = Self.callStatus(call, since: callConnectedSince) }
            else if case .opening? = callStage { line = StatusLine(state: "Opening call…", tone: .neutral) }
            else if callStage == .ending { line = StatusLine(state: "Ending call…", tone: .neutral) }
            else if permission != "authorized" { line = StatusLine(state: "Setup needed", tone: .attention) }
            else if case .off(let webcam, _) = stage { line = StatusLine(state: "Off", tone: .neutral, extras: [webcam]) }
            else { line = StatusLine(state: "Off", tone: .neutral) }
        }
        if let watching = sharing.watchingLine { line.extras.append(watching) }
        else if sharing.showsHeaderStatus { line.extras.append("Sharing") }
        return line
    }

    private static func callStatus(_ call: ConversationActivity, since: Date?) -> StatusLine {
        switch call.phase {
        case .connected:
            return StatusLine(state: "In call", tone: .live, since: since,
                              extras: [call.role == .host ? "Guest connected" : "Host connected"])
        case .waiting: return StatusLine(state: call.role == .host ? "Waiting for guest" : "Waiting for host", tone: .neutral)
        case .connecting: return StatusLine(state: "Joining call…", tone: .neutral)
        case .reconnecting: return StatusLine(state: "Reconnecting call…", tone: .attention)
        case .prejoin: return StatusLine(state: "Call open", tone: .neutral)
        case .unknown: return StatusLine(state: "In call", tone: .neutral)
        }
    }

    /// Problems first, then the last result. A call problem brings its fixes,
    /// since there is no separate call view to hold them.
    var banner: ConsoleBanner? {
        if let problem = sharing.problem { return ConsoleBanner(source: .sharing, text: problem, problem: true) }
        if let route = conversationRouteFeedback {
            return ConsoleBanner(source: .call, text: route.message, problem: true, title: route.title,
                                 actions: route.actions, dismissible: false)
        }
        if let callNotice = conversationNotice, callNotice.problem {
            // While a call is open its problems show as they are; they don't end it.
            if callStage == nil, let feedback = conversationFeedback, feedback.tone == .problem {
                return ConsoleBanner(source: .call, text: feedback.message, problem: true, title: feedback.title,
                                     actions: Array(feedback.actions.prefix(2)))
            }
            return ConsoleBanner(source: .call, text: callNotice.text, problem: true)
        }
        // The previous call couldn't close: its fix stays until it works.
        if let feedback = conversationFeedback, feedback.tone == .problem {
            return ConsoleBanner(source: .call, text: feedback.message, problem: true, title: feedback.title,
                                 actions: Array(feedback.actions.prefix(2)), dismissible: false)
        }
        if let notice { return ConsoleBanner(source: .camera, text: notice, problem: false) }
        if let notice = sharing.notice { return ConsoleBanner(source: .sharing, text: notice, problem: false) }
        if let callNotice = conversationNotice { return ConsoleBanner(source: .call, text: callNotice.text, problem: false) }
        // A stream that was already running keeps the camera from the call
        // until it stops. A result shows first and closes back to this.
        if let call = callStage, call != .ending, capture.active {
            return ConsoleBanner(source: .call, text: Self.callCameraBusy, problem: false,
                                 actions: canStop ? [.stopCamera] : [], dismissible: false, id: "call-camera-busy")
        }
        return nil
    }

    static let callCameraBusy = "Your camera is streaming to your server. Stop Camera to use it in this call."

    func dismissBanner() {
        guard let banner, banner.dismissible else { return }
        switch banner.source {
        case .camera: notice = nil
        case .sharing: sharing.dismissMessage()
        case .call: dismissConversationNotice()
        }
    }
}

extension SharingModel {
    /// Who watches the active link, for the status line and the stage's
    /// badge: "2 watching". Nil while no link is active.
    var watchingLine: String? {
        guard showsHeaderStatus, let share, phase == .active || phase == .degraded else { return nil }
        return "\(share.viewers) watching"
    }
}
