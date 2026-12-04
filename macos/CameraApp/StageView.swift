import SwiftUI

/// The camera on a dark stage across the window, with one overlay per state,
/// and the control bar, whose Start or Stop Camera is the window's one
/// prominent button. The picture keeps its own shape inside the stage, so
/// none of what the stream sends is cropped. A problem that
/// stops the camera draws on the stage with its fix, and a notice floats over
/// the top of the picture. A call takes the stage while it opens, runs or
/// ends: the call page alone, with its own controls and no control bar, or
/// where the call is with its actions while the bar waits, dimmed.
/// `CameraView` announces problems and notices as they appear.
struct StageView: View {
    @ObservedObject var model: CameraModel
    @ObservedObject var preview: PreviewController

    var body: some View {
        let state = model.stage
        let notice = model.banner
        let page = state == .call(.page) ? model.conversationSurface : nil
        VStack(spacing: 12) {
            // Above the call page rather than over it, so the page's own
            // controls stay in reach.
            if page != nil, let notice { NoticeView(notice: notice, model: model, onPicture: false) }
            screen(state, page: page, notice: notice != nil)
                .overlay(alignment: .top) {
                    if page == nil, let notice { NoticeView(notice: notice, model: model).padding(10) }
                }
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .accessibilityElement(children: .contain)
                .accessibilityLabel(Self.isCall(state) ? "Call" : "Camera")
                .accessibilityIdentifier(Self.isCall(state) ? "call-stage" : "camera-stage")
                .frame(maxWidth: .infinity)
                // The stage takes the column's height first; the controls keep theirs.
                .layoutPriority(1)
            // The call page has its own controls.
            if page == nil { ControlBar(model: model, sharing: model.sharing) }
        }
    }

    private static func isCall(_ state: StageState) -> Bool {
        if case .call = state { return true }
        return false
    }

    /// The call page, or the camera and a call that isn't on its page. Both
    /// fill the stage, so it keeps its size as the state changes.
    @ViewBuilder private func screen(_ state: StageState, page: ConversationMediaSurface?, notice: Bool) -> some View {
        if let page {
            callPage(page)
        } else {
            ZStack {
                Color.black
                overlay(state, notice: notice)
            }
            .environment(\.colorScheme, .dark)
        }
    }

    /// The call page lays out its own video and controls in the stage's height.
    private func callPage(_ surface: ConversationMediaSurface) -> some View {
        CallPageView(surface: surface).id(ObjectIdentifier(surface))
            .accessibilityIdentifier("conversation-media")
            .frame(minHeight: 300, maxHeight: .infinity)
    }

    @ViewBuilder private func overlay(_ state: StageState, notice: Bool) -> some View {
        switch state {
        case .serviceStarting(let text):
            message(progress: true, title: text, id: "camera-service-progress")
        case .serviceDown(let feedback):
            problem(feedback, symbol: "exclamationmark.triangle", tint: .orange, id: "camera-service-error")
        case .needsAccess(let feedback):
            problem(feedback, symbol: "video.slash", id: "camera-access")
        case .problem(let feedback):
            problem(feedback, symbol: "exclamationmark.triangle", tint: .orange, id: "camera-error")
        case .off(let webcam, let name):
            message(symbol: "video.slash", title: "Camera off", detail: "\(webcam) · \(name)")
        case .starting:
            message(progress: true, title: "Starting camera…")
        case .stopping:
            message(progress: true, title: "Stopping camera…")
        case .live:
            live(badgesAtBottom: notice)
        case .call(let call):
            callOverlay(call)
        }
    }

    /// A problem that stops the camera: its symbol, title and cause, then its
    /// one fix. A second action, when the problem has one, follows as a link.
    private func problem(_ feedback: Feedback, symbol: String, tint: Color = .white, id: String) -> some View {
        message(symbol: symbol, tint: tint, title: feedback.title, detail: feedback.message, id: id) {
            if let fix = feedback.actions.first {
                Button(fix.title) { model.perform(fix) }
                    .buttonStyle(.borderedProminent).controlSize(.large)
            }
            if feedback.actions.count > 1 {
                let other = feedback.actions[1]
                Button(other.title) { model.perform(other) }.buttonStyle(.link)
            }
        }
    }

