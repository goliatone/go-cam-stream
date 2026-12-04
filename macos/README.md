# Native camera app and pinned runtime

## Menu-bar app

From the repository root, build the development app on Apple Silicon/macOS 26+
with Go, Xcode 26 or later (its `actool` compiles the app icon), Python, Node/npm
and the prepared runtime pack:

```sh
./taskfile mac:build
```

The task installs locked frontend dependencies and uses the checkout's `.version`.
Each run creates a fresh bundle under `dist/macos/camstream-camera-VERSION/build.XXXXXX/`.
Open the `Camstream Camera.app` path printed at the end, or pass a fresh `.app`
path to `./taskfile mac:build` to choose the destination.
The window is a console: the camera stage with the control bar under it, the
status line under the window's title, and a details panel beside them for your
server, the share link and calls. The stage spans the window on black, and the
picture keeps its shape inside it, so none of what the stream sends is cropped. One-time setup lives in **Settings** (⌘, or the gear in
the toolbar), in six panes: **General**, **Camera**, **Network**, **Server**,
**Sharing** and **Calls**. **General** holds app-wide choices: **Show the
window when Camstream Camera opens** is on by default. Turned off, the app
opens with only its menu-bar and Dock icons, and the window still opens for the
welcome guide, a second launch, a Dock click and `camstream://` links.

The control bar holds, from left to right, the webcam menu and the mic control,
**Start Camera** (**Stop Camera** while live) as the one prominent button, and
**Share Link** and the **Call** menu. While the camera is off, the webcam menu
and the mic control change the same saved settings as **Settings → Camera**,
without opening a preview; while it is live they stay locked, and their help
says why. **Share Link** opens the share options, and while a link is active it
reads **Sharing** and offers **Copy Link** and **Stop Sharing**. The **Call**
menu says that a call uses the camera and mic, so starting one pauses the
stream, above **Start Call** and **Join…**. A control that can't act stays in
place, dimmed, with its reason in its help tag; while the stage shows a
problem, every control waits for its fix, and **Start Camera** loses its accent
so the fix on the stage leads. While a call opens, waits to be
joined, runs in the browser or ends, the stage shows its state with its
actions (**Cancel**, **Join Here**, **Open in Browser** or **End Call**) and the
bar waits for the call, dimmed; **Stop Camera** still works while a stream runs.
Once the call page opens, it has the stage to itself with its own controls,
and the bar hides until the call ends.

