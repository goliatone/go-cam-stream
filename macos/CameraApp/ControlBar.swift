import SwiftUI

/// What each control under the stage says, and whether it acts now. A
/// control that can't act keeps its place, dimmed, and its help says why.
struct ControlBarState: Equatable {
    struct Control: Equatable {
        var title: String
        var symbol: String
        var enabled: Bool
        /// What the control does, or why it can't act now.
        var help: String
    }

    var webcam: Control
    var mic: Control
    /// Start Camera, or Stop Camera while the camera is on.
    var primary: Control
    var stops: Bool
    /// Every control waits for the stage: a problem with its own fix, the
    /// camera service starting, or a call. Start Camera then dims like the
    /// controls around it, so the stage's fix or the call's action leads.
    var waiting: Bool
    /// Share Link, which reads Sharing while a link is active.
    var share: Control
    var linkActive: Bool
    var call: Control
}

/// A webcam to choose, as Settings → Camera and the control bar list them.
struct WebcamChoice: Identifiable, Equatable {
    let title: String
    let selection: String
    var id: String { selection }
}

extension CameraModel {
    static let automaticWebcam = "Built-in camera (automatic)"

    /// Built-in camera (automatic), then each webcam that can be chosen by its
    /// identity or by a name no other webcam has.
    var webcamChoices: [WebcamChoice] {
        var choices = [WebcamChoice(title: Self.automaticWebcam, selection: "auto")]
        for device in devices {
            if let selector = device.selector {
                choices.append(WebcamChoice(title: device.label(in: devices), selection: selector))
            } else if devices.filter({ $0.matches(device.name) }).count == 1 {
                choices.append(WebcamChoice(title: device.name, selection: device.name))
            }
        }
        return choices
    }

    /// The choice the draft names, or nil when no webcam or several match it.
    var chosenWebcam: String? {
        if draft.device == "auto" { return "auto" }
        let matches = devices.filter { $0.matches(draft.device) }
        return matches.count == 1 ? matches[0].selector ?? matches[0].name : nil
    }

    /// Device names compare byte for byte, as `CameraDevice.matches` does.
    func isChosen(_ choice: WebcamChoice) -> Bool {
        chosenWebcam?.utf8.elementsEqual(choice.selection.utf8) == true
    }

    var controlBar: ControlBarState {
        let blocked = stageBlockedReason ?? callBlockedReason
        func control(_ title: String, _ symbol: String, can: Bool, reason: String?, help: String,
                     waitsForCall: Bool = true) -> ControlBarState.Control {
            let reason = (waitsForCall ? blocked : stageBlockedReason) ?? reason
            return ControlBarState.Control(title: title, symbol: symbol, enabled: can && reason == nil, help: reason ?? help)
        }
        let micOn = draft.audioEnabled
        let unsupported: String? = audioSupported || micOn ? nil : "This version of the camera service doesn’t support microphone audio."
        let stops = capture.active
        // A stream that still runs during a call can always stop.
        let primary = stops
            ? control("Stop Camera", "stop.fill", can: canStop, reason: canStop ? nil : "Wait for the camera to stop.",
                      help: "Stop Camera (⇧⌘S)", waitsForCall: false)
            : control("Start Camera", "circle.fill", can: canStartCamera, reason: startCameraBlockedReason,
                      help: "Start Camera (⇧⌘S)")
        return ControlBarState(
            webcam: control(webcamName, "video", can: canChooseWebcam, reason: inputsBlockedReason ?? cameraAccessReason,
                            help: "Choose the webcam to stream."),
            mic: control(micOn ? "Mic" : "Mic Off", micOn ? "mic" : "mic.slash", can: settingsEditable,
                         reason: inputsBlockedReason ?? unsupported,
                         help: micOn ? "Turn the microphone off, or choose which one the stream uses."
                             : "Turn on the microphone to include sound in the stream."),
            primary: primary, stops: stops, waiting: blocked != nil,
            share: shareControl(blocked), linkActive: blocked == nil && sharing.showsLinkControls,
            call: control("Call", "phone", can: canStartConversation, reason: conversationBlockedReason,
                          help: "Start a call or join one."))
    }

    /// A problem that keeps the camera from working, as the reason every
    /// control waits for while the stage shows it.
    private var stageBlockedReason: String? {
        let feedback: Feedback
        switch stage {
        case .serviceStarting(let text): return text
        case .serviceDown(let problem), .needsAccess(let problem), .problem(let problem): feedback = problem
        default: return nil
        }
        guard let fix = feedback.actions.first else { return feedback.title + "." }
        return "\(feedback.title). Choose \(fix.title) first."
    }