    /// Where the call is, with its actions, as a problem shows its fix. Join
    /// Here leads while the call waits to be joined, and End Call while it
    /// runs in the browser.
    @ViewBuilder private func callOverlay(_ call: CallStage) -> some View {
        switch call {
        case .opening(let text):
            message(progress: true, title: text, id: "call-progress") {
                Button("Cancel", action: model.endCall).controlSize(.large).accessibilityIdentifier("call-cancel")
            }
        case .page:
            // The page replaces this as soon as its view exists.
            message(progress: true, title: "Opening the call…")
        case .ready(let host):
            message(symbol: "phone", title: host ? "Your call is ready" : "The call didn’t open here",
                    detail: host ? "Join it here, or host it from your browser." : "Join again to open it here.") {
                HStack(spacing: 10) {
                    Button("Join Here", action: model.joinConversationHere).buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("call-join-here")
                    if host {
                        Button("Open in Browser", action: model.hostConversationInBrowser)
                            .help("Opens the host controls in your default browser, which then uses your camera and mic.")
                            .accessibilityIdentifier("call-open-browser")
                    }
                    endButton
                }
                .controlSize(.large)
            }
        case .browser(let status):
            message(symbol: "safari", title: status,
                    detail: "The host controls are open in your browser. Turn on your camera and mic there.", id: "browser-room") {
                endButton.buttonStyle(.borderedProminent).tint(.red).controlSize(.large)
            }
        case .ending:
            message(progress: true, title: "Ending the call…")
        }
    }

    /// The picture with LIVE and who's watching in the stage's top corners,
    /// or in its bottom ones while a notice takes the top.
    private func live(badgesAtBottom: Bool) -> some View {
        ZStack(alignment: badgesAtBottom ? .bottom : .top) {
            Group {
                if let image = preview.image {
                    Image(decorative: image, scale: 1).resizable().scaledToFit()
                        .accessibilityLabel("Live camera preview")
                } else {
                    message(progress: preview.phase == .connecting, symbol: preview.phase == .connecting ? nil : "video",
                            title: previewTitle, detail: previewDetail) {
                        if preview.phase == .unavailable {
                            Button("Retry Preview", action: preview.retry).controlSize(.large)
                        }
                    }
                }
            }
            // Fills the stage, so the badges sit in its corners rather than the message's.
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            HStack(alignment: .top) {
                liveBadge
                Spacer(minLength: 8)
                if let watching = model.sharing.watchingLine {
                    badge(watching, symbol: "eye")
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(watching)
                        .accessibilityIdentifier("watching-badge")
                }
            }
            .padding(12)
        }
    }