The details panel has three sections, each a heading with a short state.
**Your server** shows the stream address with a copy button, **Open in
Browser** for the server's viewer page while the server is reachable, and a
link to **Settings → Server** when the server needs setup or doesn't respond.
**Share link** reads **Off** with one line on what a link does, and while a
link is active it lists who is watching against the limit and the time left,
with **Copy Link** and **Stop Sharing**. **Call** says what a call does to the
stream, or the call's state, after a green dot once connected. Its rows say
whether **You** have your camera and mic on and whether the guest (or the host)
has joined, and, while hosting, when the invitation expires, which also ends
the call; **Copy Invitation** follows. A call hosted in the browser shows both
people's camera and mic from the room's status. While a call has the stage,
**Call** comes first, **Your server** reads **Paused** when the call stopped
the stream (**Off** when it wasn't running), and **Share link** reads **Off**
with the reason. After the call the stream stays off, and **Your server** says
so until **Start Camera** runs it again. The toolbar's panel button and **View →
Show Details** or **Hide Details** (⌃⌘I) open and close it. It opens by default, and the window remembers when you
close it; the welcome guide has no panel.

On first launch, while no settings are saved, a welcome guide takes three steps:
**Allow Camera**, then the webcam and camera name (prefilled), then the optional
microphone. **Done** applies them and ends on the console at **Start Camera**,
so a first launch reaches Live in four steps without seeing network settings.
**Set Up Later** goes to the console at once and keeps the choices as a draft
that **Start Camera** applies. Starting the camera from the menus also ends the
guide, and an invitation opened on first launch shows its call first.

To stream, allow camera access and choose **Start Camera**. To pick another
webcam or camera name (stream ID), open **Settings → Camera**. Webcams with the
same name are listed separately. A saved choice follows its AVFoundation
identity when the hardware order changes. If an older saved name matches more
than one webcam, choose the intended camera in Settings before starting.
Camera and network settings apply as soon as they are valid. Choosing a webcam
also opens a video-only local preview beside the picker. Choose **Stop Preview**,
leave the pane, or close the window to release the camera. Opening Settings or
restoring the saved choice keeps the camera off. **Start Camera** releases the
local preview and starts the stream. Camera Settings refreshes the list on open.
Use **Refresh Webcams** if a device is missing. Discovery and save failures offer
a retry. A failed save keeps the last saved settings and shows the pending
choice in the picker. For sound, turn on **Include microphone audio** in **Settings → Camera**,
choose **Allow Microphone** if needed, and select a microphone. Microphone audio
is off by default; permission grant, selection and reopening never start capture.
Denial leaves video-only use available by turning microphone audio off. Choose
**Start Camera** explicitly.

**Start Camera** applies any valid change that hasn't applied yet, then starts,
so a returning user goes live in one click. While Start is unavailable, a line
under the control bar names the step that blocks it, for example an invalid
port, with a link to the Settings pane that fixes it, and VoiceOver reads the
same reason as the button's hint. A stream problem appears on the stage with its
fix: **Allow Camera**, **Open Camera Settings**, **Try Again** or **Choose
Webcam…**, and a second action, when there is one, as a link under it.
Permission advice appears only while access is not allowed. Webcams and
microphones that are connected or removed show up in Settings without a refresh;
while the camera is live the lists wait until it stops. Results, and problems
that leave the stream running, show as one notice over the top of the picture,
or above the call page so the page's controls stay in reach, problems first,
with at most two actions, and × dismisses it. While a notice
shows, the **LIVE** and watching badges move to the stage's bottom corners. If
the helper stops, the app offers only **Quit Camstream Camera**; reopen it to
continue. The window opens at 1,120 × 600 pt and narrows to 680 × 476 pt, where
the stage and the control bar fit with the details panel closed. Opening the
panel in a narrower window widens the window to make room for it.

The menu-bar icon, its popover and menu, its tooltip and the window's status
line share one status summary: the camera stream, any share link (public or
tailnet, end time and viewers) and any open call (role, phase and local
camera/mic when known). The status line is the window's subtitle and says the
state in a few words, with the time while live or in a call, for example
**Live for 12:04 · 2 watching** or **In call for 4:12 · Guest connected**.
While live, the picture carries a **LIVE** badge with the same time, whose
help tag says what closing the window keeps running; while a link is shared, a
second badge says how many are watching. The icon is outlined while stopped,
filled while live, crossed out after a stream error and a phone during a call;
an active share link adds a link badge.

Click the icon for a popover with the status line, the same activity lines, a
16:9 preview while the camera is live (**Preview starting…** until the first
frame), any banner message with its first fix, the **Browser Tab Closed** prompt
after a call hosted in the browser ends, and the window's main action: **Start
Camera** or **Stop Camera**, **Show Call** during a call, or **Finish Setup**
while the welcome guide shows. The share and call actions follow, then
**Open Camstream Camera**, **Settings…** and **Quit**. The window and the popover
draw the same preview, which runs while either shows it, so the camera service
keeps one preview subscriber. Actions that need a sheet or a confirmation (**Start
Call…** while streaming, **Join Call…**, **End Call…**) close the popover and
continue in the window. Click the icon again, click elsewhere or press Escape to
close the popover; Return runs its main action.

Right-click or Control-click the icon for its menu, which offers Start/Stop
Camera, Copy Share Link and Stop Sharing while a link exists, **Start Call** and
**Join Call…**, or Copy Invitation and **End Call…** (**Leave Call…** for a
guest) during a call, plus Show Camstream Camera, Settings… and Quit. The app menus include About, Settings… (⌘,), Hide (⌘H), Close
Window (⌘W), Undo/Redo, Start/Stop Camera (⇧⌘S), connection-file export, the
**Call** menu (Start Call, Join Call…, Copy Invitation, End Call…), Minimize
(⌘M), Zoom and a Help link to this guide. A call shows on the main window's
stage, so there is no separate call view to switch to.

Closing the window leaves the menu-bar app, the camera stream and any share
running. During a call it asks first: a host chooses **End Call** or **Keep
Call**, a guest **Leave** or **Cancel**. Return and Escape keep the call. The
Dock entry and app menus also provide access to the controls. Quit waits for
helper-owned capture cleanup. Reopening starts stopped.

If the camera service stops, use **Reconnect Camera Service** in the window.
It becomes available after the previous service exits. The app gives an
unresponsive helper time to clean up, then terminates it if needed. Reconnecting
keeps applied settings, camera edits that haven't applied yet and unsaved Sharing
edits. An invitation opened
during the outage stays queued through sleep and resumes after reconnection.
Start the camera or create a new share link when you are ready. If the app reports that its bundled service needs
repair, follow the install guide linked in the message.

If the camera icon is missing, check **System Settings → Menu Bar → Allow in the
Menu Bar → Camstream Camera**. A crowded menu bar can also hide it behind a
MacBook notch. Temporarily hide another menu-bar item, hold **Command** and drag
the camera icon farther right, then restore the other item. The Dock entry and
**Camstream Camera** app menu remain available while the icon is hidden.
[Apple’s menu-bar rearrangement guide](https://support.apple.com/en-gb/guide/mac-help/mchlp1446/26/mac/26).

In **Settings → Network**, **Only this Mac** binds loopback for local testing. For a server on another
computer, choose **Private network** and enter this Mac’s reachable private IP or
hostname. The listener uses all IPv4 interfaces, with authenticated readers; use
a trusted LAN/VPN and keep the port off the public internet. Settings are locked
while capture is starting, live or stopping, and while a call uses the camera. Each Settings pane says why at the top, with **Stop Camera** while the
camera is on.

**Settings → Server** leads with a numbered server checklist. Step 1, **Export
Connection Files**, creates mode-0600 YAML and environment files while stopped or
live; it does not stop capture, change settings or rotate credentials. **Show
Files in Finder** reveals existing private files, including after relaunch,
without displaying the password in the app or clipboard. The remaining steps are
**Add Camera → Camstream Mac app** with both files on your server, then
**Continue → Check connection → Save camera → Watch now**, while the camera keeps
running. The checklist marks only what the app can see: an export since the
settings last changed and a running camera. Below it, **Copy Address** copies
the credential-free RTSP address; both access modes require reader credentials.
YAML-only import requires entering the private .env credentials.

In **Settings → Server**, enter the server URL and choose **Check
Now** or wait for the automatic check. The default is `http://127.0.0.1:8081/`
for a local development server. For a private deployment, use its Tailscale Serve
HTTPS URL. When the server responds, choose **Open in Browser** beside its status
or in the details panel's **Your server** section.
Clear the URL to stop automatic checks.
For startup YAML deployments, merge the camera/grant and supply environment values
separately. Export does not automatically pair with or restart a server.

The app identity is `com.goliatone.camstream.camera`. Settings and credentials
live in `~/Library/Application Support/camstream-camera-app`, separate from the
CLI and proof. Replacing the app preserves this directory and credentials;
there is no automatic import of prototype settings. Permission is independent of
Camstream Camera Proof. If denied, enable **Camstream Camera** in Privacy &
Security → Camera or Microphone. Follow any macOS **Quit & Reopen** prompt; if the app still
shows the old permission state, quit and reopen it before refreshing devices
and choosing Start explicitly. Changing permission never starts capture. A missing
saved microphone stays unavailable until it is reconnected or explicitly replaced;
duplicate display names have stable distinguishing suffixes. Browser mute changes
playback only. Local preview stays silent even when microphone audio is live.
Errors remain visible until an explicit successful action; polling cannot hide
capture failures. Unexpected helper exit requires quitting/reopening the app.

`build-app.py` shares the proof’s verified offline assembler and accepts the same
`--runtime-pack`, `--cache`, `--download`, `--output` and `--version` flags. The
app and DMG builders use the installed frontend dependencies to build and
validate the guest viewer in the bundle before signing. The bundle includes
the pinned runtime, sources and notices.
The local app is not a published release. Use the release packager below for a
versioned DMG. Earlier video-only Developer ID/notarized app, capture and replacement checks
passed on macOS 26.7.1. The runtime-3 development app passes local assembly,
154 native checks, permission denial/recovery, real mono Opus transport and
WebRTC browser delivery through the validation server. Ten-minute packet continuity
and native cleanup pass. Operator-confirmed audibility, physical A/V sync and final
signed delivery remain T04. Hosted download and oldest-OS validation remain separate gates.

Camera-free app state and transport checks:

```sh
bash scripts/test-camera-app.sh
```

The native tests use T03's shared audio JSON, fake permission/device providers,
and fixture helpers; none can activate a sensor. Set `CAMSTREAM_NATIVE_HELPER` to
a freshly built helper beside verified runtime tools to add read-only `config` /
`status` integration checks. `CameraAppTests/AudioUI/main.swift` is an isolated
SwiftUI composition for interactive review: it links only in-memory fixtures and
never launches a helper or calls the system permission provider. It is not a
production bundle or an end-to-end capture proof.

`python3 -m unittest discover -s macos -p 'test_native_permissions.py' -v`
checks production microphone usage text/entitlement selection through mocked
assembly, preserving the camera-only proof identity. Production builds select
`CameraApp/entitlements.plist`; no permission grant is requested by packaging.

### Window snapshots

The window redesign's visual QA draws the main window from fixtures, not from
screenshots of the running app:

```sh
bash scripts/snapshot-camera-app.sh <out-dir> [--appearance dark|light] [<state-id>…]
```

`CameraAppTests/Snapshots/main.swift` builds with the app's sources, as the
native tests do, and writes `<out-dir>/<state-id>.png` for each state of the
redesign's `qa/window.yaml`: 02a, 02b, 02d, 03b, 03c, 03d and 04, dark unless
`--appearance light`. Each state drives `CameraModel` over the in-memory
`SnapshotHelper` with the proposal's sample values: FaceTime HD Camera, macbook
at `rtsp://192.168.1.20:8554/macbook`, a server at `http://localhost:8081`, live
for 12:41, a link that 2 of 3 viewers watch and that ends in 47 minutes, and a
call of 8:12. The clock is fixed at 8:54 PM UTC and a drawn still picture stands
in for the preview. The window is built as `main.swift` builds it, at the
reference's size in points, with the details panel open or closed as the
reference draws it (closed in 02d and the 03 states), and its frame view, title
bar included, is drawn offscreen at 1x. The harness never starts the camera service, opens a capture
device, asks for a permission, loads the call page or needs Screen Recording
access, and two runs give identical PNGs on the same Mac.

A window draws as the person sees it only while it is key, so the harness shows
in the Dock and takes focus for the 20 seconds or so it runs. It stops with a
message if another app keeps taking focus. Glass can't draw offscreen, so it
hides the title bar's glass platters, whose items still draw, and the details
panel's glass, so the panel draws over the window's background. The call page is a
web page and draws black. The accent color, Increase Contrast and Reduce
Transparency settings change the renders, so compare runs made with the same
settings. Each run prints a note for what a render can't show as the reference
does, such as a window smaller than the content's minimum, which keeps the top
and cuts the bottom.

For a report, render into the scenario's current folder, then run webcap from
the `macos-redesign` folder of the window spec's support proposals:

```sh
cd .ctx/specs/macos-redesign-window/support/proposals/macos-redesign
bash ../../../../../../scripts/snapshot-camera-app.sh artifacts/window/current
webcap report scenario qa/window.yaml
```

The report of today's window, before the redesign, is in the spec's
`support/evidence/ui-qa/baseline/`.

<a id="conversations"></a>

### Calls

For a same-Mac development call, set `"loopback": true` in the private
`conversation-settings.json` in `~/Library/Application Support/camstream-camera-app`.
Use mode `0600` and restart the app after changing host settings. On the main
window's **Call** menu under the stage, choose **Start Call**. The call page takes the stage,
and the Mac enters the room with its camera and microphone off. **Settings → Calls →
Starting calls** chooses what **Start Call** does instead: **Start with camera
and mic off** (the default), **Check camera and mic before starting** or **Host
in your browser**. While it waits, the call area offers **Copy invitation**; the
app copies the link and the call page never sees it. **Copy Invitation** is also
in the details panel's **Call** section, the Call menu, the menu-bar menu and
the call's **More** menu. Open the link in Chrome on the same Mac. The page shows your preview with
**Microphone** and **Camera** toggles, which start on for a browser guest, and
one **Join** button. The line under **Join** says which inputs it will use.
Nothing is captured until you choose **Preview camera and mic** (or **Preview
camera**) or **Join**. Respond to any device permission prompts. The chips under
the preview choose the camera, the microphone and, where the browser can route
audio, the speaker. In Camstream, **Turn on camera and mic** in your own view
enables both inputs with one click. Respond to any macOS prompts.

In the call, the other person's video fills the window and your mirrored view
floats in a corner. Drag it, or focus it and use the arrow keys, to move it to
another corner. It can also swap with the other video, shrink to a **You** pill,
or be hidden from **More**. The dock holds **Microphone** and **Camera**, each
with a device menu, then **More** and **End** (host) or **Leave** (guest). A
host confirms **End call** or chooses **Keep call**, because End closes
the room for both people. The top bar shows the call time or status and, once
the other person joins, **Sound** for incoming audio. Controls fade after three
seconds without input and return on pointer movement, a tap, a key press or
focus. They stay up while a menu or popover is open or the pointer is over them.
Your view and the name tag sit clear of the dock while it shows; a press on
them finishes before they move. While an input is starting, the input controls
and device menus keep focus but wait for it. If one input fails, the call keeps the working input. The failed control is
marked and a popover explains the problem with **Try again** and **Choose
camera** or **Choose microphone**. Bars beside the other person's name show when
their microphone sends sound, and VoiceOver announces the first incoming audio.

A browser guest who finds the room full sees **Someone else is already in this
call**, and **Join** becomes **Try again**. Turning both toggles off
joins without devices. An ended, expired or invalid link says so, stops offering
Join and asks for a new invitation. A guest whose call ends is told to ask the
host for a new invitation. A browser guest who leaves can **Rejoin** while the
host keeps the call open. A host whose call stops starts a new one from the
notice over the stage with **Start New Call**. While hosting in the browser, the stage
shows the room state with **End Call**, and the details panel shows both people's
camera and mic with **Copy Invitation**. If the call
ends while the browser may still hold the camera and microphone, the window and
the menu-bar popover ask you to close the call tab; choose **Browser Tab Closed**
once it is closed. To test Chrome → Mac with a single camera and microphone, keep
the Mac inputs off. **End Call**, on the call page, on the stage while the page
isn't open and in the **Call** menu, ends the call for both people, and **Leave
Call** leaves a guest's seat; both ask first.

The camera streams or takes a call, not both. While the camera streams, **Start
Call** asks **Stop the stream and start a call?**: **Stop Stream** stops it and
then starts the call, **Cancel** keeps the stream. After the call the stream
stays off until you choose **Start Camera**. To join someone else's call,
open its `camstream://` link, or choose **Join…** in the **Call** menu under the
stage (or **Call → Join Call…**) and paste the invitation into the field, which names the server
that issued it. While streaming, that sheet's button reads **Stop Stream and
Join**. An invitation opened from a link while the camera streams opens the call
without stopping the stream; a notice above the call says the camera is
streaming to your server and offers **Stop Camera** to free it for the call.
After a stream stops or fails, call devices become available once the helper confirms
that capture was released. If that confirmation is missing, the call device action asks
the helper to confirm cleanup first and never stops a live stream. The stream error stays
on the stage until **Start Camera** succeeds or settings apply.

During startup the stage shows which call check is running. Call problems show
in the notice over the stage with their fixes. Free a conflicting port,
then choose **Try Again**. For a public link failure, check the tunnel or choose
**Test on This Mac** and open the resulting invitation in a browser on this Mac.
You can also start a local test from **Settings → Calls → Test on This Mac**. **Show Settings Folder**
opens the private settings for configuration failures. **Test Relay and Retry**
rechecks the configured TURN relay and retries the original start. **Open Install
Guide** points to app replacement when bundled call files are missing. **Copy
Diagnostics** copies the app version, reason and conflicting port when applicable.
A waiting host can choose **Check Connection** after correcting a public route
outage. Copying becomes available again once the check passes.

After **End**, guests opening the old invitation see **This call has ended**
during the 30-second grace period. The helper then frees the port if no
other room is active. While the listener is down, the public tunnel has no
local call page to serve.

The Join sheet keeps a pasted invitation only while it is open.
The call page reports its phase and local
camera/mic state through the trusted bridge as
`{"state":{"version":1,"room":…,"role":…,"phase":…,"camera":…,"microphone":…}}`
with optional device names. The app accepts it only from the main frame of the
open call after admission, shows an input as on only while the call holds the
device lease, and clears the state when the call closes. A refused device
request answers `busy` for a live stream and `unavailable` when cleanup is
unconfirmed. A browser-hosted room shows the owner's room phase with its inputs
marked unknown.

The loopback listener selects a fresh `127.0.0.1` port when it opens. For
native paste on the same Mac from a separate test helper, enable loopback and
add that exact origin to `trusted_origins`. For an HTTPS deployment, set
`ingress.mode` to `external_https`, `ingress.public_base_url` to the public
HTTPS origin and `ingress.guest_listen` to a dedicated loopback address and port.
Preserve the public Host in the reverse proxy and forward `/r/`,
`/conversation-assets/` and `/conversation-api/v1/` to that listener. Before
showing **Copy Invitation**, the app checks a unique response from its listener
through the configured public HTTPS route. This check uses no capture device or
guest grant. A Mac guest
adds the host's HTTPS origin to its own `trusted_origins`. TURN uses the
existing relay configuration with `credential_ref` set to `owner-relay` and
private mode-0600 `conversation-relay.json` for provider credentials.

For this development environment, use `https://camstream.getctx.com` with the
Mac app listener `127.0.0.1:18894`. The T06 harnesses use
`https://camstream-t06.getctx.com` at `127.0.0.1:18893`. Each hostname must
forward to its own loopback port with its own connector.

**Settings → Calls** shows the dedicated Mac connector status when enrolled.
**Start Call** starts that connector if necessary, then verifies the
guest URL. **Reconnect** restarts the enrolled job and rechecks an open room's
guest route. The job runs under the logged-in macOS user and stays available
when the app quits. End still frees the call listener after its grace period.

For another Mac, provision a dedicated Switchboard Cloudflare route first. Verify
its tunnel ID, public origin and loopback upstream together. Add a `connector`
object to private `conversation-settings.json` with `tunnel_id`, `public_origin`,
`upstream`, `metrics` and `cloudflared`. The origin and upstream must match the
existing `ingress` fields. Choose an unused IPv4 loopback metrics address such
as `127.0.0.1:18994`. Supply the absolute path to a trusted cloudflared with
`--token-file` support. The development test uses cloudflared `2026.11.0`.
Store the connector token for that exact tunnel in `conversation-connector.token`
in the private application support directory with mode `0600`. Use a dedicated
tunnel so the connector serves only this route. The app writes its own launchd
definition and starts it over HTTP/2. External proxy setups continue to work
with `connector` omitted.

Build from the current checkout and run the synthetic loopback proof:

```sh
./taskfile test:conversation
```

Set `CAMSTREAM_PROOF_CHROME` to an absolute Chrome executable path if Chrome is
installed elsewhere. The task prints the fresh app path and build ID, then runs
all four pairings against that bundle.

For a manual test, quit the previous app, open the bundle printed by
`test:conversation` or `mac:build`, and start a room. Before opening its invitation,
verify the running app and the origin the browser will use:

```sh
./taskfile verify:conversation-build "$app" https://calls.example.com
```

Set `app` to the printed `.app` path. Use only the origin, including the port for
`http://127.0.0.1` loopback calls. The command checks the running app's ID and
compares the served page and its JavaScript and CSS with the bundle. It can
ignore one recognized Cloudflare analytics beacon when the page's enforced
script policy blocks it. The app shows its ID under **About Camstream Camera**.
In an open browser tab, read the loaded page's ID in the developer console with
`document.querySelector('meta[name="camstream-build-id"]')?.content`.

### Camera sharing

Routine sharing is in the window, from **Share Link** under the stage and the
details panel's **Share link** section; the one-time setup is in **Settings →
Sharing**. Unlike camera settings, sharing settings apply only
when you choose **Save Sharing Settings**, because the relay credentials are
saved and tested as a set. Sharing requires a helper that advertises the sharing
capability. With an older helper the panel reports sharing as unavailable and
sends no sharing request.

Set up once:

1. **Guest page** lists only the guest access methods the helper registers.
   **Your HTTPS address** takes the HTTPS origin guests open, without a path,
   query or fragment. Route that origin through your own domain, TLS certificate
   and proxy to the loopback proxy target, `127.0.0.1:8890` by default
   (**Advanced → Proxy target**).
2. **Connection relay** defaults to Cloudflare TURN. Enter the **Key ID** and
   **API token** from the TURN key in your Cloudflare dashboard, choose **Save
   Sharing Settings**, then **Test Connection** until it reports **Relay ready**. Relay credentials are write-only: the app never shows a saved value,
   and a replacement needs both fields. **Advanced** offers self-hosted coturn
   (1–8 `turn:`/`turns:` URLs and the shared secret) or **No relay**.

The helper validates saved settings strictly. Errors show local guidance and
never helper text. Settings stay locked while a link exists.

For routine use, choose **Share Link** under the stage. It sets the link
lifetime (15 minutes, 1 hour by default, or 8 hours) and viewers at a time (1–3,
default 1). With the camera off its button reads **Start Camera and Create
Link**: the camera starts, the link is created once the stream is live, and the
link is copied. With the camera live, **Create Link** creates and copies it at
once. The panel's **Share link** section then reads **Active**, lists the
viewers watching against the limit and the time left, and marks the link as a
**Public link** or **Tailnet link**, video only, apart from the private stream;
anyone with the link can watch until it expires. If viewers can't reach the guest page, the section says so
and that Camstream checks again every few seconds; the helper re-checks the
HTTPS address on its own, so there is no separate check action. **Copy Link** asks
the helper for the link and writes it only to the clipboard; the app never shows
or stores it. **Stop Sharing** ends the link and every viewer's video without
confirmation and keeps the camera running. After a link ends, **Share Link**
always creates a new one. Stop Camera, Quit, host sleep, capture failure or
helper loss ends sharing. After wake or relaunch, use Share Link for a fresh link. Opening Sharing
settings never starts capture; only **Start Camera and Create Link** does, as its
label says. Sharing is video only, with one fixed quality profile and no
microphone, PIN or approval controls. While a link is active the menu-bar menu
shows its end time and viewer count with **Copy Share Link** and **Stop Sharing**,
and the window's status line and the picture's badge say how many watch it.

The sharing checks in the camera-free suite replay `data/api/sharing_examples.json`
and `macos/fixtures/sharing-ingress-modes.json` through in-memory fixtures and
`CameraAppTests/fake-sharing-helper.py`. They cover setup, relay test, share,
copy, stop, expiry, camera stop, sleep handling and helper loss without capture, network access or
a guest listener. The managed public/private fixture lets the managed-ingress
follow-up register its modes through the same setup contract. External HTTPS, relay
and physical sleep checks belong to the signed-candidate proof.

Run the combined local browser smoke with Chrome and `app` set to the bundle
path printed by `mac:build`. It
checks the packaged helper's capability, then plays synthetic video from
the Go owner session in the bundled guest page:

```sh
CAMSTREAM_TEST_SHARING_APP="$app" \
CAMSTREAM_TEST_SHARING_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
go test -race ./internal/maccamera -run '^TestNativeSharingGuestBundleChrome$' -count=1
```

## Minimum macOS validation

The runtime targets Apple Silicon/macOS 26.0. Testing on 26.7.1 does not certify
26.0. Use an Apple Silicon Mac capable of booting **26.0**, preferably a MacBook
with its built-in camera, and an operator who can answer macOS camera prompts.
A spare Mac or an independently bootable test volume avoids replacing the
working system. Confirm the exact OS version/build before testing; installer
availability and hardware compatibility must be checked first. Apple documents
[separate macOS volumes](https://support.apple.com/en-us/118282) and
[external startup disks](https://support.apple.com/en-gb/111336).

Test the exact signed candidate DMG and record its checksum. Cover normal browser
download/copy/Finder launch and Gatekeeper, stopped launch, permission denial and
recovery, real preview, authenticated local/private-network playback and invalid
reader rejection, status-menu controls, Stop/Quit and app/helper-loss cleanup.
Verify offline bundled-runtime use and settings/permission preservation across
replacement/rollback. Use a second LAN client to certify remote reachability;
connecting to the Mac's own LAN address proves only its local network path.
Record technical results and OS/artifact identifiers, not images or credentials.
A VM without a verified camera/permission path supplies only supplemental launch
coverage. Keep the release unpublished until the required hardware checks pass.

## Versioned releases

The camera DMG and Linux server archive use one explicit `MAJOR.MINOR.PATCH`
version. Runtime dependencies retain their independent versions and locked hashes.
No build command bumps a version, commits, creates a tag, pushes or publishes.

Build a local development DMG with the same prerequisites:

```sh
./taskfile mac:package
```

Each run creates a fresh directory under `dist/releases/camstream-camera-VERSION/`
and prints the full app and DMG paths. The release directory also contains
`release.json` and `SHA256SUMS`. To verify it again, pass the printed release
directory to `python3 macos/package-release.py --verify`. Pass an output directory
to `./taskfile mac:package` to place the versioned release there.
The DMG contains the app, an Applications shortcut and installation instructions;
its mounted volume shows the Optic icon compiled into the app. The app and its web
pages have different icons: the app uses the Optic lens, and the camera dashboard and
the shared-camera guest page use the Continuity camcorder with a white lens. The
versioned release workflow checks both generated icon sets before building the camera
DMG and server archive. To update
either artwork, install `librsvg` and run `python3 macos/app_icon.py` from the
repository root. The app and dashboard builds use the generated assets from the checkout.
The app includes every runtime tool, license/source archive, runtime provenance
and application/runtime version metadata. Settings are never packaged.

For external distribution, use a clean checkout, a **Developer ID Application**
identity in the build Mac's Keychain, and an existing `notarytool` Keychain profile:

```sh
python3 macos/package-release.py 0.1.0 \
  --sign-identity 'Developer ID Application: YOUR NAME (TEAMID)' \
  --notary-profile camstream-notary
python3 macos/package-release.py --verify dist/releases/camstream-camera-0.1.0-darwin-arm64 --require-notarized
```

Do not put certificate passwords, private keys or Apple account credentials in
arguments, Git or documentation. Provision the Keychain/profile separately.
An Apple Development certificate is not a Developer ID distribution identity.
The packager timestamps and signs nested code before the app, submits an app ZIP
for notarization, staples the app, then builds/signs/notarizes/staples the DMG.
Only Accepted submissions, successful ticket validation and Gatekeeper assessments
produce distribution output. This command uploads the app/DMG to Apple's notary
service; it does not publish a GitHub release. Development mode never uses these
credentials. See [Apple's notarization workflow](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

Checksums cover the final stapled DMG and release metadata. The metadata records
source commit/dirty state, application/runtime versions, target, notarization IDs
and every final app file's hash/mode. A successful signature does not prove camera
permission behavior: repeat native permission/menu/capture/cleanup validation on
the downloaded signed build and the minimum supported macOS before publication.
The initial target is Apple Silicon/macOS 26.0; local testing on a newer host does
not certify that minimum or Intel compatibility.

### One-time signing setup

1. In Xcode Settings → Accounts (or Apple Accounts), sign in and select the paid
   developer team. Open Manage Certificates, click **+**, and choose **Developer
   ID Application**. Use an existing valid identity if already installed. Apple
   requires the Account Holder role to create this certificate; if the option is
   unavailable, check the selected team/role. This is different from Apple
   Development, Apple Distribution and Developer ID Installer.
2. In Terminal, run `security find-identity -v -p codesigning`. Confirm an entry
   named `Developer ID Application: NAME (TEAMID)` appears. That complete display
   name is the packager's `--sign-identity`; the private key stays in Keychain.
3. In [Apple Account](https://account.apple.com), open Sign-In and Security →
   App-Specific Passwords and generate one labeled **Camstream notarization**.
   This requires two-factor authentication. Keep it private.
4. Find the paid team's Team ID in the developer account's Membership details.
   Store the notarization credentials locally (replace the two placeholders):

   ```sh
   xcrun notarytool store-credentials "camstream-notary" --apple-id "YOUR_APPLE_ID" --team-id "YOUR_TEAM_ID"
   ```

   Paste the app-specific password at the secure prompt. Do not add `--password`
   or put the password in shell history, Git or chat. The command validates the
   credentials and stores them in Keychain under the profile name.
5. Verify access with `xcrun notarytool history --keychain-profile camstream-notary`.
   An empty successful history is fine. Only the certificate display name and
   profile name are needed by the release build.

References: [Apple certificate creation](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/),
[Xcode certificate manager](https://help.apple.com/xcode/mac/current/en.lproj/dev154b28f09.html),
[app-specific passwords](https://support.apple.com/en-us/102654), and
[notarytool Keychain credentials](https://developer.apple.com/documentation/technotes/tn3147-migrating-to-the-latest-notarization-tool).

### Shared camera/server CI

The release repository is `goliatone/go-cam-stream`. The versioned
`.github/workflows/release-artifacts.yml` runs on GitHub-hosted `macos-26` and
`ubuntu-24.04-arm`. The runtime URL defaults to `macos/runtime.lock.json`; an
optional HTTPS mirror override must still match its pinned SHA-256. Runtime
versions are hosted separately from app versions.
[Runtime-1](https://github.com/goliatone/go-cam-stream/releases/tag/camera-runtime-1)
is published for the historical signed 0.1.0/0.1.1 builds; its anonymous download
passes the pinned hash and inventory checks. [Runtime-2](https://github.com/goliatone/go-cam-stream/releases/tag/camera-runtime-2)
is published for historical preview-enabled builds.
[Runtime-3](https://github.com/goliatone/go-cam-stream/releases/tag/camera-runtime-3)
provides the historical audio-capable archive. The current lock selects runtime
6 for exact video identity and capture-format normalization. Host the reviewed
archive at its locked URL before tagging the app release.
For each new runtime, prepare a draft, review archive/checksums/provenance and
explicitly authorize publication before expecting anonymous downloads to work.

Use `./taskfile release patch` (or `minor` / `major`) from a clean, reviewed
`main` checkout. It bumps the checked-in `.version`, generates/commits the
changelog and atomically pushes the branch plus annotated version tag. Preview
with `./taskfile release patch --dry-run`; see the [release guide](../README.md#release).
The new `vMAJOR.MINOR.PATCH` tag starts the release workflow automatically.
CI requires the committed `.version` to match the tag; runtime-only tags such as
`camera-runtime-2` do not trigger it. The workflow runs tests, builds the signed and
notarized camera DMG plus Linux server, and creates an unpublished draft. It then
waits at **release-publish** for one approval from `goliatone`.

Before approving, download and validate the draft, including camera permission,
preview and cleanup on the supported macOS targets. Approving **release-publish**
publishes that draft publicly. It rechecks the tag's commit and the draft's asset
IDs, sizes and digests; changed assets or a moved tag fail publication. Reject or
leave the approval pending to keep the release unpublished. The workflow never
creates tags or replaces existing releases/assets.

Environment configuration:

| Environment | Allowed refs | Required reviewer |
| --- | --- | --- |
| `camera-build` | `main` branch | None |
| `camera-release` | `v*` tags only | None |
| `release-draft` | `v*` tags only | None |
| `release-publish` | `v*` tags only | `goliatone` (self-review allowed) |

Tag pushes now authorize use of the signing credentials. Limit who can push
release tags accordingly. Keep `CAMERA_SIGN_IDENTITY`, `CAMERA_TEAM_ID` and
`CAMERA_NOTARY_PROFILE` as `camera-release` environment variables. The hosted
runner imports the certificate into a private temporary Keychain and creates the
notarization profile there; it does not reuse the local Mac's Keychain. An
always-run cleanup removes the temporary Keychain and certificate. Signing
secrets are scoped to the credential setup step.

Manual dispatch remains available for development builds from `main`, with
`distribution=false` and `create_draft=false`. A manual signed dispatch requires
an existing matching version tag and can create a draft, but never selects the
publication job. Neither build starts a camera. Commit/push these workflow changes
before creating the first tag that should use this flow; existing tags/runs are
not upgraded retroactively.

#### Provision hosted signing secrets once

1. Open **Keychain Access → login → My Certificates**. Expand
   **Developer ID Application: Emiliano Burgos (ZY627Q5M24)** and confirm its private
   key is underneath. Select the identity, choose **File → Export Items**, and
   save as **Personal Information Exchange (.p12)** outside the repository.
   Set an export password and handle any macOS authorization prompt yourself.
   A `.cer` file alone does not include the required private key.
2. Have an Apple app-specific password available for the notarization account.
   The local `camstream-notary` profile cannot be copied to GitHub by name alone;
   the hosted runner needs its own credentials. Never put them in chat or Git.
3. Run this locally in Terminal, substituting the exported file path:

   ```sh
   python3 macos/provision-release-secrets.py --certificate "$HOME/Desktop/camstream-signing.p12"
   ```

   The helper checks signing tag restrictions and the publication review gate, securely prompts for the export
   password and Apple app-specific password, and sends values through stdin to
   `gh secret set`. It creates `CAMERA_CERTIFICATE_P12_BASE64`,
   `CAMERA_CERTIFICATE_PASSWORD`, `CAMERA_APPLE_ID`, and `CAMERA_APP_PASSWORD` in
   `camera-release`. Secret values never appear in arguments or output. Keep the
   exported `.p12` private and outside the checkout; the helper does not delete it.
4. Verify names only:

   ```sh
   gh secret list --repo goliatone/go-cam-stream --env camera-release
   ```

For a manual signed draft of an existing version tag (substitute its version):

```sh
gh workflow run release-artifacts.yml --repo goliatone/go-cam-stream \
  --ref vMAJOR.MINOR.PATCH -f version=MAJOR.MINOR.PATCH -F distribution=true -F create_draft=true
```

Normal new releases need only the tag push, followed by **release-publish** review
in GitHub Actions. Do not also manually dispatch the same version: draft creation
refuses an existing release instead of overwriting assets. Both build jobs must
pass before a draft is created; a failed build never reaches publication review.
Download drafts while signed into GitHub.

Migration: `v0.1.2` remains the historical failed candidate and `v0.1.3` retains its
original draft-only workflow. This setup change does not approve or publish either
release. Existing release validation and minimum-OS requirements still apply.

References: [GitHub macOS certificate setup](https://docs.github.com/en/actions/how-tos/deploy/deploy-to-third-party-platforms/sign-xcode-applications),
[environment protection](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).

### Install, update and rollback

For a signed release, download its camera DMG, open it and drag **Camstream Camera**
to **Applications**. Eject the disk and open the app from Applications. Allow camera
access, then explicitly choose Start Camera. Offline copying of that same
stapled app/DMG needs no development tools or dependency downloads.

Quit before updating. Replace the complete app with the new version, then reopen;
do not merge bundle contents or run two copies. Roll back by quitting and replacing
it with the prior supported version. Both preserve settings/credentials in
`~/Library/Application Support/camstream-camera-app`. Removing the app also leaves
those settings intact. There is no automatic update, login agent or automatic
capture. Do not change Gatekeeper policy to validate a development artifact.

## Permission and lifecycle proof

This is the small permission/lifetime harness retained for isolated permission and helper-lifetime checks. It is a local development artifact, not an installable release.
It consumes the prepared runtime pack pinned in `runtime.lock.json`.

On the tested Apple Silicon/macOS 26 build host:

```sh
python3 macos/build-proof.py
# Or supply the exact locked archive from offline storage:
python3 macos/build-proof.py --runtime-pack /path/to/camera-runtime-1-darwin-arm64-macos26.0.tar.gz
```

Open `dist/Camstream Camera Proof.app` in **Finder**. Request Permission, then
Start. It selects the built-in webcam, publishes video only on
`rtsp://localhost:18554/macbook`, and shows actual producer frame progress.
Launch always starts stopped. Stop cancels a pending Start as well as active capture; closing the window preserves
the app; Quit waits for helper cleanup. Denial requires changing this app's
Camera permission in System Settings and relaunching. Never substitute a
Terminal-launched FFmpeg capture for this permission check.

After settings have been saved once, **Probe Denial** is available only when
AVFoundation reports denied access. This test-only action attempts the bundled
capture path directly: expect `capture_stopped` / `capture_failed`, zero frames,
and cleanup of the temporary RTSP listener. It checks OS enforcement beyond the
normal Start button's permission guard. Re-enable permission and relaunch to
verify recovery. An ad-hoc rebuild can request permission again despite keeping
the bundle identifier. The production app preserves its camera grant across the
locally validated Developer ID 0.1.0 → 0.1.1 update and rollback on macOS 26.7.1.

The proof identity is `com.goliatone.camstream.camera.proof`. Its private settings
and sanitized `proof.jsonl` are under
`~/Library/Application Support/camstream-camera-native-proof`. Credentials and
connection exports are mode 0600; they are not packaged in the app or logged.
The production CLI's settings and port are separate.

The builder verifies the archive against the repository lock, checks its complete
file inventory/target, copies runtime, sources and notices, builds Swift/Go, and
signs the nested bundle. FFmpeg statically includes its non-system dependencies;
only Apple system libraries/frameworks remain dynamically linked.
It refuses an existing output. Use `--output PATH.app` for another build.
All app runtime lookup is bundle-relative with no PATH fallback or downloads.
Ordinary app builds are offline by default and never rebuild dependencies. The
cache is `.cache/camera-runtime/packs`; `--cache DIR` or `--runtime-pack FILE`
supports preseeded storage. `--download` permits fetching only a URL recorded in
the reviewed lock. The current lock controls the exact pack and any approved download URL.
Supply the exact pack from the current lock or preseed the cache. For a new
runtime, anonymous download and hosted tag builds become available once the
matching archive is published or an approved mirror supplies it.

**Signing boundary:** proof/development builds use ad-hoc hardened signatures,
including FFmpeg. Static non-system dependencies remove the T04 dylib Team ID
problem. The separate release packager signs nested code with Developer ID and
notarizes/staples both app and DMG. Local signed permission, real capture,
Stop/Quit/crash cleanup and update/rollback checks pass on macOS 26.7.1. No system
security setting or Gatekeeper policy is changed. Hosted download and minimum
macOS 26.0 validation remain pending; Intel is not certified.

## Building a dependency pack

Prerequisites: Apple Silicon Mac, Xcode tools/SDK and Python 3.10+.
Go is needed for app/CLI builds, not the dependency build. No Homebrew binaries,
libraries, pkg-config, autoconf or automake are selected from the host. The build
bootstraps the pinned pkgconf source and uses a system-only PATH and private prefix.

```sh
# Download exact locked inputs if missing, then build from a fresh work directory.
python3 macos/build-runtime.py --work /private/tmp/camera-runtime-build
# Offline build: preseed every filename in runtime.lock.json sources first.
python3 macos/build-runtime.py --offline --cache /path/to/cache --work /private/tmp/camera-runtime-offline
```

The source cache is `CACHE/sources`. A wrong checksum is an error, never silently
replaced. The builder compiles FFmpeg 9.0.2 and pinned x264 with a fixed reduced
feature set, pinned static libopus 1.6.1 and static libraries, and copies the exact
official MediaMTX 1.21.3 arm64 release. The ordered FFmpeg patches provide exact
camera and microphone identity, device discovery and a bounded audio FIFO.
Their SHA-256 values are recipe inputs. The builder verifies each patch and
applies it to pristine source with zero fuzz. Its capability gate requires
AVFoundation, libx264, H.264/Opus decode, libopus encode, camera and microphone
UID options, ffprobe,
RTSP/TCP and preview/null-sink support. Lavfi/testsrc2 and concat are retained for
camera-free validation and private-input reader probes. Upstream-selected RTSP
dependencies are recorded in BUILDINFO; this is not a general FFmpeg distribution.

`--candidate` requires the lock-pinned proof BUILDINFO digest, identical target,
source pins, configure options and ordered patches, plus every candidate tool hash.
Promotion preserves the verified tool code and applies pack signatures; the original
candidate provenance is included. The normal source-build path remains available.
Neither mode activates sensors: built-in smoke checks use lavfi synthetic video.

The resulting archive and candidate `.record.json` go into `CACHE/packs` by
default. Review the candidate hash into `runtime.lock.json` → `packs.darwin-arm64`
after validating it. The builder does not change the lock, publish an asset or
guess a release URL. A dependency/recipe change requires a rebuilt pack and new
approved archive hash; a cached pack with a different recipe/target is rejected.
Choose a new runtime ID for a distributed dependency revision. App versions and
runtime IDs remain independent.

Pack layout: `tools/`, `licenses/`, `sources/`, `recipe/`, `BUILDINFO.json` and
`MANIFEST.json`. It includes the exact FFmpeg/x264/Opus/pkgconf source archives, both patches,
modified-source notices, build scripts, configuration, provenance, dependency
inspection and upstream licenses. Tools include ffmpeg, ffprobe and MediaMTX.
FFmpeg/libx264 use GPL-2.0-or-later; Opus is BSD-3-Clause; MediaMTX is MIT; pkgconf
is an ISC build tool. Keep the accompanying sources/notices with distributed assets.
See [FFmpeg's upstream license guidance](https://ffmpeg.org/legal.html) and the
pack's license texts. Fixed inputs do not promise byte-identical output across
different SDKs/compiler versions; exact prepared archive hashes select artifacts.

Camera-free pack boundary checks:

```sh
python3 -m unittest discover -s macos -p 'test_*.py' -v
```

## Native/helper contract v1

Launch `Contents/Helpers/camstream-camera app-session --dir PRIVATE_DIRECTORY`
with inherited stdin/stdout pipes. Keep the stdin writer alive for the entire
app session; close unused pipe ends in the parent. Do not detach CLI `start`.
Use one reader to continuously drain stdout and correlate replies by `id`.
Stderr and process exit are startup/transport failures, not protocol messages.

Requests/replies are UTF-8 JSON objects separated by newlines. Each request has
`version: 1`, a unique caller-assigned `id` (1–64 alphanumeric, `_` or `-`, first
character alphanumeric) and `method`. Only `configure` accepts `config`.
Unknown fields/methods/versions, invalid config and extra JSON values are rejected.
Send one request at a time; there is no replay cache or retry deduplication.
Maximum request line is less than 16 KiB; queue capacity is eight. Oversized input,
queue overflow, EOF/read failure, signal or output failure ends the session.

```json
{"version":1,"id":"start-1","method":"start"}
{"version":1,"id":"start-1","result":{"state":"starting"}}
```

| Method | Result / behavior |
| --- | --- |
| `devices` | Array of `{index,name}` video devices; no screen/audio entries. Native shell obtains permission first. |
| `audio_devices` | Array of `{id,name}` microphones from metadata-only discovery; requires the patched runtime. |
| `config` | Non-secret `{device,listen,host,port,path,width,height,fps,audio_enabled,audio_device_id}`. Missing audio fields mean false/unset. |
| `configure` | Requires the complete `config` object with those fields; uses the existing configure service, preserves credentials and returns resolved settings. Refused during capture. |
| `start` | Acknowledges `starting`; poll `status` for actual readiness. Refuses an existing owned or external capture. |
| `status` | `{state,url?,frames?,audio:{enabled,state,packets}}`; URL never contains credentials. Audio-on `streaming` requires video frames and actual audio packets. |
| `stop` | Cancels and reaps capture owned by this session, then replies `stopped`. Does not stop another CLI owner's capture. |
| `export` | Recreates private connection files while stopped or live, preserving capture and credentials; returns `{configuration,environment}` file paths, never their contents. |
| `quit` | Same owned cleanup as stop, replies, then exits. Closing stdin may end the session before the queued reply. The Mac app waits for both helper exit and call media teardown before completing Quit. |

On open, the helper emits `{"version":1,"event":"ready","result":{"protocol":1,"preview":1,"audio":1}}`.
Unexpected capture exit emits `capture_stopped` with `state: stopped` and an
optional classified error. No automatic restart. A second session using the same
state directory emits `session_error` / `busy` and exits without disturbing the
owner. The session lock lasts until owned cleanup finishes.

The owner-only `conversation_status` reports `browser_capture_pending`. A browser handoff is single-use, and the browser acknowledges release after its tracks and pending device requests have stopped. The app keeps polling while AppKit waits for Quit.

Helpers advertising `guest_admission: 1` accept a scoped `guest_token` with `conversation_open_link`. If the response is lost, `conversation_leave` can use the same `invitation_url` and `guest_token` to release the seat. After a failed Leave with a known admission, the replacement helper can also accept a `guest_departure` object containing the original `page_url` and `token`. Both recovery paths check the saved trusted origins. A legacy room host can still accept an Open without the client-supplied token.

Errors are `{code,message}` with fixed messages: `invalid_request`, `busy`,
`not_configured`, `configuration_failed`, `device_unavailable`, `capture_failed`,
`status_unavailable`, `export_failed`. Malformed requests receive no echoed ID.
Raw FFmpeg/MediaMTX/config errors and reader secrets never cross this protocol.
Camera permission status remains native AVFoundation state; `capture_failed`
alone does not diagnose permission denial. The UI must combine these signals.
Status reads the supervisor snapshot; an immediate poll after `start` can still
be `stopped` before its control socket exists. Keep the acknowledged starting
state until the supervisor responds or `capture_stopped` arrives. There is no
unsolicited streaming event; poll status to observe progress.

EOF cancels in-flight operations and owned capture. The app-session process owns
the existing supervisor's lifetime pipe; killing either the native app or its
app-session helper closes that chain and the supervisor reaps the producer, audio observer, preview decoder and server.
This does not promise cleanup after SIGKILL of the supervisor itself or a frozen
OS. Closing the setup window must leave the app and its pipe alive.

Camera-free native ordering check (uses a temporary executable):

```sh
proof_check_dir=$(mktemp -d)
xcrun swiftc macos/CameraProof/StartIntent.swift macos/CameraProofTests/main.swift -o "$proof_check_dir/start-intent-tests"
"$proof_check_dir/start-intent-tests"
rm -rf "$proof_check_dir"
```

Focused Go checks (leave `CAMSTREAM_CAMERA_BUNDLE` unset for camera-free tests):

```sh
go test -race ./internal/maccamera ./internal/cameracli ./cmd/camstream-camera
go vet ./internal/maccamera ./internal/cameracli ./cmd/camstream-camera
golangci-lint run ./internal/maccamera/... ./internal/cameracli/... ./cmd/camstream-camera/...
```

Native hardware evidence is recorded in the macos-camera ctx spec. The proof
has no preview or recording.

## Optional microphone backend (audio feature v1)

The T03 backend and T05 native controls implement audio feature v1. T04 development
assembly, real microphone transport/browser delivery, continuity and cleanup pass;
operator-confirmed audibility, physical sync and signed identity validation remain
pending. No app starts capture at
launch, Save, discovery or export. A saved opt-in requires a fresh explicit Start.

`audio_enabled` defaults to false. `audio_device_id` is the exact opaque macOS UID,
not a device label or index. Preserve case, spaces and colons; IDs must be valid
UTF-8, 1–1024 bytes, with no control characters. Audio-off may retain a valid saved
ID but never looks it up, requests audio capability or launches an audio observer.
Duplicate/prefix labels are valid; duplicate IDs fail discovery. Missing/replaced
IDs fail before capture; the patched runtime binds the exact ID again at input
creation, so enumeration-to-open removal cannot select a replacement.

CLI examples (the final command explicitly enables capture):

```sh
camstream-camera audio-devices
camstream-camera configure --device 'MacBook Pro Camera' --audio-enabled --audio-device-id 'EXACT_UID_FROM_DISCOVERY'
camstream-camera start
# In another terminal, or use Ctrl-C in the owner:
camstream-camera stop
```

Pass the existing video/network options when configuring: CLI flags start from
safe defaults, rather than merging omitted fields with saved settings. The same
Configure command/service backs the native helper and CLI. Audio-on needs the
complete verified runtime-3 tools, including ffprobe. It publishes H.264 and mono
48 kHz/64 kbit/s Opus with 20 ms packets from the same capture process. Audio-off
retains `video:none` and `-an`. There is no fallback, automatic restart or recording.

Discovery has a 20-second limit and a 128 KiB complete version-1 JSON payload
limit (also enforced after re-encoding for the helper envelope). The pinned enumeration exit code is 251; malformed, oversized, incomplete,
wrong-version or duplicate-ID inventories fail as a whole. Full IDs appear only
in private settings and explicit discovery/config replies, not failure messages.

The ready event adds `audio:1` without changing protocol 1: the existing Swift
transport reads ready fields additively. The native shell explicitly defaults absent config
fields in Codable and gates audio controls/requests on this capability. Older helpers
omit it and reject unknown audio config fields, even when false; use the legacy
request shape for audio-off or require a matching helper. Shared, synthetic-only
examples are in [fixtures/audio-protocol.json](fixtures/audio-protocol.json).
T05 keeps microphone identity byte-exact in selection keys and config equality,
including Unicode strings that Swift otherwise considers canonically equal.

`audio.state` is `disabled`, `waiting`, `live`, `stopping`, `stopped` (enabled but
inactive), or `failed`. Packets count actual increasing-timestamp Opus packets,
not amplitude: silence is live audio. Video frames alone cannot produce audio-on
`streaming`. The first audio deadline is 20 seconds from Start (passed into the
worker); each subsequent audio packet resets a five-second gap timer. The
supervisor owns a bounded, authenticated loopback ffprobe reader. Its input file is
0600 under the private runtime directory; no password is in argv or diagnostics.
Malformed observer output, observer exit, missing audio, a gap or producer failure
ends the whole session. Each child gets at most three seconds before kill/reap;
Stop confirms cleanup within the existing 12-second limit. Packet metadata is
bounded in memory; no audio samples or images are saved. Native preview stays
silent and independent of the audio watchdog.

Audio errors are fixed `{code,message}` values: `audio_selection_invalid`,
`audio_device_unavailable`, `audio_discovery_failed`, `audio_runtime_unsupported`,
`audio_startup_timeout`, `audio_stalled`, `audio_observer_failed` and
`audio_capture_failed`. The worker sends only an allowlisted code over a private
result pipe; raw runtime errors are discarded. `capture_stopped` includes the
failure and stopped/failed audio state. Within that app session, subsequent status
replies retain the failure until explicit Stop, successful Configure or a new
Start. Stop waits for and discards the old run's result before acknowledging, so a
late failure cannot overwrite a newer session. A fresh helper starts stopped.
Permission-required/denied labels come from native AVFoundation state; a
backend capture error alone cannot establish that permission was denied.

The exported server profile has `audio: true` only for an enabled configuration.
Reimport/reload that profile through the existing server configuration path, then
explicitly unmute the browser. Export does not update a running server, and browser
mute changes playback only. Development delivery passes; operator-confirmed
audibility, physical sync and signed identity validation remain T04.

To update an existing server, stop capture only to change and save microphone
settings. Export connection files before or after restarting capture. Use a server build with the `rtsp` provider; older
Merge the exported camera and its grant into
the existing YAML, replacing `REPLACE_WITH_YOUR_SERVE_LOGIN` with the existing
authorized operator. Supply the exported `MAC_CAMERA_USERNAME` and
`MAC_CAMERA_PASSWORD` through the service's private environment file. Preserve
other cameras, grants and secrets. Ensure `limits.max_sources` covers the resulting
catalog and the configured backend port pools still cover those limits.

Run `camstream config validate --config /path/to/config.yaml` before the controlled
server restart. Validation checks configuration without connecting to the camera;
it does not prove credential correctness or delivery. Start the Mac app explicitly,
select its camera in the browser and choose **Unmute**. A previously imported
`audio: false` profile remains video-only until it is updated and the server reloads.

### Downgrading to a video-only helper

Old helpers strictly reject the new JSON keys. Stop capture, quit the app, then
use the new helper's `export-legacy --dir PRIVATE_DIRECTORY`. It writes a separate
0600 `camera-legacy.json` with the original eight video/network fields; it preserves
current settings and credentials and refuses an active supervisor lock. While
stopped, back up `camera.json` privately and replace it with that generated file
before installing/launching the old bundle. Keep `credentials.json` unchanged.
If the saved webcam uses a persistent ID, the export resolves it to a name the
older helper can select. Choose a uniquely named webcam before exporting if
the older runtime would see several matches.
Use the old app's Export action to regenerate a video-only server profile and
reload it; do not reuse an earlier `audio: true` export. Restore the private backup
only after returning to the matching audio-capable helper. No migration occurs
silently on launch.

Synthetic service checks with a verified pack (no sensors):

```sh
CAMSTREAM_AUDIO_RUNTIME='/absolute/path/to/runtime/tools' go test ./internal/maccamera -run '^TestAudioActualRuntime(RTCP)?$' -v
```

The RTCP test sends continuous Opus RTP with a backward sender-report clock
correction. The A/V control probe reproduces the PTS jump, and the production
audio verifier must keep advancing and then detect a stall when RTP stops.
The camera release workflow runs this test against the pinned pack.

## Local preview protocol v1

The native setup preview attaches only after Start Camera has produced streaming
frames. `ready.result.preview: 1` advertises support; old CLI/proof operations keep
protocol version 1. Control remains NDJSON. No frame bytes or credentials enter it.

- `preview_attach` (no config): only the owning streaming app session may attach.
  Result: `{version:1,socket:"/tmp/camstream-camera-UID-HASH/preview-GENERATION.sock",generation:"16-hex-digits"}`.
  Only one subscription is admitted. Startup, duplicate attach and unavailable
  transport return fixed `preview_unavailable`; capture remains unchanged.
- `preview_detach` requires `preview_generation` matching the attach result.
  Detach is idempotent; an old generation cannot stop a newer subscription. A
  stopped session needs no cleanup. Existing methods reject this extra field.

The socket is mode 0600 in the existing owner-only short runtime directory (the
Application Support path can exceed Darwin's Unix socket limit). It accepts one
connection within five seconds and removes its socket name after accept. The app
sends no bytes; EOF or any client input ends the subscription. The supervisor owns
the decoder, private input file and cancellation. Private concat input carries
RTSP credentials; arguments carry only its path. No additional TCP listener or
anonymous reader permission is introduced.

Each frame is a 48-byte header followed by packed BGRA8 pixels (opaque alpha,
8 bits per channel, top row first). All header integers are unsigned big-endian:

| Offset | Bytes | Meaning |
| --- | --- | --- |
| 0 | 4 | ASCII `CSPR` |
| 4 | 2 | Version 1 |
| 6 | 2 | Header length 48 |
| 8 | 8 | Generation, equal to the attach result interpreted as hex |
| 16 | 8 | Increasing sequence, starting at 1 |
| 24 | 8 | Decoder delivery timestamp, Unix milliseconds |
| 32 | 4 | Width, 1–640 |
| 36 | 4 | Height, 1–360 |
| 40 | 4 | Stride, exactly width × 4 |
| 44 | 4 | Payload bytes, exactly stride × height, at most 921600 |

Frames preserve the configured aspect ratio within 640×360 and run at up to
15 fps. Consumers must validate the header before allocating the payload, read
complete frames across arbitrary socket chunks and reject stale generations,
non-increasing sequences and malformed/truncated frames. The shared fixture is
`internal/maccamera/testdata/preview-frame-v1.json` (synthetic pixels only).
The producer retains one newest pending frame. A two-second blocked socket write,
eight-second first-frame timeout or five-second decoder stall ends preview.
Normal capture Stop, Quit and app/helper owner loss reap preview too. Decoder
failure alone never stops the camera; retry explicitly attaches a new generation.

Camera-free actual-runtime checks use a verified tools directory:

```sh
CAMSTREAM_PREVIEW_RUNTIME='/path/to/verified/runtime/tools' python3 -m unittest discover -s macos -p test_preview_runtime.py -v
CAMSTREAM_PREVIEW_RUNTIME='/path/to/verified/runtime/tools' go test -race ./internal/maccamera -run TestPreview
```

These checks publish synthetic video on a temporary loopback RTSP listener and
retain no images. They do not activate a webcam or certify the native UI.

### Using the live preview

After you choose **Start Camera**, the camera stage displays
an aspect-fit, unmirrored view of the published stream. Choosing a webcam in
Camera settings opens a separate local preview. In private-network mode,
**Start Camera** makes the authenticated stream available to configured readers.

Closing, minimizing, fully covering the window, or switching to the Call view
pauses preview processing while streaming continues. Returning to the visible
camera stage reconnects. Stop clears the preview; Quit stops all capture. If preview
fails, **Retry Preview** reconnects without restarting an otherwise healthy stream.
A stale image is cleared after five seconds. Local preview does not establish
that a remote Camstream server can reach this Mac.

Runtime-2 adds bounded raw BGRA output for preview (up to 640×360 at 15 fps).
Runtime-3 preserves those preview components and adds the verified Opus/UID/FIFO
runtime. The pack alone does not add microphone configuration, supervision or UI.
T03/T05 now supply those source changes and production permission metadata. The
older runtime-check development assembly remains camera-only. The T04 local app
includes microphone permissions and passes real transport/browser delivery;
operator-confirmed audibility, physical sync and signed identity validation remain
pending. Earlier
video-only artifacts do not establish optional-audio delivery.

For video-only browser onboarding, keep capture running and export or reveal both
connection files in **Settings → Server**. In the native development viewer, choose
Add Camera → Camstream Mac app and import those files. Review the endpoint, then
choose Check connection, Save camera and Watch now. YAML alone requires entering
credentials. Exported access grants are ignored; the saved camera belongs to the
signed-in creator.

`localhost` means the server's machine. Same-Mac development uses IPv4 loopback;
a Linux/container/remote host needs a reachable companion address and its Private
network setting. Imported hosts are never silently rewritten. The selected numeric
address stays fixed after testing and saving. Only trusted operators/upstreams
should be configured: go2rtc redirects are trusted, not contained by admission.