    /// While a call opens, waits to be joined, runs in the browser or ends,
    /// the bar stays in place, dimmed, as it does under a problem. The call
    /// page hides it.
    private var callBlockedReason: String? {
        switch callStage {
        case nil: return nil
        case .opening?: return "Wait for the call to open."
        case .ending?: return "Wait for the call to end."
        default:
            return conversationPrejoin?.admission.role == .guest ? "Leave the call first." : "End the call first."
        }
    }

    private func shareControl(_ blocked: String?) -> ControlBarState.Control {
        func control(_ title: String, enabled: Bool, help: String) -> ControlBarState.Control {
            ControlBarState.Control(title: title, symbol: "link", enabled: enabled, help: help)
        }
        if let blocked { return control("Share Link", enabled: false, help: blocked) }
        if sharing.showsLinkControls { return control("Sharing", enabled: true, help: "Copy the link, or stop sharing it.") }
        if sharing.phase == .pending { return control("Creating Link…", enabled: false, help: "Wait for the link to be created.") }
        if sharing.connected, sharing.supported, !sharing.ingressReady {
            return control("Share Link", enabled: true, help: "Set up the guest page once in Sharing settings.")
        }
        let reason = sharing.canEditOptions ? nil : sharing.shareBlockedReason
        return control("Share Link", enabled: sharing.canEditOptions && reason == nil,
                       help: reason ?? "Create a link that someone can open in a browser to watch.")
    }
}

/// The window's controls under the stage, in three columns: the webcam and
/// the mic on the left, Start or Stop Camera in the middle, and Share Link
/// and Call on the right. While the camera is off, the webcam and the mic
/// change the saved settings, as Settings → Camera does.
struct ControlBar: View {
    @ObservedObject var model: CameraModel
    @ObservedObject var sharing: SharingModel
    @State private var showingShareOptions = false

