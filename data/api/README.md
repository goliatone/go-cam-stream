# Shared application contracts (v1)

`contracts.go` and `validation.go` define the reference application's HTTP/CLI payloads; `frontend/src/services/contracts.ts` defines their TypeScript counterparts. JSON uses snake_case. `examples.json` supplies representative inputs for an empty catalog, two cameras, video-only media, offline/unknown observations, denied access, negotiation and operator operations. Its abbreviated SDP and CSRF strings are shape fixtures, not playable/valid credentials.

The reusable library lives in `pkg/camstream`. It does not import this application package, go-admin, Fiber or a media backend. Provider config, source values, SourceKey, physical-device identity, worker handles and secret references do not appear in these wire types. No routes, camera strategy, controller or streaming backend are implemented here.

## HTTP surface

Paths are relative to the configured Tailscale Serve HTTPS origin. The same origin is used by browsers and the CLI. Authentication precedes all application routes, including CSRF bootstrap; static/probe exceptions are explicitly host-owned. Request bodies use `application/json`, reject unknown fields and have a bounded size. The host takes camera/stream/session IDs from the route, never authority from JSON.

| Method/path | Input | Success | Permission |
| --- | --- | --- | --- |
| GET `/api/csrf` | none | 200 `CSRFResponse` | authenticated principal |
| GET `/api/cameras` | none | 200 `CameraList` | filtered viewer catalog |
| GET `/api/cameras/:camera_id` | none | 200 `CameraDetail` | viewer |
| GET `/api/cameras/:camera_id/status` | none | 200 `CameraStatus` | viewer |
| GET `/api/cameras/:camera_id/streams` | none | 200 `StreamList` | viewer |
| GET `/api/cameras/:camera_id/streams/:stream_id/status` | none | 200 `StreamStatus` | viewer |
| POST `/api/cameras/:camera_id/streams/:stream_id/sessions` | `CreateSessionRequest` | 201 `Session` | viewer + CSRF |
| DELETE `/api/playback/sessions/:session_id` | none | 204 only after confirmed cleanup | session owner or operator + CSRF |
| POST `/api/cameras/:camera_id/diagnose` | `DiagnoseRequest` | 200 `DiagnoseResponse` | operator + CSRF |
| POST `/api/cameras/:camera_id/streams/:stream_id/reconnect` | none; `StreamRef` identifies route parameters | 200 `ReconnectResponse` | operator + CSRF |
| POST `/api/cameras/:camera_id/move` | `MoveRequest` with direction `up`, `down`, `left` or `right` | 204 after the movement and stop are acknowledged | camera movement operator + viewer + CSRF |

Camera summaries include `can_move` for viewers with separate movement permission
on an enabled camera. `can_configure_movement` reports eligibility for movement Settings
and remains available to authorized operators during Stop recovery.
The `camera.move.v1` command controls the physical camera
independently of the selected profile. Clients submit one short move at a time
and leave retries to the viewer.

### Camstream clips

Clip support is opt-in per installation. Stream summaries expose
`can_capture_clips` and `can_replay_clips` for the current principal. Each
requires view access to the stream and its own camera grant.

| Method and path under `/api/cameras/:camera_id` | Body or result |
| --- | --- |
| POST `/streams/:stream_id/clip-captures` | `StartClipRequest` → `ClipCapture` |
| GET `/clip-captures/:capture_id` | `ClipCapture`, capture owner only |
| POST `/clip-captures/:capture_id/stop` | Empty body → `ClipCapture`, capture owner only |
| GET `/clips` | `ClipList`, filtered by the caller's replay grant and stream access |
| GET or HEAD `/clips/:clip_id/media` | Authenticated `video/mp4`, with single byte ranges |

