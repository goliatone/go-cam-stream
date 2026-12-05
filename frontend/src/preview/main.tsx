import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
// The viewer's stylesheets load in the page's order: the shell's comes with it.
import "../ui/index.css";
import "../styles.css";
import { FixtureApp } from "../stores/fixtures";
import { href, navigate } from "../shell/router";
import type { ViewerInput } from "../stores/playback";
import type {
  CameraList,
  ErrorBody,
  State,
  StreamRef,
} from "../services/contracts";
import type { PlayerControls } from "../components/player";
import type { PreviewSource } from "../components/tile-preview";
import type { ManagementActions, ManagementView } from "../services/management-view";
import type { ManagementClient } from "../services/management-api";
import { CameraRecovery } from "../components/camera-recovery";
import type { CameraSettings, DraftReview, TestResult } from "../services/contracts";
import samples from "../../../data/api/examples.json";
import { references, type Reference } from "./references";
import { holdClock } from "./sample";
import "./preview.css";

// Contract fixtures, extended only with synthetic presentation examples. No media or API I/O.
export const catalog: CameraList = {
  cameras: [
    ...(samples.catalog.cameras as CameraList["cameras"]),
    {
      id: "livingroom",
      name: "Living room",
      availability: "idle",
      streams: [
        {
          id: "main",
          name: "Main",
          capabilities: { video: true, audio: true },
        },
        {
          id: "compact",
          name: "Compact",
          capabilities: { video: true, audio: false },
        },
      ],
    },
    {
      id: "hall",
      name: "Hall",
      // A latched fault, which the server lists as failed.
      availability: "failed",
      streams: [
        {
          id: "default",
          name: "Default",
          capabilities: { video: true, audio: false },
        },
      ],
    },
    {
      id: "front-porch",
      name: "Front porch",
      availability: "unknown",
      streams: [
        {
          id: "default",
          name: "Default",
          capabilities: { video: true, audio: true },
        },
      ],
    },
  ],
};
const scenarios = [
  "connecting",
  "playing",
  "paused",
  "reconnecting",
  "retrying",
  "stale",
  "stopping",
  "stopped",
  "idle",
  "unknown",
  "offline",
  "denied",
  "empty",
  "loading",
  "backend",
  "signaling",
  "media",
  "busy",
  "capacity",
  "unsupported",
  "no-streams",
] as const;
type Scenario = (typeof scenarios)[number];
const failures: Partial<Record<Scenario, ErrorBody>> = {
  offline: samples.offline_status.streams[0]!.error as ErrorBody,
  backend: { code: "backend_unavailable", message: "", retryable: true },
  signaling: { code: "signaling_failed", message: "", retryable: true },
  media: { code: "media_connection_failed", message: "", retryable: true },
  retrying: { code: "media_connection_failed", message: "", retryable: true },
  busy: { code: "camera_busy", message: "", retryable: true },
  capacity: { code: "capacity_exceeded", message: "", retryable: true },
};

