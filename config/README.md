# Startup configuration

`Load(ctx, path)` reads an explicit YAML file through go-config with defaults and
strict field decoding. URI/expression/environment expansion and input logging
are disabled. `Prepare(ctx, raw, DefaultProviders()...)` validates options, catalog,
identities, supported profiles and grants, returning typed provider configs.
Neither step resolves credentials, creates runtime directories or dials media.
The example includes RTSP room cameras, a Pi bridge and a two-profile IP camera.
Replace its reserved addresses, origin and exact Serve logins before composing
an installation. An empty catalog is valid.

The default server and offline CLI register the RTSP provider. Explicit
`Prepare`/controller injection uses the supplied provider list. Custom
decoders perform no I/O and return immutable typed config and a canonical,
credential-free endpoint. Provider strategies honor context.

The RTSP decoder accepts `host`, optional `port` (default 554), optional paired
`username_ref`/`password_ref`, and required `profiles`. Each profile has `id`,
`path`, optional `name` (defaults to ID), raw non-secret `query`, and `audio`
(defaults false). Both references must be absent for anonymous access or valid
`env://NAME` references for authentication. Explicit zero/null ports, empty/null
references, unknown fields and invalid profiles fail offline validation. Paths
are decoded absolute paths; queries preserve their raw encoding. See the
[RTSP strategy](../pkg/camstream/strategies/rtsp/README.md) for syntax and limits.

Aliases of the same endpoint use the same physical ID. Different endpoints must
not reuse that ID; normalized endpoint duplicates cannot claim different devices.
DNS aliases are not resolved. Omitted camera `streams` selects all supported
profiles. Grants always list explicit profiles;
view, diagnose and reconnect are separate permissions. Unknown principals/scopes
are denied, and logins are exact and case-sensitive. There are no wildcard grants.

`ServiceOptions()` and `BackendConfig(verifyBoundary)` map a single capacity owner
into both layers. Private ports must cover two per concurrent source plus one per
viewer; media ports cover one per viewer. Ranges must be disjoint and exclude the
loopback application listener. Limits, observation and cleanup windows are checked
together. `operation_timeout` bounds status, diagnose and reconnect; the public
service bounds negotiation and close with its own configured deadlines. These are
operation limits, never active viewing TTLs. Defaults are not validated Pi capacity.

The [composition root](../internal/app/README.md) supplies the verified containment
boundary, installation lock and runtime lifecycle. Configuration cannot enable
exec sources or provide a successful verifier. The default host requires the
verified dedicated Linux init-container or native systemd boundary described in
the installation guide.
The configured runtime directory owns controller metadata and a `workers/`
subdirectory; preserve its installation identity across controlled restarts.
Startup configuration is immutable for a controller lifetime. Parser/provider
errors expose fixed classified messages only.

Run offline validation with:

```sh
go run ./cmd/camstream config validate --config config/config.example.yaml
```

Configuration tests: `go test ./config`.

## Camera movement

Enable pan and tilt for each verified ONVIF camera under `camera_movement`.
The C260 uses port `2020` and its local Tapo Camera Account. Camstream reuses
the RTSP camera's saved credentials or configured credential references.

```yaml
camera_movement:
  - camera_id: indoor-tapo
    driver: onvif
    address: 192.168.1.50
    port: 2020
    operators: [owner@example.com]
    invert_pan: true
```

For a camera added in the browser, open its live view and use the `camera`
value in the page URL as `camera_id`. Use the camera's private IPv4 or IPv6
address for `address`. For startup-configured RTSP cameras, set `host` to the
same address. A camera address change requires updating the movement pin.
The listed operators also need permission to watch the camera. Local
`camstream-dev` uses `local-developer`.

Use `invert_pan: true` when left and right are reversed in the live view.
The tested C260 hardware 1.0 with firmware 1.1.18 used this setting.