Start includes the catalog `runtime_epoch`, a fresh 32-character hexadecimal
`operation_key` and `seconds` from 1 through 60. Wait for live playback before
starting. The original request can resolve a lost reply with the same key and
body within the runtime. Captures are `recording`, `stopping`, `saved` or
`failed`. Poll the capture after Stop or the deadline until it settles. A saved
capture returns `clip_id` and a failed capture returns a safe `error_code`.
Clip capture IDs and saved clip IDs are opaque. Terminal captures stay readable
to their owner for one hour in the same runtime. Both POSTs require CSRF.

Saved clips have `origin: "camstream"`, a stream ID, start and expiration times,
and exact bytes. Clients request media through the same-origin route above.
Every request, including HEAD and range reads, checks playback authority again.
Media responses carry `Cache-Control: private, no-store` and can end early on
privacy activation, removal or revocation. An active or interrupted capture
never appears in the list. A clip can outlive the live viewer and the process
only once its file and index are committed.

### Camera-stored recordings

The host can register a verified camera archive. `can_replay_device_recordings`
is present on the camera for a caller with an independent archive grant and
view access to its bound stream.

| Method and path under `/api/cameras/:camera_id` | Result |
| --- | --- |
| GET `/device-recordings?from=…&to=…&cursor=…` | `DeviceRecordingList` with up to 50 entries, newest first |
| GET or HEAD `/device-recordings/:recording_id/media` | Authenticated `video/mp4`, with single byte ranges |

`from` and `to` are RFC3339 timestamps. The interval includes its start, ends
before `to` and is limited to 24 hours. The list filters by recording start
time. Omit `cursor` on the first page and preserve the interval when passing
`next_cursor` to continue after the last returned segment. The cursor is
scoped to the viewer, camera and interval. An expired cursor returns
`invalid_argument`. Request the first page again to refresh. The legacy
`offset` and `next_offset` fields remain available for existing clients.
Each entry has `origin: "camera"`, an opaque `id`, `camera_id`,
`started_at` and `ended_at`. IDs have a ten-minute lifetime and can expire
earlier under catalog traffic. Relist to refresh an expired ID. Missing device
storage can return `storage_unavailable`. Media and list responses are private
and uncacheable. Media access is checked on each request and is canceled on
device removal or access revocation.

### Device privacy

A verified, locally provisioned C260 exposes the current privacy phase in its
camera summary as `privacy` (`off`, `on`, `pending` or `unknown`). Aliases show
the same phase. `can_configure_privacy` identifies the authorized settings
owner of the bound camera.

- `GET /api/cameras/:camera_id/settings/privacy` reads the phase, revisions,
  and the latest operation owned by the caller.
- `PUT /api/cameras/:camera_id/settings/privacy` requires CSRF and
  `runtime_epoch`, `operation_key`, `catalog_revision`, `expected_revision`,
  and a boolean `enabled`. Use the revisions returned by GET. The API
  journals intent and drains Camstream media before dispatching the camera
  write. It reports an authoritative result as `applied` or `not_applied`.

An unresolved write leaves the gate fenced. GET reports the latest receipt
while background readback resolves it. Retrying the original request for the
retained operation returns its receipt without issuing another device write.
This works across service restart. Start any subsequent deliberate write with
fresh revisions and a new operation key. After confirmed privacy off, clients
can request new playback and talk sessions.

### Camera talkback

These routes share the authenticated camera API and its CSRF policy. Speaker
setup requires camera management scope. A talk session requires its own grant
and view access to the bound stream. The camera summary includes `can_talk` for
the authorized caller after setup is enabled and `can_configure_speaker` for
managers allowed to configure a provisioned speaker.

