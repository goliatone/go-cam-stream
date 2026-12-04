import SwiftUI

/// A label and its value in a section's rows, such as Watching "2 of 3".
struct DetailsRow: Equatable {
    let title: String
    let value: String
}

/// Your server: the stream address with Copy, the server's viewer page and
/// whether the server is reachable.
struct ServerDetails: Equatable {
    /// For example "Reachable", "Checking…" or "Not set up".
    var state: String
    /// The address players open, without the password. Nil until Start
    /// Camera has saved this camera's settings once.
    var address: String?
    /// The server's viewer page, while the server is reachable.
    var viewer: URL?
    var help: String?
    /// The Settings pane that fixes what the help says.
    var settings: SettingsPane?
}

/// Share link: who watches and the time left while a link is active, with
/// Copy Link and Stop Sharing, or one line on what a link does.
struct ShareDetails: Equatable {
    /// For example "Off", "Active" or "Expired".
    var state: String
    /// An active link's state reads in the primary color.
    var active = false
    /// Watching and Expires while a link is active.
    var rows: [DetailsRow] = []
    /// Copy Link and Stop Sharing, while a link exists.
    var controls = false
    var help: String?
    var settings: SettingsPane?
}

/// Call: no call yet, or the call's state, its people and its invitation.
struct CallDetails: Equatable {
    /// For example "No call", "Waiting" or "Connected".
    var state: String
    /// A connected call's state reads in the primary color, after a green dot.
    var active = false
    /// You, the guest or the host, and the invitation's time left.
    var rows: [DetailsRow] = []
    var help: String?
    var copiesInvitation = false
    var checkingRoute = false
    var diagnostics = false
}

extension CameraModel {
    /// What a link does, before one exists.
    static let shareHelp = "Anyone with the link can watch in a browser, for as long as you choose."
    /// What a call does to the stream, before the person starts one.
    static let callHelp = "A call uses your camera and mic, so starting one pauses the stream."