// A manager's view: the entry points, each management dialog state and the
// notices. No draft, test, save or refresh reaches a server.
const draft: DraftReview = {
  id: "draft",
  candidate_id: "office",
  revision: 1,
  runtime_epoch: "preview",
  expires_at: "2026-11-14T15:00:00Z",
  name: "Office",
  endpoint: "rtsp://localhost:18556/macbook",
  authentication: "credentials",
  credentials_present: true,
  warnings: ["server_relative_localhost", "creator_only_access"],
  state: "ready",
};
const running: TestResult = {
  id: "test",
  attempt_key: "attempt",
  draft_revision: 1,
  stage: "source_media",
  expires_at: draft.expires_at,
  source_media_observed: true,
  browser_frames_reported: false,
  cleanup: "pending",
};
const passed: TestResult = {
  ...running,
  stage: "passed",
  browser_frames_reported: true,
  cleanup: "confirmed",
};
const failed: TestResult = {
  ...running,
  stage: "failed",
  source_media_observed: false,
  cleanup: "confirmed",
  error: { code: "source_unavailable", message: "", retryable: true },
};
const signIn = { id: "room1", name: "Room 1" };
const signInDraft: DraftReview = {
  ...draft,
  candidate_id: "room1",
  name: "Room 1",
  endpoint: "",
  credential_update: true,
  warnings: [],
};
// What the server returns to Room 1's manager; addresses never leave Settings.
const roomSettings: CameraSettings = {
  camera_id: "room1",
  name: "Room 1",
  endpoint: "rtsp://192.168.1.20:554/stream1",
  dial_address: "192.168.1.20:554",
  authentication: "credentials",
  catalog_revision: { runtime_epoch: "preview", generation: 1 },
};
const next = { runtime_epoch: "preview", generation: 2 };
const managing = {
  viewer: undefined,
  manager: undefined,
  "add-camera": { phase: "editing" },
  "import-camera": { phase: "editing" },
  review: { phase: "review", draft },
  testing: {
    phase: "testing",
    draft: { ...draft, state: "testing" },
    test: running,
  },
  "check-failed": { phase: "review", draft, test: failed },
  tested: {
    phase: "review",
    draft: { ...draft, state: "tested", test: passed, dial_address: "127.0.0.1:18556" },
    test: passed,
  },
  saved: {
    phase: "saved",
    saved: {
      camera_id: "office",
      catalog_revision: { runtime_epoch: "preview", generation: 2 },
    },
  },
  "camera-settings": { phase: "editing", credentialTarget: signIn, settings: roomSettings },
  "settings-checking": {
    phase: "testing",
    credentialTarget: signIn,
    settings: roomSettings,
    draft: { ...signInDraft, state: "testing" },
    test: running,
  },
  "settings-failed": {
    phase: "review",
    credentialTarget: signIn,
    settings: roomSettings,
    draft: signInDraft,
    test: {
      ...failed,
      error: { code: "authentication_failed", message: "", retryable: true },
    },
  },
  "settings-new-address": {
    phase: "review",
    credentialTarget: signIn,
    settings: roomSettings,
    draft: { ...signInDraft, endpoint: "rtsp://192.168.1.40:554/stream1" },
    error: "camera_unreachable",
  },
  "settings-stopped": {
    phase: "review",
    credentialTarget: signIn,
    settings: roomSettings,
    draft: { ...signInDraft, fenced: true },
  },
  "settings-renamed": {
    phase: "editing",
    credentialTarget: signIn,
    settings: roomSettings,
    change: { camera_id: "room1", catalog_revision: next },
  },
  "settings-removed": {
    phase: "editing",
    credentialTarget: signIn,
    settings: roomSettings,
    change: { camera_id: "room1", catalog_revision: next, removed: true },
  },
  "settings-read-only": { phase: "editing", credentialTarget: { id: "room2", name: "Room 2" } },
  "settings-saved": {
    phase: "saved",
    saved: {
      camera_id: "room1",
      catalog_revision: { runtime_epoch: "preview", generation: 2 },
      credentials_updated: true,
    },
  },
  "checking-save": {
    phase: "recovering",
    busy: true,
    unresolved: true,
    checkingSave: true,
  },
  unresolved: {
    phase: "recovering",
    draft,
    unresolved: true,
    error: "save_outcome_unknown",
    canRetrySave: true,
    canAbandon: true,
  },
  "stale-list": undefined,
  reconnect: undefined,
} satisfies Record<string, Omit<ManagementView, "storageReady"> | undefined>;
type Managing = keyof typeof managing;
// The page's movement, viewpoint and patrol sections ask the server for their
// settings; here every request waits, so they show how they load.
const pending = new Proxy({}, { get: () => () => new Promise(() => {}) }) as ManagementClient;
/** A camera's settings, which show on its page rather than in a dialog. */
const onPage = (state: Managing) => state === "camera-settings" || state.startsWith("settings-");
/**
 * Where a managing state shows: Room 1's page, at Connection for a change, or
 * Room 2's, which stands in for a server camera with read-only settings. The
 * other states show on Live.
 */
const routeFor = (state: Managing) =>
  !onPage(state)
    ? managing[state] ? (state === "import-camera" ? "/add/details" : state === "add-camera" ? "/add" : "/add/check") : "/live"
    : state === "settings-read-only"
      ? href("camera", "room2")
      : href(state === "settings-removed" ? "camera" : "camera_connection", "room1");
