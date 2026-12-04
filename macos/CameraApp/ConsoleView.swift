import SwiftUI

/// The camera console: one message slot over the stage, whose control bar
/// sits under the picture. The details panel beside it, with the server
/// stream, the share link and calls, is `CameraView`'s inspector. One-time
/// setup is in Settings.
struct ConsoleView: View {
    @ObservedObject var model: CameraModel

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let banner = model.banner { BannerView(banner: banner, model: model) }
            // Without the camera service the stage says why, with its fix.
            StageView(model: model, preview: model.preview)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        }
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

/// The console's one message: a problem with its fixes, or the last result.
struct BannerView: View {
    let banner: ConsoleBanner
    @ObservedObject var model: CameraModel

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: banner.problem ? "exclamationmark.triangle.fill" : "info.circle")
                .foregroundStyle(banner.problem ? Color.orange : Color.secondary).accessibilityHidden(true)
            message.fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(identifier)
            Spacer(minLength: 8)
            ForEach(Array(banner.actions.enumerated()), id: \.offset) { index, action in
                if index == 0 {
                    Button(action.title) { model.perform(action) }.buttonStyle(.borderedProminent)
                } else {
                    Button(action.title) { model.perform(action) }
                }
            }
            if banner.dismissible {
                Button { model.dismissBanner() } label: { Image(systemName: "xmark") }
                    .buttonStyle(.borderless).help("Dismiss").accessibilityLabel("Dismiss")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 8).fill(banner.problem ? Color.orange.opacity(0.12) : Color.secondary.opacity(0.08)))
        .overlay(RoundedRectangle(cornerRadius: 8)
            .strokeBorder(banner.problem ? Color.orange.opacity(0.8) : Color.secondary.opacity(0.25),
                          style: StrokeStyle(lineWidth: 1, dash: banner.problem ? [5, 3] : [])))
        .accessibilityElement(children: .contain)
        .onAppear(perform: announce)
        .onChange(of: banner) { announce() }
    }

    private var identifier: String {
        switch banner.source {
        case .camera: return "camera-notice"
        case .sharing: return banner.problem ? "sharing-error" : "sharing-notice"
        case .call: return "conversation-status"
        }
    }

    /// A problem's name in bold, then its cause.
    private var message: Text {
        guard let title = banner.title else { return Text(banner.text) }
        return Text("\(Text(title + ".").bold()) \(banner.text)")
    }

    private func announce() {
        AccessibilityNotification.Announcement(banner.title.map { $0 + ". " + banner.text } ?? banner.text).post()
    }
}
