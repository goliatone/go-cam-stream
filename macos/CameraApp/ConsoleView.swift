import SwiftUI

/// The camera console: the stage, with its notice over the picture and the
/// control bar under it. The details panel beside it, with the server
/// stream, the share link and calls, is `CameraView`'s inspector. One-time
/// setup is in Settings.
struct ConsoleView: View {
    @ObservedObject var model: CameraModel

    var body: some View {
        // Without the camera service the stage says why, with its fix.
        StageView(model: model, preview: model.preview)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
}

/// Link expiry and viewer limit change per link, so they live here rather
/// than in Settings. With the camera off, the button says it starts it.
struct ShareOptionsView: View {
    @ObservedObject var model: CameraModel
    @ObservedObject var sharing: SharingModel
    let dismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("New share link").font(.headline)
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 8) {
                GridRow {
                    Text("Expires after").gridColumnAlignment(.trailing)
                    Picker("Link expires after", selection: $sharing.duration) {
                        Text("15 minutes").tag(SharingDuration.fifteenMinutes)
                        Text("1 hour").tag(SharingDuration.oneHour)
                        Text("8 hours").tag(SharingDuration.eightHours)
                    }.labelsHidden().fixedSize().accessibilityIdentifier("sharing-duration")
                }
                GridRow {
                    Text("Viewers at a time")
                    Picker("Viewers at a time", selection: $sharing.viewerLimit) {
                        ForEach(1...3, id: \.self) { Text("\($0)").tag($0) }
                    }.labelsHidden().fixedSize().accessibilityIdentifier("sharing-viewer-limit")
                }
            }.disabled(!sharing.canEditOptions)
            Text(sharing.preShareNotice).font(.caption).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Label("Video only. Guests receive no audio.", systemImage: "video").font(.caption).foregroundStyle(.secondary)
            if let reason = blockedReason {
                Label(reason, systemImage: "info.circle").font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button("Cancel", action: dismiss).keyboardShortcut(.cancelAction)
                Button(createTitle) {
                    model.createShareLink()
                    dismiss()
                }
                .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction).disabled(!canCreate)
                .accessibilityHint(live ? "Creates a new link and copies it." : "Starts the camera, then creates a new link and copies it.")
                .accessibilityIdentifier("share-camera")
            }
        }
        .padding(16)
        .frame(width: 340)
    }

    private var live: Bool { model.capture.phase == .streaming }
    private var createTitle: String {
        live || model.capture.phase == .starting ? "Create Link" : "Start Camera and Create Link"
    }
    private var canCreate: Bool { model.canCreateShareLink }
    private var blockedReason: String? {
        guard !canCreate else { return nil }
        if live { return sharing.shareBlockedReason }
        if model.capture.active { return "Wait for the camera to go live." }
        return model.startCameraBlockedReason ?? sharing.shareBlockedReason
    }
}