/** A manager may change each listed camera's credentials; a failed source can be reset. */
const canManage = (list: CameraList, manager: boolean, reset: boolean): CameraList =>
  manager
    ? {
        cameras: list.cameras.map((camera) => ({
          ...camera,
          can_update_credentials: true,
          streams: camera.streams.map((stream) =>
            reset ? { ...stream, can_reconnect: true, recovery_required: true } : stream,
          ),
        })),
      }
    : list;

/** Scenarios whose synthetic status keeps arriving every 2 s. */
const observed: readonly Scenario[] = [
  "playing",
  "paused",
  "unsupported",
  "reconnecting",
];

// Thumbnails in the rail and the grid: drawn stand-ins for frames this page
// kept, seen seconds and minutes before the preview opened. Front porch's source
// is a kind this page does not know, which shows the placeholder.
const drawn = (from: string, to: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><linearGradient id="g" x2="1" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient><rect width="16" height="9" fill="url(#g)"/></svg>`,
  )}`;
const opened = performance.now();
const previews: Record<string, PreviewSource> = {
  room1: { kind: "frame", url: drawn("#2d5a4c", "#c9b78c"), at: opened - 5000 },
  livingroom: { kind: "frame", url: drawn("#5b463a", "#e0a96d"), at: opened - 180000 },
  "front-porch": { kind: "snapshot" } as unknown as PreviewSource,
};

// The harness keeps its own address, so a reload opens it again: the router
// follows each state's route in its store and writes no history.
history.pushState = history.replaceState = () => {};

/**
 * The state `preview.html?scenario=<id>` opens. It shows without the bar, so a
 * capture of a proposal reference needs no clicks.
 */
const requested = new URLSearchParams(location.search).get("scenario");
const asked = references.find((reference) => reference.id === requested);
const bare = Boolean(asked) || scenarios.includes(requested as Scenario);

/** A reference on show, with the page's clocks held while it shows. */
interface Showing {
  reference: Reference;
  at: number;
  release: () => void;
}
const hold = (reference: Reference | undefined): Showing | undefined =>
  reference && { reference, ...holdClock() };

/** A proposal screen a later spec builds, which the harness names until then. */
function Later({ reference }: { reference: Reference }) {
  return (
    // Not a main element, whose rules are the player's stage.
    <div class="preview-later">
      <h1>{reference.id}</h1>
      <p>
        {reference.spec} builds this screen, at <code>{reference.route}</code>.
      </p>
    </div>
  );
}

function Preview() {
  const [scenario, setScenario] = useState<Scenario>(() =>
    bare && !asked ? (requested as Scenario) : "connecting",
  );
  // When the scenario or view began and when its synthetic status last
  // arrived, in page-local performance.now() time as the controller uses.
  const [since, setSince] = useState(() => performance.now());
  const [polled, setPolled] = useState(() => performance.now());
  const [selection, setSelection] = useState<StreamRef>({
    camera_id: "room1",
    stream_id: "default",
  });
  const [event, setEvent] = useState("No action yet");
  const [showing, setShowing] = useState(() => hold(asked));
  // A reference's stores keep the same values until another state is chosen.
  const sample = useMemo(
    () => showing?.reference.state?.({ at: showing.at, report: setEvent }),
    [showing],
  );
  const [attempt, setAttempt] = useState(0);
  const [manage, setManaging] = useState<Managing>("viewer");
  const setManage = (next: Managing) => {
    setManaging(next);
    navigate(routeFor(next));
  };
  const [recovering, setRecovering] = useState<StreamRef>();
  const dialog = managing[manage];
  const back = (what: string) => () => {
    setManage("manager");
    setEvent(`${what} callback; preview only`);
  };
  const managementActions: ManagementActions = {
    submit: () => setEvent("Review callback; no draft is created"),
    importFiles: () => setEvent("Import callback; no file is read"),
    test: () => setEvent("Test callback; no media"),
    cancelTest: () => setEvent("Cancel test callback; preview only"),
    save: () => setEvent("Save callback; nothing is saved"),
    recover: () => setEvent("Check again callback; no request"),
    abandon: back("Abandon"),
    retrySave: () => setEvent("Retry callback; nothing is saved"),
    cancel: back("Cancel"),
    close: back("Close"),
    watch: back("Watch"),
    submitCredentials: () => setEvent("Credentials callback; nothing is sent"),
    checkAndSave: (_video, _credentials, endpoint, stop) =>
      setEvent(`Check and save callback${endpoint ? " with a new address" : ""}${stop ? ", stopping everyone" : ""}; nothing is sent`),
    rename: (name) => setEvent(`Rename callback for “${name}”; nothing is saved`),
    remove: (stop) => setEvent(`Remove callback${stop ? ", stopping everyone" : ""}; nothing is removed`),
    openSettings: () => setManage("camera-settings"),
    reset: () => setManage("add-camera"),
  };
  function show(next: Scenario) {
    setScenario(next);
    setSince(performance.now());
    setPolled(performance.now());
  }
  /** Shows a viewer state or a reference, giving back the clocks a reference held. */
  function choose(value: string) {
    showing?.release();
    const reference = references.find((candidate) => candidate.id === value);
    setShowing(hold(reference));
    if (!reference) show(value as Scenario);
    setEvent("No action yet");
  }
  const live = observed.includes(scenario);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setPolled(performance.now()), 2000);
    return () => clearInterval(timer);
  }, [live]);
  // As a real connection that stays down: the recovery window ends in a lost
  // connection, which is tried again on its own 3 s later.
  useEffect(() => {
    const next =
      scenario === "reconnecting"
        ? (["retrying", 15000, "Recovery window ended"] as const)
        : scenario === "retrying"
          ? (["connecting", 3000, "Automatic retry"] as const)
          : undefined;
    if (!next) return;
    const timer = setTimeout(() => {
      show(next[0]);
      setEvent(`${next[2]}; preview only`);
    }, next[1]);
    return () => clearTimeout(timer);
  }, [scenario, since]);
  const error =
    failures[scenario] ??
    (selection.camera_id === "hall" ? failures.offline : undefined);
  const state: State = error
    ? "failed"
    : ["playing", "paused", "unsupported", "stale"].includes(scenario)
      ? "playing"
      : scenario === "stopping"
        ? "closing"
        : scenario === "stopped"
          ? "closed"
          : ["idle", "unknown", "reconnecting"].includes(scenario)
            ? (scenario as State)
            : "connecting";
  const controls: PlayerControls = {
    audio: { enabled: true },
    fullscreen: { enabled: true },
    pip:
      scenario === "unsupported"
        ? {
            enabled: false,
            reason: "Picture in picture is not supported by this browser.",
          }
        : { enabled: true },
  };
  const viewer: ViewerInput = {
    selection,
    status: {
      stream_id: selection.stream_id,
      state,
      viewers: state === "playing" ? 2 : null,
      observed_at: live || state === "playing" ? "2026-11-14T14:30:00Z" : null,
    },
    // Synthetic times: live scenarios answer every 2 s; "stale" stopped 25 s
    // before it was chosen.
    ...(live
      ? { statusAt: polled, observingSince: since }
      : scenario === "stale"
        ? { statusAt: since - 25000, observingSince: since - 40000 }
        : {}),
    presentation: {
      state,
      ...(state === "playing" ? { transport: "udp" as const } : {}),
      paused: scenario === "paused",
      ...(scenario === "reconnecting" ? { recoverBy: since + 15000 } : {}),
      ...(scenario === "retrying" ? { retryAt: since + 3000 } : {}),
      ...(error ? { error } : {}),
      controls,
      actions: {
        onRetry: () => {
          setAttempt(attempt + 1);
          setEvent(`Viewer retry callback ${attempt + 1}; no network request`);
          if (scenario === "stopped" || scenario === "retrying")
            show("connecting");
        },
        onPlay: () => {
          show("playing");
          setEvent("Play callback; preview only");
        },
        onPause: () => {
          show("paused");
          setEvent("Pause callback; preview only");
        },
        onStop: () => {
          show("stopped");
          setEvent("Stop callback; no network request");
        },
        onMute: (muted) =>
          setEvent(muted ? "Mute callback" : "Unmute callback"),
        onFullscreen: () => setEvent("Fullscreen callback; preview only"),
        onPictureInPicture: () =>
          setEvent("Picture in picture callback; preview only"),
      },
    },
  };
  const cameras = canManage(
    scenario === "empty"
      ? { cameras: [] }
      : scenario === "no-streams"
        ? {
            cameras: [
              {
                id: "unavailable",
                name: "Unconfigured camera",
                availability: "unknown",
                streams: [],
              },
            ],
          }
        : catalog,
    manage !== "viewer",
    manage === "reconnect",
  );
  const readOnly = manage === "settings-read-only";
  const shown = cameras.cameras.find((camera) => camera.id === (readOnly ? "room2" : "room1"));
  return (
    <>
      {!bare && (
        <div class="preview-bar">
          <strong>Presentation preview</strong>
          <label for="scenario">State</label>
          <select
            id="scenario"
            value={showing?.reference.id ?? scenario}
            onChange={(e) => choose(e.currentTarget.value)}
          >
            <optgroup label="Viewer states">
              {scenarios.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </optgroup>
            <optgroup label="Proposal references">
              {references.filter(({ state }) => state).map(({ id }) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </optgroup>
            {/* Named with the spec that builds them; `?scenario=` shows that page. */}
            <optgroup label="Later phases">
              {references.filter(({ state }) => !state).map(({ id, spec }) => (
                <option key={id} value={id} disabled>
                  {`${id} (${spec})`}
                </option>
              ))}
            </optgroup>
          </select>
          <label for="managing">Managing</label>
          <select
            id="managing"
            value={manage}
            // A reference shows the proposal's manager.
            disabled={Boolean(showing)}
            onChange={(e) => {
              setManage(e.currentTarget.value as Managing);
              setEvent("No action yet");
            }}
          >
            {Object.keys(managing).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <p>
            Synthetic inputs. No camera connection, media, or browser capability
            validation.
          </p>
          <span class="preview-event" role="status">
            {event}
          </span>
        </div>
      )}
      {showing ? (
        sample ? (
          <FixtureApp key={showing.reference.id} route={showing.reference.route} {...sample} />
        ) : (
          <Later reference={showing.reference} />
        )
      ) : (
        <FixtureApp
          key="viewer"
          route={routeFor(manage)}
          catalog={cameras}
          loading={scenario === "loading"}
          {...(scenario === "denied"
            ? { error: samples.denied.error as ErrorBody }
            : {})}
          {...(manage === "viewer"
            ? {}
            : {
                onAddCamera: (mode) =>
                  setManage(mode === "import" ? "import-camera" : "add-camera"),
                cameraSettings: () => () => setManage("camera-settings"),
                onReconnect: setRecovering,
              })}
          {...(dialog && !onPage(manage)
            ? {
                addCamera: {
                  view: { storageReady: true, ...dialog },
                  actions: managementActions,
                  mode: manage === "import-camera" ? "import" : manage === "add-camera" ? undefined : "manual",
                },
              }
            : {})}
          {...(dialog && onPage(manage) && shown
            ? {
                openCamera: () => () => () => {},
                cameraPage: {
                  id: shown.id,
                  sections: {
                    view: { storageReady: true, ...dialog },
                    actions: managementActions,
                    // Two people watch Room 1 while the state plays.
                    settings: {
                      camera: readOnly ? { ...shown, can_update_credentials: false } : shown,
                      viewers: state === "playing" ? 2 : 0,
                      controls: {
                        client: pending,
                        onSaved: async () => setEvent("Saved callback; no refresh"),
                      },
                    },
                  },
                },
              }
            : {})}
          {...(manage === "stale-list"
            ? {
                catalogStale: true,
                refreshCatalog: async () =>
                  setEvent("Refresh callback; no request"),
              }
            : {})}
          viewer={viewer}
          previewFor={(id) => previews[id] ?? { kind: "none" }}
          onSelect={(next) => {
            if (next) setSelection(next);
            // A new view starts its own status and recovery times.
            show(scenario);
            setEvent("Selection changed; presentation reset");
          }}
        />
      )}
      {!showing && recovering && (
        <CameraRecovery
          name={cameras.cameras.find((camera) => camera.id === recovering.camera_id)?.name ?? "this camera"}
          busy={false}
          unresolved={false}
          disabled={false}
          onConfirm={() => setEvent("Reconnect callback; preview only")}
          onCheck={() => setEvent("Check again callback; no request")}
          onClose={() => setRecovering(undefined)}
        />
      )}
    </>
  );
}
render(<Preview />, document.getElementById("app")!);