| Method and path under `/api/cameras/:camera_id` | Request and result |
| --- | --- |
| GET `/settings/speaker` | Read `SpeakerSettings`. |
| POST `/settings/speaker/drafts` | Send `CreateSpeakerDraftRequest` with the current catalog revision. Return `SpeakerDraft`. |
| POST `/settings/speaker/drafts/:draft_id/check` | Send `SpeakerDraftAction`. Verify the device identity and sign-in. |
| POST `/settings/speaker/drafts/:draft_id/verify` | Send the draft revision and `confirmed: true` to play the short test signal. |
| POST `/settings/speaker/drafts/:draft_id/save` | Send the tested draft revision and `confirmed: true` after listening. Return `SpeakerSettings`. |
| DELETE `/settings/speaker/drafts/:draft_id` | Send the draft revision and cancel. Return 204. |
| POST `/settings/speaker/disable` | Send the catalog and current speaker settings revisions, then drain the speaker. Return `SpeakerSettings`. |
| POST `/talk-sessions` | Send `StartTalkRequest` with the runtime epoch, operation key, and complete audio offer. Return `TalkSession`. |
| POST `/talk-sessions/:session_id/keepalive` | Renew an owned session with an empty body. Return `TalkLease`. |
| DELETE `/talk-sessions/:session_id` | End the owned session with an empty body. Return 204 after worker cleanup. |

The SDP offer has one send-only audio section with payload 8 for PCMA/8000.
Start with the same operation key and offer to recover an interrupted response.
Renew every two seconds. The five-second lease cannot exceed the original
30-second hard deadline. The server owns cleanup after expiry or revocation.

Reconnect targets the canonical source selected by the route and reports all affected aliases. No redundant camera/stream IDs are accepted in its body. Diagnose without `stream_id` covers the authorized camera's configured streams and returns capabilities plus sanitized source/backend/media checks. Checks distinguish passed, failed and unknown; dispatch success does not establish a passing diagnosis. Operator requests map to `camera.diagnose.v1` and `camera.reconnect.v1` service-backed commands in T06; no handlers are implemented in T02. Read requests use focused services. The CLI uses these exact payloads through Serve and has no direct-backend fallback.

A camera's `availability` summarizes the profiles the principal may view, from the service's latest background observations: `playing` when any plays, then `failed` (including a latched source fault), `offline`, `reconnecting` or `connecting` when any is; `idle` when all are idle; otherwise `unknown`, including an observation too old to trust. Listing performs no backend I/O and does not wait for a busy source. `idle` means no session or upstream, not that the camera can play.

Success collections are `[]`, never `null`. `viewers: null` and `observed_at: null` mean unknown; observed zero is distinct. Status errors use the safe `ErrorBody`, not raw backend text. Unknown/denied resources must not reveal catalog or session ownership; T07 must normalize those responses consistently. Unauthenticated or invalid-principal requests return 403 without a login redirect. Errors use `ErrorResponse` and `ErrorStatus`; a canceled transport may have no response at all. Cleanup failure returns `cleanup_incomplete` (503), retains reservations and is never a successful 204. A repeat DELETE is successful only when no owned resources remain; process-local bookkeeping alone cannot establish that.

## Web app routes

`web_routes.json` lists the web app's addresses and `web_routes.go` embeds it.
The Go web handler (`data.Web`) and the frontend router read the same table,
so neither can add an address the other does not know.

| Name | Path |
| --- | --- |
| `live` | `/live` |
| `wall` | `/live/wall` |
| `cameras` | `/cameras` |
| `camera` | `/cameras/{camera_id}` |
| `camera_connection` | `/cameras/{camera_id}/connection` |
| `camera_pan_tilt` | `/cameras/{camera_id}/pan-tilt` |
| `camera_patrol` | `/cameras/{camera_id}/patrol` |

`data.Web` answers GET and HEAD at `/` and at each address with the embedded
`index.html` and the same headers: `no-store`, `nosniff`, `no-referrer` and
the viewer's policy. Other methods get 405 with `Allow: GET, HEAD`, as at `/`.
`api.AppRoute` matches `r.URL.EscapedPath()` segment by segment, and
`{camera_id}` accepts any value `config.ValidID` accepts. It never reads the
catalog, so the answer is the same whether the camera exists or the requester
may see it; the page resolves the ID against the requester's catalog. A
trailing slash, an extra segment, an encoded slash or percent sign and every
other path reach the next handler as before. The app replaces `/` with
`/live` in the browser, keeping the query, so saved `/?camera=&stream=` links
keep working.