    @MainActor func serverDetails(_ server: ServerMonitor) -> ServerDetails {
        // While a call has the stage the stream doesn't run, unless it kept
        // the camera from the call.
        if callStage != nil, !capture.active {
            return streamPausedForCall
                ? ServerDetails(state: "Paused", help: "The stream paused for the call. Start Camera after the call to stream again.")
                : ServerDetails(state: "Off", help: "The stream is off during the call.")
        }
        var details = ServerDetails(state: "Not checked", address: saved?.endpoint, viewer: server.viewerURL)
        if server.address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            (details.state, details.help, details.settings) = ("Not set up", "Add your server’s address.", .server)
        } else if ServerEndpoint(server.address) == nil {
            (details.state, details.help, details.settings) = ("Not set up", "Your server’s address isn’t valid.", .server)
        } else {
            // A check that repeats keeps the last result in view.
            switch server.status {
            case .unchecked: details.state = server.checking ? "Checking…" : "Not checked"
            case .reachable: details.state = "Reachable"
            case .accessDenied: (details.state, details.help, details.settings) = ("Access denied", "The server denied access.", .server)
            case .unavailable: (details.state, details.help, details.settings) = ("Unreachable", "The server didn’t respond.", .server)
            }
        }
        // After the call the stream stays off until the person starts it.
        if streamPausedForCall, !capture.active, details.help == nil {
            details.help = "The stream stopped for the call. Start Camera to stream again."
        }
        if details.address == nil, details.help == nil { details.help = "Start Camera once to create this camera’s address." }
        return details
    }

    func shareDetails(at now: Date) -> ShareDetails {
        let sharing = self.sharing
        if callStage != nil, !capture.active {
            let ended = streamPausedForCall && sharing.phase == .ended(.cameraStopped)
            return ShareDetails(state: "Off", help: ended ? "Sharing ended when the stream paused." : "Sharing is off during the call.")
        }
        guard sharing.connected, sharing.supported else {
            if sharing.phase == .ended(.interrupted) {
                return ShareDetails(state: "Ended", help: "The camera service stopped, so the link no longer works.")
            }
            return ShareDetails(state: "Unavailable", help: sharing.shareBlockedReason)
        }
        let again = "The link no longer works. Share Link creates a new one."
        switch sharing.phase {
        case .idle, .failed:
            // A link that couldn't be created shows its problem over the stage.
            if !sharing.ingressReady { return ShareDetails(state: "Off", help: "Set up the guest page once.", settings: .sharing) }
            if !sharing.canEditOptions || !sharing.observesHostPower {
                return ShareDetails(state: "Off", help: sharing.shareBlockedReason)
            }
            return ShareDetails(state: "Off", help: Self.shareHelp)
        case .pending:
            return ShareDetails(state: "Creating…", help: sharing.detail)
        case .active, .degraded, .stopping:
            var details = ShareDetails(state: "Active", active: sharing.phase == .active, controls: sharing.showsLinkControls)
            if let share = sharing.share {
                details.rows.append(DetailsRow(title: "Watching", value: "\(share.viewers) of \(share.viewerLimit)"))
            }
            if let deadline = sharing.deadline {
                details.rows.append(DetailsRow(title: "Expires", value: Self.timeLeft(deadline.timeIntervalSince(now))))
            }
            switch sharing.phase {
            case .degraded: (details.state, details.help) = ("Needs attention", sharing.detail)
            case .stopping: (details.state, details.help) = ("Stopping…", sharing.detail)
            default:
                // The audience, when known, sets a link apart from the private stream.
                var audience = ""
                if sharing.share?.audience != nil, let badge = sharing.scopeBadge { audience = badge.title + ". " }
                details.help = audience + "Video only. Guests don’t hear your mic."
            }
            return details
        case .ended(.revoked): return ShareDetails(state: "Stopped", help: again)
        case .ended(.expired): return ShareDetails(state: "Expired", help: again)
        case .ended(.cameraStopped):
            return ShareDetails(state: "Ended", help: "The link ended with the camera. Start Camera, then Share Link for a new one.")
        case .ended(.interrupted): return ShareDetails(state: "Ended", help: again)
        }
    }

    /// "in 47 min", or "in 2 h 5 min" past an hour, rounded up to the minute.
    static func timeLeft(_ interval: TimeInterval) -> String {
        let minutes = Int((max(0, interval) / 60).rounded(.up))
        if minutes == 0 { return "now" }
        if minutes < 60 { return "in \(minutes) min" }
        let (hours, rest) = (minutes / 60, minutes % 60)
        return rest == 0 ? "in \(hours) h" : "in \(hours) h \(rest) min"
    }

    var callDetails: CallDetails {
        var details = CallDetails(state: "No call", help: Self.callHelp, copiesInvitation: canCopyConversation,
                                  checkingRoute: checkingConversationRoute, diagnostics: hasConversationDiagnostics)
        if closingConversation {
            (details.state, details.help) = ("Ending…", nil)
        } else if openingConversation {
            (details.state, details.help) = ("Opening…", conversationProgress?.message ?? "Opening the invitation…")
        } else if let call = conversationActivity {
            details.state = Self.callState(call)
            details.active = call.phase == .connected
            details.rows = callRows(call)
            details.help = localCallNote ?? (details.rows.isEmpty ? Self.callLine(call) : nil)
        } else if ready, !conversationsSupported {
            (details.state, details.help) = ("Unavailable", "This version of the camera service can’t host or join calls.")
        }
        return details
    }

    private static func callState(_ call: ConversationActivity) -> String {
        if call.hostedInBrowser { return "In browser" }
        switch call.phase {
        case .prejoin: return "Not joined"
        case .waiting: return "Waiting"
        case .connecting: return "Connecting…"
        case .connected: return "Connected"
        case .reconnecting: return "Reconnecting…"
        case .unknown: return "Open"
        }
    }

    /// You, then the other person, then the invitation's time left for the
    /// host. The page reports your camera and mic; the other person's show
    /// only on the page, so their row says whether they are in the call. A
    /// call hosted in the browser has both from the room's status.
    private func callRows(_ call: ConversationActivity) -> [DetailsRow] {
        var rows: [DetailsRow] = []
        let other = call.role == .host ? "Guest" : "Host"
        if call.hostedInBrowser {
            if let room = browserRoom {
                let you = room.participants.first { $0.role == call.role }
                let them = room.participants.first { $0.role != call.role }
                rows.append(DetailsRow(title: "You", value: you.flatMap(Self.presence) ?? "Not joined"))
                rows.append(DetailsRow(title: other, value: them.flatMap(Self.presence) ?? "Not joined yet"))
            }
        } else {
            if call.phase == .prejoin {
                rows.append(DetailsRow(title: "You", value: "Not joined"))
            } else if let camera = call.camera, let microphone = call.microphone {
                rows.append(DetailsRow(title: "You", value: Self.inputs(camera: camera, microphone: microphone)))
            }
            let presence: String?
            switch call.phase {
            case .waiting: presence = "Not joined yet"
            case .connecting: presence = "Joining…"
            case .connected: presence = "Connected"
            case .reconnecting: presence = "Reconnecting…"
            case .prejoin, .unknown: presence = nil
            }
            if let presence { rows.append(DetailsRow(title: other, value: presence)) }
        }
        if let invitation = invitationTimeLeft { rows.append(DetailsRow(title: "Invitation", value: invitation)) }
        return rows
    }

    /// A participant who joined, by what they send.
    private static func presence(_ participant: ConversationParticipant) -> String? {
        participant.joined ? inputs(camera: participant.publication.camera, microphone: participant.publication.microphone) : nil
    }

    private static func inputs(camera: Bool, microphone: Bool) -> String {
        (camera ? "Camera on" : "Camera off") + " · " + (microphone ? "Mic on" : "Mic off")
    }

    /// The host's invitation stops working when the room expires, which
    /// also ends the call. It counts down by the minute, as a link does.
    private var invitationTimeLeft: String? {
        guard let prejoin = conversationPrejoin, prejoin.admission.role == .host,
              let expires = SharingModel.date(prejoin.admission.room.expiresAt) else { return nil }
        let left = expires.timeIntervalSince(clock())
        return left > 0 ? "Expires " + Self.timeLeft(left) : "Expired"
    }

    /// A call started with Test on This Mac can be joined only here.
    private var localCallNote: String? {
        guard let prejoin = conversationPrejoin, prejoin.admission.role == .host,
              prejoin.pageURL.scheme == "http" else { return nil }
        return "This call works only on this Mac. Open the invitation in a browser on this Mac."
    }
}