If the camera did not confirm Stop, the movement arrows become unavailable.
An authorized operator can open **Settings → Pan and tilt** and check the
configured connection. Recovery requires the original device and control
profile to confirm Stop. For a dashboard-managed camera, changing the pinned
playback address or port clears the prior device association and its separate
control sign-in. Check movement again for the new destination.

Validate the YAML and restart Camstream. Open the camera's live view and use
the four arrows on the video. If the camera is shared by several viewers,
its movement affects their framing too. Share links provide playback access.

## Mixed setup

Start from [config.example.yaml](config.example.yaml). The smaller
[deployment example](../deploy/config.example.yaml) keeps the existing two-source,
four-viewer ceiling with two RTSP cameras. Replace all reserved
addresses and obtain exact paths/profiles from each device; examples are not
vendor compatibility claims. Keep H.264 video and `audio: false` initially.

1. Set a unique camera `id` and stable `physical_id`. Repeated aliases of one
   endpoint must share its physical ID. Profiles share a one-source device budget;
   close all viewers before switching to a different source/profile. One NVR or
   bridge host/port is one device here; separate channels are not independent budgets.
2. Enter a bare `host`, optional port and decoded absolute profile `path`. Put
   the original encoded query in `query`, without `?`. For example `/cam one`
   becomes `/cam%20one` on the wire; entering `/cam%20one` means a literal percent
   sign and becomes `/cam%2520one`. Never put passwords/tokens in paths/queries or
   supply a whole RTSP URL, `#` options, exec source or alternate transport.
3. Omit both references for anonymous RTSP, or configure both environment
   references and supply their values through the service's private environment.
   Validation checks reference syntax, not values or camera connectivity.
4. Select profiles with `streams` (omission selects all); grant each exact
   camera/profile to each Serve login. Operator diagnose/reconnect rights are
   separate from view rights. A viewer granted only `sub` cannot view `main`.
5. Run `camstream config validate --config /etc/camstream/config.yaml` before a
   controlled restart. `limits.max_sources` must cover every distinct configured
   selected source, including inactive profiles; equivalent aliases count once.
   Do not copy larger development limits into a deployment without checking its
   process/media port budgets and resource envelope.
6. Restart the owning service after config or credential changes; there is no
   live reload. Follow the [installation guide](../docs/GUIDE_INSTALLATION.md)
   for native/Compose stop ordering and private ingress. Open separate viewer
   pages for concurrent cameras; each page has one player.

Use `camstream list --origin https://YOUR-HOST.ts.net` to check visible grants,
then select the camera/profile in the viewer. `status` and `diagnose` expose
classified state only. After repairing a failed source, an authorized operator
runs the following command; a viewer retry alone cannot clear a source fault:

```sh
camstream reconnect --origin https://YOUR-HOST.ts.net --camera driveway --stream sub
```

That command uses the development example's `driveway/sub` IDs. The smaller
deployment example uses `room2/default`.

| Symptom | Check |
| --- | --- |
| Offline `invalid_argument` | Unknown keys, zero port, incomplete references, duplicate identity, undeclared selection/grants or source capacity. |
| `camera_unreachable` | The server’s video worker could not connect to the camera. Check the address, port and routing from the server. On macOS, check Local Network for the app that launched Camstream. For `dev:serve`, Terminal.app is a useful comparison because macOS grants its child processes local network access automatically. |
| `authentication_failed` | Verify the camera’s local RTSP account. Camera apps can use a separate account for their own live view. |
| `source_unavailable` | Check TCP RTSP enablement, exact path/query, credentials and upstream health. The server has insufficient evidence to identify the specific cause. Repair first, then operator reconnect. |
| `camera_busy` | Another distinct profile of the same physical camera remains active. Close its viewers; aliases cannot bypass the budget. |
| Signaling/unsupported media | Use an H.264 profile. Audio is opt-in and must negotiate a supported codec; there is no transcoding. H.265/MJPEG support is not established. |
| Video starts then stalls | Upstream/network health; bounded source faults latch. Inspect classified diagnostics and perform an authorized reconnect after repair. |
| Unauthorized camera/profile | Exact Serve login, configured `streams` and explicit grants. Do not add wildcard grants or bypass identity. |