`data.Web` refuses to start with a table that fails `api.ValidateWebRoutes`.
Names are unique snake_case words. Paths are lowercase kebab-case literals
with at most one `{camera_id}` after a literal first segment, end without a
slash and never start with a segment another handler owns: `api`, `admin`,
`assets`, `s`, `share-api`, `share-assets`, `r`, `conversation-api`,
`conversation-assets`, `healthz` or `readyz`. No address may match two
routes. Each web-redesign phase adds its addresses to the table.

## Negotiation and lifecycle

MVP uses one complete SDP offer/answer exchange per session, with ICE gathering complete before POST. Offer type is `offer`, answer type `answer`, playback protocol `webrtc`. Audio/video media in viewer offers uses `recvonly`; the T03 backend parses and rejects malformed/non-viewer SDP before allocating workers. The request envelope limits SDP to 64 KiB; the backend validates the actual SDP. No trickle-ICE or WebSocket signaling endpoint is required by the proven path. Media candidates may contain approved reachable media addresses; no camera credentials, upstream URLs or management listeners may escape in SDP.

The trusted service creates a unique `SessionID` and reserves capacity before `Backend.CreateSession`; that same ID remains usable for cleanup even if creation fails or the request is canceled. Backend duplicates reuse the same result or return conflict; changed source/offer under one ID conflicts. Every new HTTP create is a new logical session: clients must not automatically retry an uncertain POST. Canceled HTTP creation triggers bounded cleanup through the assigned ID; uncertain cleanup retains capacity. Retry after a known failure follows the service admission policy and cannot reset a latched source fault.

The initial session normally reports `connecting`; an SDP answer does not establish live media. Backend observations establish state and resource presence; browser peer state provides presentation feedback. Sessions have no fixed viewing TTL or foreground heartbeat. CSRF token expiration affects subsequent writes, not ongoing playback. Only explicit operator reset may clear a source fault after owned cleanup. A reset result lists affected camera/stream aliases and closed application session IDs.

## Serve identity and package-managed CSRF