/// The details panel beside the stage: Your server, Share link and Call,
/// each a heading with a short state, quiet rows and at most one line of
/// help. While a call has the stage, Call comes first. `CameraView` shows it
/// in the inspector column.
struct DetailsPanel: View {
    @ObservedObject var model: CameraModel
    @ObservedObject var server: ServerMonitor
    @ObservedObject var sharing: SharingModel

    /// The panel's text uses the label colors. In the glass column SwiftUI
    /// draws hierarchical styles with vibrancy, which a window drawn
    /// offscreen can't blend, so the snapshot harness would show them black.
    /// SwiftUI's own green draws white there for the same reason.
    static let label = Color(nsColor: .labelColor)
    static let secondaryLabel = Color(nsColor: .secondaryLabelColor)
    static let live = Color(nsColor: .systemGreen)

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if model.callStage != nil {
                    call
                    serverSection(model.serverDetails(server))
                    share
                } else {
                    serverSection(model.serverDetails(server))
                    share
                    call
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Details")
        .accessibilityIdentifier("details-panel")
    }

    // MARK: Sections

    // The link's and the invitation's time left count down by the minute.
    private var share: some View {
        TimelineView(.periodic(from: .now, by: 15)) { _ in shareSection(model.shareDetails(at: sharing.clock())) }
    }
    private var call: some View {
        TimelineView(.periodic(from: .now, by: 15)) { _ in callSection(model.callDetails) }
    }