The controlled fixture establishes RTSP media and host behavior, not support for
every IP camera or Pi model. Exact-device playback and
representative Pi capacity remain separate hardware gates.

## Managed camera state

The `management` startup settings define `enabled` (default false), `principals`,
optional `destination_cidrs` and an absolute `state_dir`. Enabled management needs
at least one exact principal. It grants no access to existing cameras. CIDRs extend
initial-address admission; unspecified, multicast and link-local addresses remain
forbidden. Stock go2rtc redirects are trusted; these settings are not an egress
sandbox. Saved numeric pins stay fixed across DNS changes and reconnects.

Private state uses a versioned envelope, exclusive installation-bound directory
lock, 0700 directory and 0600 regular files. Use a canonical path with no symlink
components, outside worker generation directories; the parent must already exist.
The state is plaintext and contains credentials. Mount it persistently and protect
backups equally. File/directory sync and atomic same-directory rename are required;
readable bytes alone never establish successful persistence. Corrupt, incompatible
or differently owned state fails closed. Disabling management must retain loaded
cameras and creator grants. With no `state_dir`, the host uses
`<backend.runtime_dir>/managed-state`, alongside `workers`. Existing read-only
installations without state create no store until management is enabled. An
explicit state directory must be outside `workers`; its parent must exist.


Managers with view access can remove YAML cameras from the dashboard.
The catalog remembers these removals by camera ID in private state, across
restarts. Startup applies them before checking catalog conflicts and source
limits. YAML remains under operator control. Re-adding the entry requires a
new camera ID and matching grant and movement references.

```yaml
management:
  enabled: true
  principals: [operator@example.com]
  state_dir: /var/lib/camstream/cameras
```

Only these principals can add cameras. Each addition grants its creator view,
diagnose and reconnect access; enabling management grants no existing-camera
access. Remove management permission without removing the state directory to keep
saved playback. Never remove a store to work around a startup validation error.

## Camera sharing origin and relay

Sharing starts disabled. Use a dedicated HTTPS origin with a trusted TLS certificate.
Forward `/s/`, `/share-api/v1/shares/` and `/share-assets/` to the configured
loopback guest listener. Preserve the public Host and the browser's Origin.
The Mac helper verifies the route through the HTTPS endpoint before issuing a
link. Keep operator APIs, RTSP, and MediaMTX signaling and control private.

Configure TURN separately from HTTPS ingress. For Cloudflare TURN, use the host
account's key ID and API token. For coturn, configure its TURN URLs and matching
shared secret. Keep the long-lived credentials in private host storage. The
helper issues temporary credentials after guest admission.

## Camstream clips

Clips are off by default. Enable them and assign exact Serve logins in the
startup configuration. `camera_id` can name a YAML camera or a saved managed
camera. Each account also needs view access to the relevant streams.

```yaml
clips_enabled: true
clip_access:
  - camera_id: room1
    capture: [operator@example.test]
    replay: [operator@example.test, viewer@example.test]
```

Capture and replay grants are independent. The camera ID is in the
authenticated `/api/cameras` catalog.

The pinned ingest worker records H.264 with compatible AAC from the selected
source when available. Clips last at most 60 seconds and occupy at most 64 MiB
each. Camstream allows two concurrent captures and one per ingest source. Files
expire after seven days. The installation reserves up to 512 MiB and 256 clips,
including active captures, and refuses new captures when the budget is full.

Camstream stores the clips and their durable index in
`<backend.runtime_dir>/clips`. For the shipped configuration this is
`/var/lib/camstream/runtime/clips`. systemd's `StateDirectory=camstream` and
the Compose writable `/var/lib/camstream` mount cover this path. Run both under
the same service UID and GID and run only one instance at a time. The clip
directory is mode 0700 and its files are mode 0600. Keep the directory on a
filesystem that provides file and directory sync and atomic rename.