The host accepts `Tailscale-User-Login` only on its trusted Serve ingress. Require one nonempty well-formed value; decode RFC2047 Q-encoded values with Go's MIME header decoder when present, then compare the exact login to the startup allowlist. Do not lowercase or substitute display names. Missing, duplicate, malformed and unknown principals are denied; tagged/headless devices have no implicit bypass. The installation has an operator-configured stable ID; principal/session ownership remains application-internal. [Tailscale's identity-header documentation](https://tailscale.com/docs/features/tailscale-serve#identity-headers) describes encoding, tagged-device limitations and the localhost trust boundary. Host-local administrators/services are trusted; a header alone cannot prove Serve provenance on a public listener.

Selected public APIs:

- go-admin `admin.Authenticator`, `HandlerAuthenticator` and `Authorizer` allow the host-owned Serve adapter; no password account database or go-auth login flow is required.
- go-auth `middleware/csrf.New(Config)` and `csrf.RegisterRoutes(router, RouteConfig{Path: "/api/csrf"})` provide token generation, verification and bootstrap. Run authenticated-principal middleware first. Set `TokenLookup` to `header:X-CSRF-Token`, an explicit expiration (initially 30 minutes), and safe methods GET/HEAD/OPTIONS. TRACE is not enabled.
- Use stateless mode with a single middleware instance/key per application runtime. Its `SessionKeyResolver` returns the hex SHA-256 of `installationID + "\x00" + authenticatedPrincipal`; fail authentication before reaching CSRF if either identity is absent. This fixed-format binding avoids exposing login names and the package token's colon-delimited payload constraint. The package owns token signing/validation; this is only identity binding, not a second CSRF implementation.
- The package generates a cryptographic key if none is supplied; constructing its middleware once shares that key across routes. Restart invalidates old tokens, so clients bootstrap again. No cookie, session store or custom token generator is required for this selected flow.
- GET bootstrap returns `token`, `field_name`, `header_name` with no-store headers. Browser and CLI send the returned token in the configured header on every unsafe request. They must not log/cache token bodies. Map package validation failures to the safe `csrf_invalid` envelope; obtain a fresh token rather than silently repeating mutations.
- Enforce the configured browser Origin and reject cross-origin writes; CLI requests may omit Origin but still require trusted identity and a valid token. Do not enable cross-origin credential access or an anonymous development bypass.

T02 verifies public API compilation and a synthetic authenticated GET/POST flow, valid/missing/invalid/principal-mismatched tokens and lack of a cookie requirement. Real Serve boundary, allowlist, origin and session-ownership tests remain T07. Earlier planning assumed a bootstrap cookie; the verified stateless public API supersedes that assumption, with the same identity and CSRF requirements.

## Dependency and executable pins

`go.mod`/`go.sum` pin published modules, with no local replacements/workspace. go-admin and quickstart use coordinated `v0.145.1`; other selected public modules are go-command `v0.27.1`, go-config `v0.15.1`, go-secrets `v0.2.0`, go-errors `v0.12.0`, go-logger `v0.10.1`, go-auth `v0.45.7`, and go-router `v0.65.0`. Module toolchain remains Go `1.27.4`. `internal/dependencies/contracts_test.go` verifies host dependency seams without installing a host; the generic library imports only go-errors beyond the standard library.

The selected host dependency graph requires CGO: `go-repository-bun v0.16.2` references `go-sqlite3` types unavailable with `CGO_ENABLED=0`. Linux arm64 tests pass with Go 1.27.4 and GCC 12.2 in Debian bookworm. Build the host with CGO enabled on the target architecture or a compatible cross toolchain; validate the packaged libc/runtime in T09. Pure-Go core/API consumption remains supported. No dependency patch or local replacement is required.

`../runtime/go2rtc.lock.json` pins the exact stock Linux arm64 runtime proven by T15. It is deployment metadata, not a browser payload or Go module dependency. This slice installs no executable and implements no worker launcher. T03 consumes the pin for the adapter; T09 packages/verifies it. Native systemd and target-Pi acceptance remain T09/T10 gates.

## Verification

Run `GOWORK=off go test ./...` and the repository lint command. For external consumer and frontend verification, install TypeScript `5.9.3` in a temporary tools directory, then run:

```sh
python3 data/api/check_contracts.py --tsc /absolute/path/to/typescript/bin/tsc
```

The checker publishes only a synthetic local module version to a temporary file proxy, compiles/runs the external typed provider/config/encoder and alternate backend fixture without `replace` or `go.work`, checks the core import boundary, and compiles all JSON examples against the TypeScript contracts. It publishes nothing remotely and creates no persistent nested module. Runtime/backend conformance, concurrency and actual media tests remain T03/T05; a fake consumer is not evidence of those implementations.

## T07 transport implementation

The [controller and CLI](../../internal/app/README.md) implement these routes with
loopback peer verification, exact Serve identity/Host/Origin checks and package
CSRF. The minimal go-admin module exposes the same diagnose/reconnect handlers at
`/admin/api/camera/cameras/:camera_id/diagnose` and
`/admin/api/camera/cameras/:camera_id/streams/:stream_id/reconnect`.
`/healthz` and `/readyz` are loopback-only GET probes; API health is authenticated.
T09 mounts the embedded frontend and exact manifest-listed assets inside the same
authenticated ingress; unknown paths return 404 without SPA fallback. Controlled Linux media and a
synthetic Serve HTTPS proxy verify the integration; actual Tailnet/deployment and
hardware/browser acceptance remain later tasks.

## Camera-management contracts

`management.go`, `management_errors.go` and `management_examples.json` define
onboarding contracts. They do not enable management or install routes. The same
fixtures are decoded strictly in Go and compiled against the TypeScript types by
`python3 data/api/check_management_contracts.py --tsc frontend/node_modules/.bin/tsc`.
The import fixture matches the Mac exporter; its all-zero password is synthetic.

| Method/path | Input | Success | Permission |
| --- | --- | --- | --- |
| GET `/api/camera-summaries` | none | 200 `CameraSummaryList` | manager, visible cameras only |
| GET `/api/capabilities` | none | 200 `Capabilities` | admitted principal |
| POST `/api/camera-drafts` | `CreateDraftRequest` | 201 `DraftReview` | manager |
| POST `/api/camera-drafts/credentials` | `CredentialDraftRequest` | 200 `DraftReview` | manager who owns the saved camera |
| POST `/api/camera-drafts/import` | multipart fields `yaml`, optional `env`, `operation_key`, `runtime_epoch` | 201 `DraftReview` | manager |
| GET `/api/camera-drafts/:id` | none | 200 `DraftReview` | owning manager |
| PATCH `/api/camera-drafts/:id` | `PatchDraftRequest` | 200 `DraftReview` | owning manager |
| DELETE `/api/camera-drafts/:id` | `Mutation` | 200 `DraftReview` after cleanup | owning manager |
| POST `/api/camera-drafts/:id/tests` | `CreateTestRequest` | 201 `TestResult` | owning manager |
| GET `/api/camera-drafts/:id/tests/:test` | none | 200 `TestResult` | owning manager |
| GET `/api/camera-drafts/:id/tests?attempt_key=...` | none | 200 original `TestResult` | owning manager |
| POST `/api/camera-drafts/:id/tests/:test/complete` | `CompleteTestRequest` | 200 `TestResult` after cleanup | owning manager |
| DELETE `/api/camera-drafts/:id/tests/:test` | `Mutation` | 200 `TestResult` after cleanup | owning manager |
| POST `/api/cameras` | `SaveCameraRequest` | 201 `SaveCameraResponse` | owning manager |
| GET `/api/camera-operations/:key` | query `runtime_epoch`, optional `candidate_id`, `kind` and save `draft_id` | 200 `OperationResult` | owner with operation-specific permission |
| POST `/api/cameras/:id/streams/:stream/recovery` | `Mutation` | 200 `ReconnectResponse` | reconnect grants across affected aliases |
| GET `/api/cameras/:id/patrol` | none | 200 `PatrolStatus` | movement operator or manager of an existing route |
| PUT `/api/cameras/:id/patrol` | `SavePatrolRequest` | 200 `PatrolStatus` | owner-manager |
| POST `/api/cameras/:id/patrol/run` | `PatrolAction` | 200 `PatrolStatus` | movement operator |
| POST `/api/cameras/:id/patrol/stop` | `PatrolAction` | 200 `PatrolStatus` | movement operator |

The camera summary read joins the requester's catalog with setup state,
viewer counts and attention codes. It reports ownership relative to the
requester and omits connection details and credentials. A viewpoint limit of
`null` means the current catalog revision has no known device inventory.
The patrol summary reports the schedule's enabled state, current activity,
next run and reason. Unsupported cameras return a null patrol. A suspended
patrol adds `patrol_paused` to the same camera's attention codes.

Patrol runs once through the saved route per scheduled occurrence. The
daily start time uses local `HH:MM` in the specified IANA time zone.
Start runs the route immediately. Stop ends the current run. Save with
`enabled: false` to turn off future occurrences. Save, Start and Stop take
the current catalog revision, the route revision and an operation key.
Route revision zero represents an unconfigured camera.
While the active step is holding its viewpoint, `step_ends_at` reports the
server's dwell deadline as RFC 3339. It clears during repositioning, stop and
pause.

All mutations require CSRF. JSON uses strict bounded decoding, with null rejected
for optional credentials. YAML/env are file contents, never filesystem paths;
32 KiB/8 KiB limits fit the 128 KiB transport body cap. Passwords are write-only.
Request formatting is redacted; JSON requests must never enter command payload
logging, tracing or event serialization. The owning manager's settings read can
return the saved username and a credential-free endpoint. Ordinary catalog,
operation and error payloads omit them.

For a credential update, use the existing camera ID. Empty username and password
fields reuse the respective saved values when present. The
draft uses the saved source with a temporary credential binding and exposes no
address. To edit this draft, PATCH its credentials and expected revision. Test
and save through the same draft routes. A successful save returns
`credentials_updated` with the existing camera ID. An authorized
`duplicate_camera` error includes `camera_id` when settings can be opened.

`operation_key` is 32 lowercase hex characters from 128 random bits; a test's
`attempt_key` is that same key. Bind keys to owner, kind, target and semantic
input. Check receipts before revision checks. Changed intent under a key conflicts.
Operation results contain IDs and safe outcomes, not original inputs. Unknown is
not failed: look up the existing operation before any replay/rebase. A saved
result includes the current catalog epoch/generation even after restart. Permanent
candidate/creation anchors survive the 24-hour receipt window. Credential
updates are recoverable through their save receipts. A missing update receipt
and operation return `expired` for the authorized camera. A caller can
distinguish an exact retry using `kind=save` and the current tested `draft_id`.
The server retries an uncertain disk commit in the background. Only the save
that reached storage can return `outcome_unknown`. A save blocked by another
pending commit records `not_committed` with `operation_in_progress`. Existing
draft results and durable receipts remain available to their authorized owners.
Blocked saves leave the draft mutation quota available. At the shared cache
limit, the server can evict the oldest blocked response before other records.
Save resolution requires creator view permission when management is disabled.
Reset resolution requires reconnect permission.
Movement Settings save resolution uses `kind=movement_save`, the camera's
`candidate_id` and the movement `draft_id`. **Check save** looks up the original key.
A confirmed refusal allows a new explicit save. A confirmed receipt restores the
saved result and current catalog revision.

Draft transitions are incomplete → ready → testing → cleaning → tested → saving
→ saved. Edits invalidate a pass; edits during testing/cleaning/saving conflict.
Cancel/expiry enters cleanup before terminal disposal; cleanup_failed retains
ownership/reservations. A test pass requires server-observed media plus at least
two advancing client-reported frames, positive dimensions and unpaused playback,
then confirmed cleanup. Frame methods are `video_frame_callback`, `frames_decoded`
or `playback_quality`; a playing event alone is insufficient. The test deadline
is 20 seconds after offer admission, separate from ICE gathering and cleanup.
The five-minute pass age starts at media evidence, not cleanup completion.

Drafts last 15 minutes plus five minutes of terminal recovery. Unresolved cleanup
outlives expiry. Limits: four drafts/one test per owner, 32 drafts/four tests
worldwide, 64 operations per draft/2048 total. Reject new work at capacity;
never evict unresolved ownership. Save receipts last 24 hours (maximum 1024);
reconnect operations last ten minutes (maximum 128, one active reset per source).

`recovery_scope` binds installation and principal; `runtime_epoch` distinguishes
server lifetimes. Browser recovery stores only those values, keys, IDs, revisions,
kind and expiry. Verify storage before enabling mutations; storage denial is
`recovery_storage_unavailable`. A changed epoch loses unsaved drafts, but never
invalidates durable save lookup. No endpoint, file content or credential belongs
in browser storage. Recovery-lost reset operations require a fresh status read
and explicit operator action; do not blindly reset twice.

`CameraList.revision` and stream `can_reconnect`/`recovery_required` are additive
fields. Their omission supports the existing read-only host; missing reconnect
flags mean false. A management-enabled host must supply a revision. Generation
is comparable only within one epoch. Fence old polls and preserve playback when
reconciling membership. Error/status mappings are allowlisted in
`management_errors.go`; ordinary media/auth errors retain `ErrorStatus` mappings.
Private persistence and probe ownership ports live beside viewer commands.

Operation lookup uses `kind=recovery` only for source reset. Omit it for draft,
test and durable Save recovery. `candidate_id` is optional Save-anchor verification.