    var body: some View {
        let bar = model.controlBar
        VStack(spacing: 10) {
            HStack(spacing: 10) {
                HStack(spacing: 8) {
                    webcamMenu(bar.webcam)
                    micMenu(bar.mic)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                primaryButton(bar)
                HStack(spacing: 8) {
                    shareButton(bar)
                    callMenu(bar.call)
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
            .controlSize(.large)
            startReason
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Camera controls")
        .accessibilityIdentifier("control-bar")
    }

    private func label(_ control: ControlBarState.Control) -> some View {
        Label(control.title, systemImage: control.symbol).lineLimit(1)
    }

    // MARK: Left: the webcam and the mic

    private func webcamMenu(_ control: ControlBarState.Control) -> some View {
        Menu {
            ForEach(model.webcamChoices) { choice in
                Button { model.chooseWebcam(choice.selection, in: nil) } label: {
                    if model.isChosen(choice) { Label(choice.title, systemImage: "checkmark") } else { Text(choice.title) }
                }
            }
            Divider()
            Button("Camera Settings…") { model.showSettings(.camera) }
        } label: {
            label(control)
        }
        .fixedSize()
        .disabled(!control.enabled)
        .help(control.help)
        .accessibilityLabel("Webcam")
        .accessibilityValue(control.title)
        .accessibilityIdentifier("control-webcam")
    }

    private func micMenu(_ control: ControlBarState.Control) -> some View {
        Menu {
            Toggle("Include Microphone Audio", isOn: Binding(get: { model.draft.audioEnabled }, set: { enabled in
                model.setMicrophoneEnabled(enabled)
                model.applySettings()
            }))
            .disabled(!model.audioSupported && !model.draft.audioEnabled)
            if model.draft.audioEnabled { microphones }
            Divider()
            Button("Camera Settings…") { model.showSettings(.camera) }
        } label: {
            label(control)
        }
        .menuIndicator(.hidden)
        .fixedSize()
        .disabled(!control.enabled)
        .help(control.help)
        .accessibilityLabel("Microphone")
        .accessibilityValue(micValue)
        .accessibilityIdentifier("control-mic")
    }

    /// Access first, then the microphones to choose from, as Settings → Camera.
    @ViewBuilder private var microphones: some View {
        switch model.microphonePermission {
        case "not_determined":
            Button("Allow Microphone", action: model.requestMicrophonePermission)
        case "denied":
            Button("Open Microphone Settings…", action: model.openMicrophonePrivacy)
        case "authorized":
            Section("Microphone") {
                if model.microphonesLoaded && model.microphones.isEmpty {
                    Text("No microphones are available")
                }
                ForEach(model.microphones, id: \.selectionID) { device in
                    Button {
                        model.selectMicrophone(device.selectionID)
                        model.applySettings()
                    } label: {
                        let title = device.label(in: model.microphones)
                        if device.matches(model.draft.audioDeviceID) { Label(title, systemImage: "checkmark") } else { Text(title) }
                    }
                }
            }
        default:
            Text("Microphone access is restricted on this Mac")
        }
    }

    private var micValue: String {
        guard model.draft.audioEnabled else { return "Off" }
        let chosen = model.microphones.first { $0.matches(model.draft.audioDeviceID) }
        return chosen.map { "On, " + $0.label(in: model.microphones) } ?? "On"
    }

    // MARK: Middle: Start or Stop Camera

    @ViewBuilder private func primaryButton(_ bar: ControlBarState) -> some View {
        let control = bar.primary
        Group {
            if bar.stops {
                // Quiet, with a red square: stopping isn't the action the window leads with.
                Button(action: model.stop) {
                    Label { Text(control.title) } icon: { Image(systemName: control.symbol).foregroundStyle(.red) }
                }
                .buttonStyle(.bordered)
                .accessibilityHint("Stops the server stream and any share link.")
            } else if bar.waiting {
                // Dimmed like the controls around it rather than in a faded
                // accent, so the stage's fix or the call's action leads.
                startButton(control).buttonStyle(.bordered)
            } else {
                startButton(control).buttonStyle(.borderedProminent)
            }
        }
        .controlSize(.extraLarge)
        .buttonBorderShape(.capsule)
        .fixedSize()
        .disabled(!control.enabled)
        .help(control.help)
        .accessibilityIdentifier("control-primary")
    }

    private func startButton(_ control: ControlBarState.Control) -> some View {
        Button(action: model.startCamera) {
            Label { Text(control.title) } icon: { Image(systemName: control.symbol).imageScale(.small) }
        }
        .accessibilityHint(control.enabled ? "Starts the server stream. Changed settings apply first." : control.help)
    }

    /// While Start Camera can't start, the step that blocks it and the
    /// Settings pane that fixes it, as before the control bar.
    @ViewBuilder private var startReason: some View {
        if case .off = model.stage {
            if model.working {
                ProgressView().controlSize(.small).accessibilityLabel("Applying settings")
            } else if let reason = model.startCameraBlockedReason {
                HStack(spacing: 8) {
                    Label(reason, systemImage: "info.circle").font(.callout).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("start-reason")
                    if let pane = model.startSettingsPane {
                        Button("Open \(pane.title) Settings…") { model.showSettings(pane) }.buttonStyle(.link)
                    }
                }
            }
        }
    }

    // MARK: Right: Share Link and Call

    @ViewBuilder private func shareButton(_ bar: ControlBarState) -> some View {
        let control = bar.share
        Group {
            if bar.linkActive {
                // The active link's own popover comes with macos-redesign-share-menubar.
                Menu {
                    Button(sharing.copying ? "Copying…" : "Copy Link", action: sharing.copyLink).disabled(!sharing.canCopyLink)
                    Button("Stop Sharing", action: sharing.stopSharing).disabled(!sharing.canStopSharing)
                } label: {
                    label(control)
                }
                .menuIndicator(.hidden)
            } else {
                Button {
                    if sharing.connected, sharing.supported, !sharing.ingressReady { model.showSettings(.sharing) }
                    else { showingShareOptions = true }
                } label: {
                    label(control)
                }
                .buttonStyle(.bordered)
                .popover(isPresented: $showingShareOptions, arrowEdge: .top) {
                    ShareOptionsView(model: model, sharing: sharing) { showingShareOptions = false }
                }
            }
        }
        .fixedSize()
        .disabled(!control.enabled)
        .help(control.help)
        .accessibilityLabel("Share Link")
        .accessibilityValue(bar.linkActive ? "Sharing" : "Off")
        .accessibilityIdentifier("control-share")
    }

    private func callMenu(_ control: ControlBarState.Control) -> some View {
        Menu {
            Text(CameraModel.callHelp)
            Divider()
            Button("Start Call", action: model.startCall).help(startCallHelp)
            Button("Join…") { model.showingJoin = true }
        } label: {
            label(control)
        }
        .fixedSize()
        .disabled(!control.enabled)
        .help(control.help)
        .accessibilityLabel("Call")
        .accessibilityIdentifier("control-call")
    }

    /// What Start Call does, from Settings → Calls.
    private var startCallHelp: String {
        let start: String
        switch model.callStart {
        case .cameraOff: start = "Starts a call with your camera and mic off."
        case .setup: start = "Starts a call that opens on your camera and mic setup."
        case .browser: start = "Starts a call with the host controls in your browser."
        }
        return model.canStop ? start + " It asks before stopping the stream." : start
    }
}