    private func serverSection(_ details: ServerDetails) -> some View {
        section("Your server", symbol: "server.rack", state: details.state, id: "details-server") {
            if details.address != nil || details.viewer != nil {
                group {
                    if let address = details.address { addressRow(address) }
                    if details.address != nil, details.viewer != nil { separator }
                    if let viewer = details.viewer {
                        row("Viewer") {
                            Link(destination: viewer) {
                                HStack(spacing: 3) {
                                    Text("Open in Browser")
                                    Image(systemName: "arrow.up.right").imageScale(.small).accessibilityHidden(true)
                                }
                            }
                            .help(viewer.absoluteString)
                            .accessibilityLabel("Open in Browser")
                            .accessibilityHint("Opens \(viewer.absoluteString) in your browser.")
                            .accessibilityIdentifier("open-server-viewer")
                        }
                    }
                }
            }
            help(details.help, settings: details.settings, underGroup: details.address != nil || details.viewer != nil)
        }
    }

    private func addressRow(_ address: String) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Stream address").font(.subheadline).foregroundStyle(Self.secondaryLabel)
                Text(address).font(.system(.subheadline, design: .monospaced)).foregroundStyle(Self.label)
                    .lineLimit(1).truncationMode(.middle).textSelection(.enabled).help(address)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Stream address")
            .accessibilityValue(address)
            Spacer(minLength: 0)
            Button(action: model.copyEndpoint) {
                Image(systemName: "doc.on.doc").font(.subheadline).accessibilityHidden(true)
            }
            .buttonStyle(QuietButtonStyle(width: .icon))
            .help("Copies the address without the password. Players also need the stream password from the exported .env file.")
            .accessibilityLabel("Copy Address")
            .accessibilityHint("Copies the RTSP address, without the password.")
            .accessibilityIdentifier("copy-rtsp-address")
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
    }

    private func shareSection(_ details: ShareDetails) -> some View {
        section("Share link", symbol: "link", state: details.state, active: details.active, id: "details-share") {
            rows(details.rows)
            if details.controls {
                HStack(spacing: 8) {
                    Button(sharing.copying ? "Copying…" : "Copy Link", action: sharing.copyLink)
                        .disabled(!sharing.canCopyLink)
                        .accessibilityIdentifier("copy-share-link")
                    Button("Stop Sharing", action: sharing.stopSharing)
                        .disabled(!sharing.canStopSharing)
                        .help("Ends the link for every viewer. The camera and the server stream keep running.")
                        .accessibilityHint("Ends the link and every viewer's video. The camera keeps running.")
                        .accessibilityIdentifier("stop-sharing")
                }
                .buttonStyle(QuietButtonStyle(width: .fill))
            }
            help(details.help, settings: details.settings, underGroup: !details.rows.isEmpty || details.controls)
        }
    }

    private func callSection(_ details: CallDetails) -> some View {
        section("Call", symbol: "phone", state: details.state, active: details.active, live: details.active,
                id: "details-call") {
            rows(details.rows)
            if details.checkingRoute {
                ProgressView("Checking the guest link…").controlSize(.small).font(.callout)
                    .foregroundStyle(Self.secondaryLabel)
            }
            if details.copiesInvitation {
                Button("Copy Invitation", action: model.copyConversationInvitation)
                    .buttonStyle(QuietButtonStyle(width: .fill))
                    .help("Copies the link your guest opens to join.")
                    .accessibilityIdentifier("copy-invitation")
            }
            help(details.help, underGroup: details.copiesInvitation || !details.rows.isEmpty)
            if details.diagnostics {
                Button("Copy Diagnostics", action: model.copyConversationDiagnostics)
                    .buttonStyle(.link).font(.callout)
                    .accessibilityHint("Copies the app version and setup reason.")
            }
        }
    }

    // MARK: Parts

    /// A heading with the section's symbol, title and short state, then its
    /// content. A live state, a connected call, has a green dot.
    private func section<Content: View>(_ title: String, symbol: String, state: String, active: Bool = false,
                                        live: Bool = false, id: String,
                                        @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 7) {
                Image(systemName: symbol).foregroundStyle(Self.secondaryLabel).frame(width: 16)
                Text(title).font(.body.weight(.semibold)).foregroundStyle(Self.label)
                Spacer(minLength: 8)
                if live { Circle().fill(Self.live).frame(width: 7, height: 7) }
                Text(state).font(.callout).foregroundStyle(active ? Self.label : Self.secondaryLabel).lineLimit(1)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(title)
            .accessibilityValue(state)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(id + "-state")
            content()
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }

    /// Each label and its value, read together.
    @ViewBuilder private func rows(_ items: [DetailsRow]) -> some View {
        if !items.isEmpty {
            group {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    if index > 0 { separator }
                    row(item.title) { Text(item.value).monospacedDigit().foregroundStyle(Self.label).lineLimit(1) }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(item.title)
                        .accessibilityValue(item.value)
                }
            }
        }
    }

    /// Rows on a quiet fill, divided by hairlines.
    private func group<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 0, content: content)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.primary.opacity(0.05)))
    }

    private var separator: some View {
        Rectangle().fill(Color.primary.opacity(0.06)).frame(height: 1)
    }

    private func row<Value: View>(_ title: String, @ViewBuilder value: () -> Value) -> some View {
        HStack(spacing: 8) {
            Text(title).foregroundStyle(Self.secondaryLabel)
            Spacer(minLength: 8)
            value()
        }
        .font(.callout)
        .padding(.horizontal, 10).padding(.vertical, 8)
    }

    /// One line of help: smaller under a group, and with the Settings pane
    /// that fixes it, as the line under the control bar has.
    @ViewBuilder private func help(_ text: String?, settings: SettingsPane? = nil, underGroup: Bool) -> some View {
        if let text {
            Text(text).font(underGroup ? .subheadline : .callout).foregroundStyle(Self.secondaryLabel)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let settings {
            Button("Open \(settings.title) Settings…") { model.showSettings(settings) }
                .buttonStyle(.link).font(underGroup ? .subheadline : .callout)
        }
    }
}

