import AppKit

// The camera console: stage, status line, control bar, details panel and banner projections,
// Start Camera applying valid edits, hot-plugged devices, calls on the stage
// with Start Call and Join, the first-run welcome guide, and Start Camera and
// Create Link. Fixture helpers only; nothing here can open a sensor.
func runConsoleTests(conversations: [String: Any], sharing examples: [String: Any], check: (Bool, String) -> Void) {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    func live(_ model: CameraModel, _ status: (([String: Any]) -> Void)) {
        model.startCamera()
        status(["state": "streaming", "frames": 30])
        model.tick()
    }

    do { // One state for the stage and the status line.
        let helper = FixtureCameraHelper()
        let permissions = FixturePermissions()
        permissions.video = "not_determined"
        let model = CameraModel(client: helper, permissions: permissions, directory: directory)
        defer { _ = model.quit() }
        check(model.stage == .serviceStarting("Starting the camera service…") && model.statusLine.text(at: Date()) == "Starting…",
              "before the camera service is ready, the stage and the status line say it is starting")
        model.launch()
        check(model.statusLine == StatusLine(state: "Setup needed", tone: .attention) &&
              model.stage.feedback?.title == "Camstream needs camera access" && model.stage.feedback?.actions == [.allowCamera],
              "without camera access the stage asks for it, with Allow Camera as its action")
        permissions.video = "denied"
        model.refreshPermission()
        check(model.stage.feedback?.actions == [.openCameraSettings], "denied access points to System Settings")
        permissions.video = "authorized"
        model.refreshPermission()
        check(model.stage == .off(webcam: "Built-in camera", name: "macbook") && model.statusLine.text(at: Date()) == "Off · Built-in camera",
              "a stopped camera shows its webcam and camera name, and the status line says Off with the webcam")
        model.draft.device = "Studio Display Camera"
        check(model.stage == .off(webcam: "Studio Display Camera", name: "macbook"), "the stage names a chosen webcam")
        model.draft.device = "auto"
        model.startCamera()
        check(model.stage == .starting && model.statusLine.text(at: Date()) == "Starting…", "Start Camera shows the starting state")
        helper.status = ["state": "streaming", "frames": 30]
        model.tick()
        let line = model.statusLine
        check(model.stage == .live && line.tone == .live && line.since != nil &&
              line.text(at: line.since!.addingTimeInterval(75)) == "Live for 1:15" &&
              line.text(at: line.since!.addingTimeInterval(3725)) == "Live for 1:02:05",
              "a live stream counts its time in the status line")
        helper.onEvent?(["event": "capture_stopped", "error": ["code": "capture_failed"]])
        check(model.stage.feedback?.title == "Camera needs attention" && model.stage.feedback?.actions == [.startCamera, .chooseWebcam] &&
              model.statusLine == StatusLine(state: "Needs attention", tone: .attention) && model.streamingSince == nil,
              "a camera problem shows its cause with Try Again and Choose Webcam, and the timer stops")
        helper.onFailure?(.disconnected)
        helper.onExit?()
        check(model.stage.feedback?.title == "The camera service disconnected" && model.stage.feedback?.actions == [.retryHelper] &&
              model.statusLine.text(at: Date()) == "Needs attention", "a lost camera service shows one message and Reconnect")
    }

    do { // Settings apply when valid; Start Camera applies pending edits first.
        let helper = FixtureCameraHelper()
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory)
        defer { _ = model.quit() }
        model.launch()
        model.draft.path = "desk"
        check(model.dirty && !model.canStart && model.canStartCamera && model.startCameraBlockedReason == nil,
              "a valid edit that isn't applied yet doesn't block Start Camera")
        model.startCamera()
        check(Array(helper.methods.suffix(2)) == ["configure", "start"] && model.saved?.path == "desk" &&
              model.notice == nil && model.capture.phase == .starting,
              "Start Camera applies the edit without a notice, then starts")
        model.stop()
        let configures = { helper.methods.filter { $0 == "configure" }.count }
        let before = configures()
        model.portText = "80"
        model.applySettings()
        check(configures() == before && model.startCameraBlockedReason == "Choose a port from 1024 to 65535." &&
              model.validationPane == .network && model.portValidation != nil && model.nameValidation == nil,
              "an invalid value doesn't apply, and Start names it and its Settings pane")
        model.portText = "8554"
        helper.hold = "configure"
        model.draft.path = "one"
        let sent = model.config
        model.applySettings()
        model.draft.path = "two"
        helper.hold = nil
        helper.deliver(["result": try! sent.helperObject(audioSupported: true)])
        check(model.saved?.path == "one" && model.draft.path == "two" && model.dirty && model.notice == nil,
              "an edit made while a change applies stays as the draft")
        model.applySettings()
        check(model.saved?.path == "two" && !model.dirty, "the next apply sends it")
        helper.hold = "devices"
        model.refreshDevices()
        model.draft.path = "three"
        var applied: Bool?
        model.applySettings { applied = $0 }
        check(applied == nil && model.working, "a change waits while the camera service is busy")
        helper.hold = nil
        helper.deliver(["result": [["index": "0", "name": "MacBook Pro Camera"]]])
        check(applied == true && model.saved?.path == "three" && !model.working, "and applies once it is free")
        model.save()
        check(model.notice == nil, "Save without changes does nothing")
    }

    do { // Connected and removed devices refresh the lists, never while live.
        let helper = FixtureCameraHelper()
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory)
        defer { _ = model.quit() }
        model.launch()
        let lists = { helper.methods.filter { $0 == "devices" }.count }
        let launched = lists()
        model.devicesChanged()
        check(lists() == launched + 1, "a connected or removed device refreshes the camera list")
        live(model) { helper.status = $0 }
        let streaming = lists()
        model.devicesChanged()
        model.tick()
        check(model.capture.phase == .streaming && lists() == streaming, "the list doesn't refresh while the camera is live")
        model.stop()
        model.tick()
        check(lists() == streaming + 1, "it refreshes once the camera stops")
        model.tick()
        check(lists() == streaming + 1, "and only once")
    }

    do { // Discovery failures keep setup feedback off the stream status.
        let helper = FixtureCameraHelper()
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory)
        defer { _ = model.quit() }
        model.launch()
        let inventory = model.devices
        helper.hold = "devices"
        model.refreshDevices()
        helper.deliver(["error": ["code": "device_inventory_failed"]])
        check(model.webcamDiscoveryFailed && model.devices == inventory && model.stage.feedback == nil && model.canStartCamera,
              "a failed refresh keeps the old devices and a stopped stage")
        model.refreshDevices()
        helper.deliver(["result": [] as [[String: String]]])
        check(model.webcamInventoryLoaded && !model.webcamDiscoveryFailed && model.devices.isEmpty,
              "an empty successful inventory clears the discovery error")
    }

    do { // Opening Camera settings requests a new inventory, even after a partial success.
        let helper = FixtureCameraHelper()
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory)
        defer { _ = model.quit() }
        model.launch()
        let initialSelection = model.saved?.device
        helper.hold = "devices"
        model.refreshDevices()
        helper.deliver(["result": [["index": "0", "id": "uid:cGhvbmU", "name": "iPhone Camera"]]])
        model.devicesChanged()
        helper.deliver(["result": [["index": "0", "id": "uid:YnVpbHRpbg", "name": "MacBook Pro Camera"]]])
        check(model.devices.map(\.name) == ["MacBook Pro Camera"] && model.saved?.device == initialSelection &&
              !model.webcamPreview.ownsCapture, "refresh replaces a partial list without changing the selection or opening a preview")
    }

    do { // A refused save leaves the draft visible and can be retried explicitly.
        let helper = FixtureCameraHelper()
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory)
        defer { _ = model.quit() }
        model.launch()
        let cached = model.saved
        let selector = "uid:c3ludGhldGljLXBob25l"
        helper.hold = "devices"
        model.refreshDevices()
        helper.hold = nil
        helper.deliver(["result": [["index": "1", "id": selector, "name": "iPhone Camera"]]])
        helper.hold = "configure"
        model.draft.device = selector
        model.applySettings()
        helper.deliver(["error": ["code": "device_inventory_failed"]])
        check(model.saved == cached && model.draft.device == selector && model.configurationProblem?.contains("weren’t saved") == true,
              "a failed apply keeps the saved selection and explains the unsaved draft")
        check(model.capture.phase == .stopped && model.stage.feedback == nil && !model.canStartCamera && model.startSettingsPane == .camera,
              "the stopped stage links to configuration retry without showing a stream error")
        model.applySettings()
        check(helper.pending.isEmpty, "closing Settings cannot silently repeat a rejected draft")
        helper.hold = nil
        model.retryCameraConfiguration()
        check(model.saved?.device == selector && model.configurationProblem == nil && model.canStartCamera &&
              model.stage == .off(webcam: "iPhone Camera", name: "macbook"),
              "retry saves the exact device, clears the error and shows its label on the stopped stage")
    }

    do { // Reading settings and streaming are also separate operations.
        let helper = FixtureCameraHelper()
        helper.hold = "config"
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory)
        defer { _ = model.quit() }
        model.launch()
        helper.hold = nil
        helper.deliver(["error": ["code": "not_readable"]])
        check(model.configurationProblem != nil && !model.settingsEditable && model.stage.feedback == nil,
              "a failed settings read stays in setup and blocks writes")
        model.retryCameraConfiguration()
        check(model.configurationProblem == nil && model.settingsEditable && model.canStartCamera,
              "retry recovers settings reads without marking capture failed")
    }

    do { // One banner: problems first, then the last result.
        let helper = FixtureSharingCamera()
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory)
        model.writeClipboard = { _ in }
        defer { _ = model.quit() }
        model.launch()
        check(model.banner == nil && model.callDetails == CallDetails(state: "No call", help: CameraModel.callHelp),
              "an idle console has no message, and the panel's Call section says what a call does to the stream")
        model.copyEndpoint()
        check(model.banner == ConsoleBanner(source: .camera, text: "RTSP address copied. The password is only in the exported .env file.", problem: false),
              "a result shows in the banner")
        helper.conversationReply = ["error": ["code": "transport"]]
        model.startConversation()
        let feedback = model.conversationFeedback
        check(model.banner?.source == .call && model.banner?.problem == true && feedback != nil &&
              model.banner?.title == feedback?.title && model.banner?.text == feedback?.message &&
              model.banner?.actions == Array(feedback!.actions.prefix(2)) && model.banner?.actions.isEmpty == false &&
              model.banner?.dismissible == true && model.stage == .off(webcam: "Built-in camera", name: "macbook"),
              "a call that couldn't start brings its name and fixes to the banner, and the stage keeps the camera")
        model.dismissBanner()
        check(model.banner?.source == .camera && model.conversationNotice == nil, "dismissing clears that message")
        model.dismissBanner()
        check(model.banner == nil && model.notice == nil, "then the next one")
    }

    let waiting = conversations["waiting"] as! [String: Any]
    let page = "https://call.example.test/r/" + (waiting["room_id"] as! String)
    func admission(_ role: String) -> [String: Any] {
        ["result": ["page_url": page, "invitation_url": page + "#invitation-secret",
                    "admission": ["room": waiting, "role": role, "token": "fixture-grant"]]]
    }

    do { // Calls: the call takes the stage; the status line, the bar and the panel follow it.
        let helper = FixtureSharingCamera()
        helper.conversationReply = admission("host")
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory, openBrowser: { _ in true })
        defer { _ = model.quit() }
        // 48 minutes before the fixture's room expires.
        let now = ISO8601DateFormatter().date(from: "2026-11-19T15:12:00Z")!
        model.clock = { now }
        model.launch()
        check(model.callStage == nil, "without a call the stage shows the camera")
        func waits(_ reason: String) -> Bool {
            let bar = model.controlBar
            return bar.waiting && [bar.webcam, bar.mic, bar.primary, bar.share, bar.call].allSatisfy { !$0.enabled && $0.help == reason }
        }
        helper.heldConversationMethods = [.create]
        model.startConversation()
        check(model.stage == .call(.opening(model.conversationProgress?.message ?? "Opening the invitation…")) &&
              model.callDetails.state == "Opening…" && model.callDetails.help == model.conversationProgress?.message,
              "a call that is opening takes the stage with what it waits for, and the panel says it is opening")
        check(model.statusLine == StatusLine(state: "Opening call…", tone: .neutral) && waits("Wait for the call to open."),
              "the status line says the call is opening, and the bar waits for it, dimmed in place")
        helper.heldConversationMethods = []
        helper.pendingConversation.removeValue(forKey: .create)?(admission("host"))
        guard let surface = model.conversationSurface else { check(false, "a host call opens"); return }
        check(model.stage == .call(.page) && model.statusLine.text(at: now) == "In call" &&
              model.callDetails.state == "Open" && !model.callDetails.active && model.callDetails.help == nil &&
              model.callDetails.rows == [DetailsRow(title: "You", value: "Camera off · Mic off"),
                                         DetailsRow(title: "Invitation", value: "Expires in 48 min")],
              "an open call shows its page on the stage, in the status line and in the panel, with your camera and mic and the invitation's time left")
        check(model.shareDetails(at: now) == ShareDetails(state: "Off", help: "Sharing is off during the call."),
              "Share link says sharing is off during the call")
        _ = model.reportConversationState(ConversationCallState(role: .host, phase: .connected, camera: false, microphone: false), from: surface)
        let line = model.statusLine
        check(line.tone == .live && line.since != nil &&
              line.text(at: line.since!.addingTimeInterval(61)) == "In call for 1:01 · Guest connected" &&
              model.callDetails.state == "Connected" && model.callDetails.active &&
              model.callDetails.rows == [DetailsRow(title: "You", value: "Camera off · Mic off"), DetailsRow(title: "Guest", value: "Connected"),
                                         DetailsRow(title: "Invitation", value: "Expires in 48 min")],
              "a connected call counts its time, and the panel says the guest is connected")
        model.clock = { now.addingTimeInterval(48 * 60) }
        check(model.callDetails.rows.last == DetailsRow(title: "Invitation", value: "Expired"), "the invitation row says when it has expired")
        model.clock = { now }
        var lease: UUID?
        model.requestConversationCapture(stop: {}) { lease = $0 }
        check(lease != nil && model.stage == .call(.page), "the camera in the call keeps the page on the stage")
        if let lease { model.releaseConversationCapture(lease) }
        helper.heldConversationMethods = [.end]
        model.closeConversation()
        check(model.stage == .call(.ending) && model.statusLine == StatusLine(state: "Ending call…", tone: .neutral) &&
              model.callDetails.state == "Ending…" && waits("Wait for the call to end."),
              "while the call ends, the status line says so and the bar waits for it")
        helper.heldConversationMethods = []
        helper.pendingConversation.removeValue(forKey: .end)?(["result": [:]])
        let ended = Date().addingTimeInterval(1)
        while model.callStage != nil && Date() < ended { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        check(model.statusLine.text(at: now) == "Off · Built-in camera" && model.callConnectedSince == nil && model.callStage == nil &&
              model.stage == .off(webcam: "Built-in camera", name: "macbook") && model.controlBar.primary.enabled,
              "closing the call returns the stage to the camera, the status line to Off and the bar to Start Camera")

        model.startConversationInBrowser()
        var browserStage = false
        if case .call(.browser) = model.stage { browserStage = true }
        check(browserStage && model.conversationSurface == nil && waits("End the call first."),
              "hosting in the browser shows the room's state on the stage, and the bar waits for the call to end")
        model.closeConversation()
    }

    do { // Start Call follows Settings → Calls and asks before it stops a stream; Join stops it at once.
        let suite = "camstream-console-tests-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let helper = FixtureSharingCamera()
        helper.conversationReply = admission("host")
        var opened: [URL] = []
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory,
                                openBrowser: { opened.append($0); return true }, defaults: defaults)
        defer { _ = model.quit() }
        var asked: [Confirmation] = []
        var answer = false
        model.confirm = { confirmation, confirmed in
            asked.append(confirmation)
            if answer { confirmed() }
        }
        model.launch()
        check(model.callStart == .cameraOff, "Start Call starts with the camera and mic off unless Settings says otherwise")
        model.startCall()
        check(asked.isEmpty && model.stage == .call(.page), "with the camera off, Start Call opens the call at once")
        model.endCall()
        check(asked.last == model.endConfirmation && asked.last?.title == "End this call?" && asked.last?.confirm == "End Call" &&
              model.conversationPrejoin != nil, "End Call asks first, and Keep Call keeps it")
        answer = true
        model.endCall()
        check(model.conversationPrejoin == nil && helper.methods.filter { $0 == "conversation_end" }.count == 1,
              "confirming ends the call once")

        live(model) { helper.status = $0 }
        answer = false
        asked = []
        model.startCall()
        check(asked == [model.streamStopConfirmation] && asked.first?.title == "Stop the stream and start a call?" &&
              asked.first?.confirm == "Stop Stream" && asked.first?.cancel == "Cancel" &&
              model.capture.phase == .streaming && model.conversationPrejoin == nil,
              "while streaming, Start Call asks before stopping the stream, and Cancel keeps it")
        answer = true
        model.startCall()
        check(model.capture.phase != .streaming && helper.methods.contains("stop") && model.stage == .call(.page),
              "Stop Stream stops the camera, then the call takes the stage")
        model.endCall()

        model.callStart = .browser
        let reopened = CameraModel(client: FixtureSharingCamera(), permissions: FixturePermissions(), directory: directory, defaults: defaults)
        check(defaults.string(forKey: "callStart") == "browser" && reopened.callStart == .browser, "the Start Call choice persists")
        _ = reopened.quit()
        model.startCall()
        check(model.hostInBrowser && opened.count == 1, "Host in your browser opens the host controls there")
        model.endCall()
        model.callStart = .setup
        model.startCall()
        check(model.stage == .call(.page) && !model.hostInBrowser, "Check camera and mic first opens the call page here")
        model.endCall()

        helper.conversationReply = admission("guest")
        live(model) { helper.status = $0 }
        asked = []
        model.joinCall("   ")
        check(model.capture.phase == .streaming && model.conversationPrejoin == nil, "an empty invitation joins nothing")
        model.joinCall("  camstream://conversation/join?v=1#fixture  ")
        check(asked.isEmpty && model.capture.phase != .streaming && helper.incomingInvitations.last == "camstream://conversation/join?v=1#fixture" &&
              model.conversationPrejoin?.admission.role == .guest,
              "Join stops the stream without asking again, then opens the trimmed invitation")
        answer = false
        model.endCall()
        check(asked.last == Confirmation(title: "Leave this call?", detail: "The host stays in the call.", confirm: "Leave", cancel: "Cancel") &&
              model.conversationPrejoin != nil, "Leave Call asks the guest first")
        answer = true
        model.endCall()
        check(model.conversationPrejoin == nil && helper.methods.contains("conversation_leave"), "Leave leaves the call")
    }

    do { // First run: the welcome guide reaches Start Camera without network settings.
        let helper = FixtureCameraHelper()
        helper.configured = false
        let permissions = FixturePermissions()
        permissions.video = "not_determined"
        let model = CameraModel(client: helper, permissions: permissions, directory: directory)
        defer { _ = model.quit() }
        check(model.welcomeShown == nil, "the guide waits for the camera service")
        model.launch()
        check(model.welcome == .access && model.welcomeShown == .access, "a first launch without settings opens the guide at camera access")
        model.continueWelcome()
        check(model.welcome == .access, "Continue waits for camera access")
        model.requestPermission()                                               // 1. Allow Camera
        permissions.resolveVideo("authorized")
        check(model.welcome == .camera && model.draft.device == "auto" && model.draft.path == "macbook",
              "allowing the camera moves on to the webcam and its prefilled camera name")
        model.draft.path = "desk camera"
        model.continueWelcome()
        check(model.welcome == .camera && model.saved == nil, "an invalid camera name keeps the guide on that step")
        model.draft.path = "desk"
        model.continueWelcome()                                                 // 2. Continue
        check(model.welcome == .microphone && model.saved?.path == "desk", "Continue applies the webcam and its name")
        model.backInWelcome()
        check(model.welcome == .camera, "Back returns to the webcam")
        model.continueWelcome()
        model.setMicrophoneEnabled(true)
        model.finishWelcome()
        check(model.welcome == .microphone && model.microphoneValidation != nil, "Done waits for a microphone once audio is included")
        model.setMicrophoneEnabled(false)
        model.finishWelcome()                                                   // 3. Done
        check(model.welcome == nil && model.welcomeShown == nil && model.stage == .off(webcam: "Built-in camera", name: "desk") &&
              model.canStartCamera, "Done ends on the console at Start Camera")
        model.startCamera()                                                     // 4. Start Camera
        helper.status = ["state": "streaming", "frames": 30]
        model.tick()
        check(model.stage == .live && !helper.methods.contains("export"), "the fourth step is live, with no network or server step")
        model.stop()
        helper.configured = false
        helper.onReady?()
        check(model.welcome == nil, "a finished guide doesn't open again when the camera service reconnects")
    }

    do { // The guide starts where access already is, and gives way to Set Up Later, Start Camera and calls.
        let helper = FixtureCameraHelper()
        helper.configured = false
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory)
        defer { _ = model.quit() }
        model.launch()
        check(model.welcome == .camera, "with access already allowed, the guide starts at the webcam")
        model.startCamera()
        check(model.welcome == nil && model.capture.phase == .starting, "Start Camera from the menus ends the guide")

        let later = FixtureCameraHelper()
        later.configured = false
        let skipped = CameraModel(client: later, permissions: FixturePermissions(), directory: directory)
        defer { _ = skipped.quit() }
        skipped.launch()
        skipped.draft.path = "studio"
        skipped.skipWelcome()
        check(skipped.welcome == nil && skipped.saved == nil && skipped.dirty && skipped.stage == .off(webcam: "Built-in camera", name: "studio"),
              "Set Up Later goes to the console and keeps the choices as a draft for Start Camera")

        let calls = FixtureSharingCamera()
        calls.configured = false
        calls.conversationReply = admission("guest")
        let invited = CameraModel(client: calls, permissions: FixturePermissions(), directory: directory, openBrowser: { _ in true })
        defer { _ = invited.quit() }
        invited.launch()
        check(invited.welcomeShown == .camera, "a first launch with calls opens the guide too")
        invited.openConversationInvitation("camstream://conversation/join?v=1#fixture")
        check(invited.welcomeShown == nil && invited.stage == .call(.page), "an invitation opened on first run shows its call")
        invited.closeConversation()
        check(invited.welcomeShown == .camera, "after the call, the guide is where it was")
    }

    do { // The control bar: each control's words, and why a dimmed one waits.
        let helper = FixtureCameraHelper()
        let permissions = FixturePermissions()
        permissions.video = "not_determined"
        let model = CameraModel(client: helper, permissions: permissions, directory: directory)
        defer { _ = model.quit() }
        model.launch()
        let access = "Camstream needs camera access. Choose Allow Camera first."
        var bar = model.controlBar
        check([bar.webcam, bar.mic, bar.primary, bar.share, bar.call].allSatisfy { !$0.enabled && $0.help == access } &&
              bar.primary.title == "Start Camera" && !bar.stops && !bar.linkActive && bar.waiting,
              "while the stage asks for camera access, every control waits for it, dimmed in place")
        permissions.video = "authorized"
        model.refreshPermission()
        model.refreshDevices()
        bar = model.controlBar
        check(bar.webcam == ControlBarState.Control(title: "Built-in camera", symbol: "video", enabled: true,
                                                    help: "Choose the webcam to stream.") &&
              bar.mic == ControlBarState.Control(title: "Mic Off", symbol: "mic.slash", enabled: true,
                                                 help: "Turn on the microphone to include sound in the stream.") &&
              bar.primary == ControlBarState.Control(title: "Start Camera", symbol: "circle.fill", enabled: true,
                                                     help: "Start Camera (⇧⌘S)") &&
              !bar.call.enabled && bar.call.help == "This version of the camera service can't host or join calls." && !bar.waiting,
              "with the camera off, the webcam, the mic and Start Camera act, and Call says why it can't")
        check(model.webcamChoices.map(\.title) == ["Built-in camera (automatic)", "MacBook Pro Camera"] && model.chosenWebcam == "auto",
              "the webcam menu lists what Settings lists, with the automatic choice checked")
        model.chooseWebcam("MacBook Pro Camera", in: nil)
        check(model.saved?.device == "MacBook Pro Camera" && model.webcamPreview.surface == nil &&
              model.chosenWebcam == "MacBook Pro Camera" && model.controlBar.webcam.title == "MacBook Pro Camera" &&
              model.statusLine.text(at: Date()) == "Off · MacBook Pro Camera",
              "a webcam chosen in the bar is saved as Settings saves it, with no preview, and the bar and status line name it")
        model.setMicrophoneEnabled(true)
        check(model.controlBar.mic.title == "Mic" && model.controlBar.mic.symbol == "mic" && model.draft.audioEnabled,
              "the mic control reads Mic once the stream includes the microphone")
        model.setMicrophoneEnabled(false)
        model.portText = "80"
        bar = model.controlBar
        check(!bar.primary.enabled && bar.primary.help == "Choose a port from 1024 to 65535." && bar.webcam.enabled && !bar.waiting,
              "an invalid setting dims Start Camera with its reason, and the webcam can still change")
        model.portText = "8554"
        live(model) { helper.status = $0 }
        bar = model.controlBar
        let lock = "Settings are locked while the camera is on. Stop Camera to change them."
        check(bar.stops && bar.primary == ControlBarState.Control(title: "Stop Camera", symbol: "stop.fill", enabled: true,
                                                                  help: "Stop Camera (⇧⌘S)") &&
              !bar.webcam.enabled && bar.webcam.help == lock && !bar.mic.enabled && bar.mic.help == lock && !bar.waiting,
              "while live, Stop Camera leads and the webcam and mic stay locked with Settings' reason")
        model.chooseWebcam("auto", in: nil)
        check(model.saved?.device == "MacBook Pro Camera", "and choosing another webcam does nothing while live")
        helper.onFailure?(.disconnected)
        helper.onExit?()
        bar = model.controlBar
        check(bar.waiting && [bar.webcam, bar.mic, bar.primary, bar.share, bar.call].allSatisfy {
                  !$0.enabled && $0.help == "The camera service disconnected. Choose Reconnect Camera Service first." },
              "a lost camera service dims every control with the stage's fix")
    }

    do { // Start Camera and Create Link: one labelled action, then the link is copied.
        var created = examples["created"] as! [String: Any]
        var share = created["share"] as! [String: Any]
        share["expires_at"] = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))
        created["share"] = share
        let link = "https://view.example.test/s/\(share["share_id"] as! String)#fixture-token"
        let helper = FixtureSharingCamera()
        helper.sharing.replies[.setup] = examples["native_setup_reply"] as? [String: Any]
        helper.sharing.replies[.status] = ["result": ["camera_id": "local-camera", "state": "stopped", "media": "idle", "viewers": 0, "viewer_limit": 0]]
        helper.sharing.replies[.create] = ["result": created]
        helper.sharing.replies[.copyLink] = ["result": ["url": link]]
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory)
        var copied: [String] = []
        model.sharing.writeLink = { copied.append($0) }
        defer { _ = model.quit() }
        model.launch()
        let creates = { helper.sharing.methods.filter { $0 == .create }.count }
        check(model.sharing.ingressReady && !model.sharing.canShare, "with the camera off, sharing alone can't create a link")
        check(model.controlBar.share == ControlBarState.Control(title: "Share Link", symbol: "link", enabled: true,
                                                                help: "Create a link that someone can open in a browser to watch.") &&
              !model.controlBar.linkActive,
              "with the camera off, Share Link opens the options, whose button starts the camera and creates a link")
        model.createShareLink()
        check(helper.methods.contains("start") && creates() == 0, "Start Camera and Create Link starts the camera first")
        helper.status = ["state": "streaming", "frames": 30]
        model.tick()
        check(creates() == 1 && model.sharing.phase == .active && copied == [link] &&
              model.banner?.source == .sharing && model.banner?.text.hasPrefix("Link copied.") == true,
              "once the stream is live it creates the link and copies it")
        check(model.statusLine.extras == ["0 watching"] && model.statusLine.text(at: model.streamingSince!) == "Live for 0:00 · 0 watching" &&
              model.sharing.watchingLine == "0 watching",
              "the status line and the stage's badge say how many watch the link")
        check(model.controlBar.share.title == "Sharing" && model.controlBar.share.enabled && model.controlBar.linkActive,
              "while a link is active, Share Link reads Sharing and offers Copy Link and Stop Sharing")
        model.sharing.stopSharing()
        model.stop()
        model.createShareLink()
        model.stop()
        live(model) { helper.status = $0 }
        check(creates() == 1 && copied == [link], "stopping the camera cancels Start Camera and Create Link")
        model.createShareLink()
        check(creates() == 2 && copied == [link, link], "with the camera live, Create Link shares and copies at once")
    }

    do { // The details panel: open by default and remembered, and the share link's words.
        let suite = "camstream-details-test-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        var created = examples["created"] as! [String: Any]
        var share = created["share"] as! [String: Any]
        share["expires_at"] = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))
        created["share"] = share
        let helper = FixtureSharingCamera()
        helper.sharing.replies[.setup] = examples["native_setup_reply"] as? [String: Any]
        helper.sharing.replies[.status] = ["result": ["camera_id": "local-camera", "state": "stopped", "media": "idle", "viewers": 0, "viewer_limit": 0]]
        helper.sharing.replies[.create] = ["result": created]
        helper.sharing.replies[.copyLink] = ["result": ["url": "https://view.example.test/s/fixture#fixture-token"]]
        let model = CameraModel(client: helper, permissions: FixturePermissions(), directory: directory, defaults: defaults)
        model.sharing.writeLink = { _ in }
        defer { _ = model.quit() }
        check(model.showsDetails, "the details panel opens by default")
        model.launch()
        check(model.shareDetails(at: Date()) == ShareDetails(state: "Off", help: CameraModel.shareHelp),
              "before a link exists, Share link says Off and what a link does")
        live(model) { helper.status = $0 }
        model.createShareLink()
        if let deadline = model.sharing.deadline {
            check(model.shareDetails(at: deadline.addingTimeInterval(-47 * 60)) == ShareDetails(
                      state: "Active", active: true,
                      rows: [DetailsRow(title: "Watching", value: "0 of 1"), DetailsRow(title: "Expires", value: "in 47 min")],
                      controls: true, help: "Public link. Video only. Guests don’t hear your mic."),
                  "an active link lists who watches and the time left, with Copy Link and Stop Sharing, and says it is public and video only")
        } else {
            check(false, "the active link has a deadline")
        }
        check(([47 * 60, 46 * 60 + 1, 3600, 3600 + 5 * 60, 0, 30] as [TimeInterval]).map(CameraModel.timeLeft) ==
              ["in 47 min", "in 47 min", "in 1 h", "in 1 h 5 min", "now", "in 1 min"],
              "the time left rounds up to the minute and counts hours past an hour")
        model.showsDetails = false
        let next = CameraModel(client: FixtureCameraHelper(), permissions: FixturePermissions(), directory: directory, defaults: defaults)
        defer { _ = next.quit() }
        check(!next.showsDetails, "the window remembers that the person closed the panel")
    }
}

