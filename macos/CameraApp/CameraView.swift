import SwiftUI

/// The main window: the welcome guide on first run, then the console, whose
/// stage also shows a call, with the details panel beside it. The title bar
/// shows Camstream Camera with the status line under it, and the toolbar
/// holds the Settings button and the panel's toggle. The window bridges the
/// title as well as the toolbar, so AppKit draws both and VoiceOver reads
/// them together.
struct CameraView: View {
    @ObservedObject var model: CameraModel
    @ObservedObject var server: ServerMonitor
    /// The content at the window's smallest size, 680 × 476 points with the
    /// title bar: the stage and the control bar fit with the panel closed.
    static let minimumSize = CGSize(width: 680, height: 424)

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.browserCaptureNeedsConfirmation {
                HStack {
                    Text(CameraModel.browserTabPrompt)
                    Button(CameraModel.browserTabClosed, action: model.confirmBrowserCallClosed)
                }
            }
            // Without the camera service the console's stage shows its state
            // and fix; a call shows on the stage too.
            if let step = model.welcomeShown {
                WelcomeView(model: model, step: step)
            } else {
                ConsoleView(model: model)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .padding(20)
        .frame(minWidth: Self.minimumSize.width, minHeight: Self.minimumSize.height)
        .inspector(isPresented: detailsShown) {
            DetailsPanel(model: model, server: server, sharing: model.sharing)
                .inspectorColumnWidth(min: 260, ideal: 296, max: 360)
        }
        .navigationTitle("Camstream Camera")
        .background {
            // Only the subtitle redraws each second while its time counts.
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                Color.clear.navigationSubtitle(model.statusLine.text(at: model.clock()))
            }
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { model.showSettings(nil) } label: { Label("Settings", systemImage: "gearshape") }
                    .help("Settings (⌘,)")
            }
            ToolbarItem(placement: .primaryAction) {
                Toggle(isOn: detailsShown) { Label("Details", systemImage: "sidebar.right") }
                    .disabled(model.welcomeShown != nil)
                    .help(model.showsDetails ? "Hide Details (⌃⌘I)" : "Show Details (⌃⌘I)")
                    .accessibilityIdentifier("toggle-details")
            }
        }
        .sheet(isPresented: $model.showingJoin) {
            JoinCallView(model: model) { model.showingJoin = false }
        }
        .onAppear { Self.post(WindowAnnouncement.text(from: nil, to: model.windowAnnouncement)) }
        .onChange(of: model.windowAnnouncement) { old, new in Self.post(WindowAnnouncement.text(from: old, to: new)) }
    }

    /// The panel waits while the welcome guide shows, which keeps the
    /// person's choice for after it.
    private var detailsShown: Binding<Bool> {
        Binding(get: { model.showsDetails && model.welcomeShown == nil },
                set: { shown in if model.welcomeShown == nil { model.showsDetails = shown } })
    }

    private static func post(_ text: String?) {
        guard let text else { return }
        AccessibilityNotification.Announcement(text).post()
    }

    /// New or changed status lines, plus a share or call that ended.
    /// `skipping` leaves out a line that something else already says.
    static func announcement(from old: ActivitySummary, to new: ActivitySummary, skipping: String? = nil) -> String? {
        var changes = new.lines.filter { !old.lines.contains($0) && $0 != skipping }
        if old.share != nil, new.share == nil { changes.append("Share link ended") }
        if old.call != nil, new.call == nil { changes.append("Call ended") }
        return changes.isEmpty ? nil : changes.joined(separator: ". ")
    }
}

/// What VoiceOver says as the window changes, once per change: a new problem
/// on the stage or a new notice with its cause, then the status lines that
/// changed. A problem already says what its stream line would.
struct WindowAnnouncement: Equatable {
    var activity: ActivitySummary
    /// The stage's problem, which stops the camera from working.
    var problem: Feedback?
    /// The notice over the picture.
    var notice: ConsoleBanner?

    /// Without `old` the window has just appeared, so only a problem or a
    /// notice is said.
    static func text(from old: WindowAnnouncement?, to new: WindowAnnouncement) -> String? {
        var parts: [String] = []
        let problem = new.problem == old?.problem ? nil : new.problem
        if let problem { parts.append(problem.announcement) }
        if let notice = new.notice, notice != old?.notice { parts.append(notice.announcement) }
        if let old, let changes = CameraView.announcement(from: old.activity, to: new.activity,
                                                          skipping: problem == nil ? nil : new.activity.stream) {
            parts.append(changes)
        }
        guard !parts.isEmpty else { return nil }
        return parts.map { $0.last.map(".!?…".contains) == true ? $0 : $0 + "." }.joined(separator: " ")
    }
}

extension CameraModel {
    /// The stage's problem and the notice while the console shows; the
    /// welcome guide has neither.
    var windowAnnouncement: WindowAnnouncement {
        let console = welcomeShown == nil
        return WindowAnnouncement(activity: activity, problem: console ? stageProblem : nil, notice: console ? banner : nil)
    }
}

/// One step for connecting a Camstream server. `done` is nil when the app
/// cannot observe the step.
struct ConnectionStep: Equatable {
    let title: String
    let detail: String?
    let done: Bool?
}

extension CameraModel {
    /// The server checklist, export first. Only the export and a running camera
    /// are observable here; the server steps stay unmarked.
    var connectionSteps: [ConnectionStep] {
        guard let saved else { return [] }
        let export: String
        if exportCurrent {
            export = "Exported to the app's private folder."
        } else if !exported.isEmpty {
            export = "Files from an earlier export are in the private folder. Export again if your settings changed since."
        } else {
            export = "Creates camstream-camera.yaml and camstream-camera.env. The .env file holds the stream password; keep it private."
        }
        return [
            ConnectionStep(title: "Export the connection files", detail: export, done: exportCurrent),
            ConnectionStep(title: "On your server, choose Add Camera → Camstream Mac app",
                           detail: "Select both camstream-camera.yaml and camstream-camera.env.", done: nil),
            ConnectionStep(title: "Choose Continue, then Check connection, Save camera and Watch now",
                           detail: saved.audioEnabled
                               ? "Reload the audio-enabled profile on your server, then unmute the browser to hear the microphone. Browser mute doesn't stop transmission."
                               : nil,
                           done: nil),
            ConnectionStep(title: "Keep this camera running while you test and watch",
                           detail: capture.active ? "The camera is running." : "Choose Start Camera in the main window.",
                           done: capture.active),
        ]
    }
}