/// The board's quiet button, a 10% fill of the label color with a 6-point
/// radius: the details panel's buttons and the notice's actions. In the
/// panel's glass column `.bordered` draws as glass, unlike the board, and a
/// window drawn offscreen can't blend it.
struct QuietButtonStyle: ButtonStyle {
    enum Width { case fit, fill, icon }
    /// Fits its title, fills its row, or is a 26 × 24 point icon.
    var width = Width.fit
    var foreground = DetailsPanel.label

    func makeBody(configuration: Configuration) -> some View {
        QuietButton(configuration: configuration, width: width, foreground: foreground)
    }

    private struct QuietButton: View {
        let configuration: ButtonStyleConfiguration
        let width: Width
        let foreground: Color
        @Environment(\.isEnabled) private var enabled

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: 6, style: .continuous)
            configuration.label
                .foregroundStyle(foreground)
                .lineLimit(1)
                .padding(.horizontal, width == .fit ? 10 : 0)
                .frame(maxWidth: width == .fill ? .infinity : nil)
                .frame(width: width == .icon ? 26 : nil, height: width == .icon ? 24 : 26)
                .background(shape.fill(Color.primary.opacity(configuration.isPressed ? 0.16 : 0.1)))
                .contentShape(shape)
                .opacity(enabled ? 1 : 0.45)
        }
    }
}