Stop Camstream before taking a backup. Back up the entire clip directory with
its installation marker, index and media, and protect the backup as camera
footage. Restore it with the same installation ID, UID, GID and private modes
while the service is stopped. On startup Camstream verifies the index and
removes incomplete or uncommitted media that it owns. If clip storage cannot
open, live playback stays available and capture requests report a storage error.

## Tapo camera recordings

Camera archives are off by default. The verified Tapo adapter supports C260
hardware 1.0 with firmware `1.2.3 Build 260805 Rel.20715n` and initialized
microSD storage. Enable Third-Party Compatibility in the owner's Tapo app
for the local vendor session. The host uses the owner password only on the
configured LAN camera. Keep that password in a service environment secret.

Configure the absolute path to a Python 3.11+ environment containing
`pytapo==3.4.43` and to an FFmpeg build with `libx264`. Install FFprobe beside
FFmpeg. `identity` is the lowercase SHA-256 hex digest of the camera's
lowercase MAC address without separators. Obtain the MAC address from device
info in the Tapo app. The `camera_id`, `physical_id`, private IPv4 address and
`stream_id` must describe the same configured source, including for a managed
camera. Reserve the address on the LAN to keep the binding stable.

```yaml
device_recordings:
  python: /opt/camstream/tapo-venv/bin/python
  ffmpeg: /usr/bin/ffmpeg
  tapo:
    - camera_id: room1
      physical_id: rtsp-room-001
      stream_id: default
      address: 192.168.1.42
      identity: '<64-character SHA-256 digest>'
      owner_password_ref: env://TAPO_C260_OWNER_PASSWORD
      replay: [viewer@example.test]
```

The adapter reads the archive index and exports recordings in segments of up
to 60 seconds. Camstream transcodes supported video to H.264 MP4 for browser
replay. Media is temporary and independent of the Camstream clip library.
List and replay require the explicit archive grant and view access to the
bound stream. These operations use the camera's read-only LAN interface.

## C260 speaker

`talkback` provisions an optional C260 speaker candidate. The pinned go2rtc
worker uses the private LAN media port 8800. The `python` interpreter must
have `pytapo==3.4.43` to verify hardware 1.0 and firmware 1.2.3 Build 260805
Rel.20715n. The TP-Link owner password stays in the service environment.
Use the same camera ID, physical ID and private address as the configured
playback source. The identity digest uses the same format as the archive.

```yaml
talkback:
  python: /opt/camstream/tapo-venv/bin/python
  tapo:
    - camera_id: room1
      physical_id: rtsp-room-001
      stream_id: default
      address: 192.168.1.42
      identity: '<64-character SHA-256 digest>'
      owner_password_ref: env://TAPO_C260_OWNER_PASSWORD
      talk: [operator@example.test]
```

After provisioning, a manager checks the candidate, sends a short test signal
and confirms it before saving. Speaker verification is private state under
`backend.runtime_dir/speaker-settings`. A speaker grant also requires view
access to the bound stream. Playback and sharing stay receive-only.

### Tapo C260 privacy mode

`device_privacy` provisions verified local privacy control over TCP 443. Use
the same pinned device address, identity digest, camera and stream IDs, owner
password reference, and Python dependency as the corresponding C260 speaker
or archive binding. The camera account continues to handle RTSP playback.

```yaml
device_privacy:
  python: /opt/camstream/tapo-venv/bin/python
  tapo:
    - camera_id: room1
      stream_id: default
      physical_id: rtsp-room-001
      address: 192.168.1.42
      identity: '<64-character SHA-256 digest>'
      owner_password_ref: env://TAPO_C260_OWNER_PASSWORD
```

Configure a manager with view access to the bound profile. For a managed camera
the manager must be its owner. The service initially fences the configured
camera and its aliases until the camera answers an authenticated privacy read.
Camstream stores the latest operation under `backend.runtime_dir/device-privacy`.
It polls ten seconds after each probe ends, with up to twelve seconds for a
probe. A verified off observation expires after 23 seconds. On an
inconclusive or expired read, Camstream blocks and drains live work.