/// Your server, Share link and the notice while a call has the stage, and
/// after it. Your server reads the server monitor, which runs on the main
/// actor.
@MainActor
func testCallStreamDetails(conversations: [String: Any], sharing examples: [String: Any]) {
    let suite = "camstream-call-stream-test-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let server = ServerMonitor(defaults: defaults)
    let waiting = conversations["waiting"] as! [String: Any]
    let page = "https://call.example.test/r/" + (waiting["room_id"] as! String)
    func admission(_ role: String) -> [String: Any] {
        ["result": ["page_url": page, "invitation_url": page + "#invitation-secret",
                    "admission": ["room": waiting, "role": role, "token": "fixture-grant"]]]
    }
    var created = examples["created"] as! [String: Any]
    var share = created["share"] as! [String: Any]
    share["expires_at"] = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))
    created["share"] = share
    let helper = FixtureSharingCamera()
    helper.conversationReply = admission("host")
    helper.sharing.replies[.setup] = examples["native_setup_reply"] as? [String: Any]
    helper.sharing.replies[.status] = ["result": ["camera_id": "local-camera", "state": "stopped", "media": "idle", "viewers": 0, "viewer_limit": 0]]
    helper.sharing.replies[.create] = ["result": created]
    helper.sharing.replies[.copyLink] = ["result": ["url": "https://view.example.test/s/fixture#fixture-token"]]
    let model = CameraModel(client: helper, permissions: FixturePermissions(),
                            directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString),
                            openBrowser: { _ in true }, defaults: defaults)
    model.sharing.writeLink = { _ in }
    model.confirm = { _, confirmed in confirmed() }
    defer { _ = model.quit() }
    model.launch()
    func live() {
        model.startCamera()
        helper.status = ["state": "streaming", "frames": 30]
        model.tick()
    }
    let address = model.saved?.endpoint
    let paused = ServerDetails(state: "Paused", help: "The stream paused for the call. Start Camera after the call to stream again.")
    let stopped = "The stream stopped for the call. Start Camera to stream again."

    model.startCall()
    check(model.stage == .call(.page) && model.serverDetails(server) == ServerDetails(state: "Off", help: "The stream is off during the call.") &&
          model.shareDetails(at: Date()) == ShareDetails(state: "Off", help: "Sharing is off during the call."),
          "with the camera off, Your server and Share link say they are off during the call")
    model.endCall()
    check(address != nil && model.callStage == nil && model.serverDetails(server) == ServerDetails(state: "Not checked", address: address),
          "a call the stream didn't run in leaves Your server as it was")

    live()
    model.createShareLink()
    check(model.sharing.phase == .active, "a link is active before the call")
    model.startCall()
    check(model.stage == .call(.page) && !model.capture.active && model.streamPausedForCall && model.serverDetails(server) == paused &&
          model.shareDetails(at: Date()) == ShareDetails(state: "Off", help: "Sharing ended when the stream paused."),
          "Start Call pauses a running stream, and the panel says the stream paused and the link ended")
    model.endCall()
    check(model.callStage == nil && !model.capture.active && model.serverDetails(server).help == stopped,
          "after the call the stream stays off, and Your server says Start Camera streams again")
    live()
    check(!model.streamPausedForCall && model.serverDetails(server) == ServerDetails(state: "Not checked", address: address),
          "Start Camera clears that line")

    // A call opened without Start Call leaves a running stream alone.
    model.startConversation()
    let busy = ConsoleBanner(source: .call, text: CameraModel.callCameraBusy, problem: false, actions: [.stopCamera],
                             dismissible: false, id: "call-camera-busy")
    let bar = model.controlBar
    check(model.stage == .call(.page) && model.capture.active && model.banner == busy &&
          model.serverDetails(server) == ServerDetails(state: "Not checked", address: address) &&
          bar.primary.title == "Stop Camera" && bar.primary.enabled && !bar.share.enabled && bar.share.help == "End the call first.",
          "a stream that keeps the camera from a call shows a notice with Stop Camera, which stays enabled in the bar")
    model.dismissBanner()
    check(model.banner == busy, "the notice stays until the stream stops")
    model.perform(.stopCamera)
    check(!model.capture.active && model.streamPausedForCall && model.banner == nil && model.serverDetails(server) == paused,
          "Stop Camera frees the camera for the call, and Your server says the stream paused")
    model.endCall()

    helper.conversationReply = admission("guest")
    live()
    model.joinCall("camstream://conversation/join?v=1#fixture")
    check(model.conversationPrejoin?.admission.role == .guest && !model.capture.active && model.serverDetails(server) == paused,
          "Join pauses a running stream the same way")
    model.endCall()
    check(model.callStage == nil && model.serverDetails(server).help == stopped, "and leaving the call keeps it off")
}