    /// LIVE and the time live, counted on the model's clock like the status line.
    private var liveBadge: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let time = model.streamingSince.map { StatusLine.elapsed(model.clock().timeIntervalSince($0)) }
            HStack(spacing: 5) {
                Circle().fill(Color.green).frame(width: 7, height: 7)
                Text("LIVE").fontWeight(.bold)
                if let time { Text(time).monospacedDigit() }
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(.white)
            .padding(.horizontal, 8).padding(.vertical, 4)
            .background(Capsule().fill(Color.black.opacity(0.55)))
            .help("Closing this window keeps the server stream and share link running. Stop Camera or Quit ends them.")
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(time.map { "Live for " + $0 } ?? "Live")
            .accessibilityIdentifier("preview-status")
        }
    }

    private var previewTitle: String {
        switch preview.phase {
        case .unavailable: return "Preview unavailable"
        case .idle: return "Preview paused"
        default: return "Waiting for video…"
        }
    }
    private var previewDetail: String? {
        switch preview.phase {
        case .unavailable: return "The server stream keeps running."
        case .idle: return "The preview pauses while this window is hidden. Streaming continues."
        default: return nil
        }
    }
    private func badge(_ text: String, symbol: String) -> some View {
        Label {
            Text(text)
        } icon: {
            Image(systemName: symbol).imageScale(.small)
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(.white)
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(Capsule().fill(Color.black.opacity(0.55)))
    }

    private func message(progress: Bool = false, symbol: String? = nil, tint: Color = .white,
                         title: String, detail: String? = nil, id: String? = nil) -> some View {
        message(progress: progress, symbol: symbol, tint: tint, title: title, detail: detail, id: id) { EmptyView() }
    }

    /// A symbol or progress, a title and a line, read as one, then the
    /// message's actions.
    private func message<Actions: View>(progress: Bool = false, symbol: String? = nil, tint: Color = .white,
                                        title: String, detail: String? = nil, id: String? = nil,
                                        @ViewBuilder actions: () -> Actions) -> some View {
        VStack(spacing: 16) {
            VStack(spacing: 10) {
                if progress {
                    ProgressView().controlSize(.large)
                } else if let symbol {
                    Image(systemName: symbol).font(.system(size: 34)).foregroundStyle(tint).accessibilityHidden(true)
                }
                Text(title).font(.title3.weight(.semibold)).foregroundStyle(.white)
                if let detail {
                    Text(detail).foregroundStyle(.white.opacity(0.75)).fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(id ?? "")
            actions()
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 440)
        .padding(24)
    }

    /// End Call for the host, Leave Call for a guest.
    private var endButton: some View {
        let guest = model.conversationActivity?.role == .guest
        return Button(guest ? "Leave Call" : "End Call", action: model.endCall)
            .help(guest ? "Leave the call. The host stays in it." : "End the call for everyone in it.")
            .accessibilityIdentifier("call-end")
    }
}

/// A result, or a problem that leaves the stream running: its symbol, its
/// name in bold and its cause, at most two actions and a close button. Over
/// the picture it sits on a dark translucent fill; above the call page, on
/// the window's quiet fill in the window's appearance.
private struct NoticeView: View {
    let notice: ConsoleBanner
    @ObservedObject var model: CameraModel
    var onPicture = true
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let text = onPicture ? Color.white : DetailsPanel.label
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: notice.problem ? "exclamationmark.triangle" : "info.circle")
                .foregroundStyle(notice.problem ? Color.orange : onPicture ? Color.white.opacity(0.75) : DetailsPanel.secondaryLabel)
                .accessibilityHidden(true)
            message
                .foregroundStyle(text)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier(identifier)
            ForEach(Array(notice.actions.prefix(2).enumerated()), id: \.offset) { _, action in
                Button(action.title) { model.perform(action) }
                    .buttonStyle(QuietButtonStyle(foreground: text))
            }
            if notice.dismissible {
                Button { model.dismissBanner() } label: {
                    Image(systemName: "xmark").foregroundStyle(onPicture ? Color.white.opacity(0.7) : DetailsPanel.secondaryLabel)
                }
                .buttonStyle(.borderless)
                .help("Dismiss")
                .accessibilityLabel("Dismiss")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .fill(onPicture ? Color.black.opacity(0.72) : Color.primary.opacity(0.06)))
        .environment(\.colorScheme, onPicture ? .dark : colorScheme)
        .accessibilityElement(children: .contain)
    }

    private var identifier: String {
        if let id = notice.id { return id }
        switch notice.source {
        case .camera: return "camera-notice"
        case .sharing: return notice.problem ? "sharing-error" : "sharing-notice"
        case .call: return "conversation-status"
        }
    }

    /// A problem's name in bold, then its cause.
    private var message: Text {
        guard let title = notice.title else { return Text(notice.text) }
        return Text("\(Text(title + ".").bold()) \(notice.text)")
    }
}
