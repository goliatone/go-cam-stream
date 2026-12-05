import samples from "../../../data/api/management_examples.json";
import type { CameraSummaryList, PatrolStatus } from "../services/contracts";
import type { ManagementMode, ManagementView } from "../services/management-view";
import type { PlayerPresentation } from "../components/player";
import type { PreviewSource } from "../components/tile-preview";
import type { CameraList, CameraSummary, ErrorBody, State } from "../services/contracts";
import type { FixtureProps } from "../stores/fixtures";
import { ManagementClient } from "../services/management-api";
import ViewpointPicker from "../components/viewpoint-picker";
import { createElement } from "preact";
import PatrolStrip from "../screens/live/patrol-strip";

// The proposal's sample installation, as its boards show it at 18:41: six
// cameras with their states, viewer counts, capability and last frames, seen
// by a manager. Nothing here reaches a server or plays media.

/** The boards' clock: 18:41 on 14 November 2026, in the page's time zone. */
export const sampleTime = new Date(2026, 10, 14, 18, 41).getTime();

const MINUTE = 60_000;
const revision = { runtime_epoch: "sample", generation: 1 };
const sampleViewpoints = [
  { id: "gate", name: "Gate", managed: true },
  { id: "driveway", name: "Driveway", managed: true },
  { id: "garden", name: "Garden", managed: false },
  { id: "porch", name: "Porch", managed: true },
  { id: "street", name: "Street", managed: true },
  { id: "side-gate", name: "Side gate", managed: false },
];

function sampleControls(verified: boolean, patrol?: PatrolStatus) {
  return new ManagementClient(async (input) => {
    const path = String(input);
    if (path.endsWith("/viewpoints")) return Response.json({
      viewpoints: sampleViewpoints, catalog_revision: revision, capacity: 8, revision: 1, can_manage: true,
    });
    if (path.endsWith("/patrol") && patrol) return Response.json(patrol);
    if (path.endsWith("/settings/movement")) return Response.json({
      state: verified ? "verified" : "unconfigured", enabled: verified, read_only: false, can_reuse_sign_in: true,
      invert_pan: false, catalog_revision: revision,
      ...(verified && { port: 2020, sign_in: "camera", checked_at: new Date(sampleTime - MINUTE).toISOString() }),
    });
    return Response.json({ error: { code: "unsupported_capability" } }, { status: 409 });
  });
}

export function samplePatrolStatus(state: "scheduled" | "running" | "paused"): PatrolStatus {
  return {
    active: state === "running", catalog_revision: revision, revision: 1, can_manage: true,
    schedule: { enabled: true, start_at: "22:00", time_zone: "Europe/Madrid", steps: [
      { viewpoint_id: "gate", dwell_seconds: 20 },
      { viewpoint_id: "driveway", dwell_seconds: 30 },
      { viewpoint_id: state === "paused" ? "removed" : "garden", dwell_seconds: 25 },
      { viewpoint_id: "gate", dwell_seconds: 20 },
    ] },
    ...(state === "paused" ? { reason: "viewpoint_missing" as const } : { next_run: new Date(sampleTime + 199 * MINUTE).toISOString() }),
    ...(state === "running" && { step: 2, step_ends_at: new Date(sampleTime + 18_000).toISOString() }),
  };
}

export function samplePatrol(context: SampleContext, state: "scheduled" | "running" | "paused"): FixtureProps {
  const props = samplePanTilt(context, true);
  const page = props.cameraPage!;
  const sections = page.sections!;
  return { ...props, cameraPage: { ...page, sections: { ...sections, settings: {
    ...sections.settings, controls: { client: sampleControls(true, samplePatrolStatus(state)), onSaved: async () => {} },
  } } } };
}
const stream = (audio: boolean) => [{ id: "main", name: "Main", capabilities: { video: true, audio } }];
// The manager added every camera but Back garden, which comes from the
// server's configuration file. Front door pans and tilts.
const added = { can_update_credentials: true, can_remove: true };
const cameras: CameraSummary[] = [
  { id: "front-door", name: "Front door", availability: "playing", ...added, can_move: true, can_configure_movement: true, streams: stream(true) },
  { id: "driveway", name: "Driveway", availability: "playing", ...added, streams: stream(false) },
  { id: "living-room", name: "Living room", availability: "idle", ...added, streams: stream(true) },
  { id: "back-garden", name: "Back garden", availability: "idle", can_remove: true, streams: stream(false) },
  // Garage rejects its sign-in; the Mac app behind MacBook camera sends no video.
  { id: "garage", name: "Garage", availability: "failed", ...added, streams: stream(false) },
  { id: "macbook-camera", name: "MacBook camera", availability: "offline", ...added, streams: stream(true) },
];

/** A soft, photo-like stand-in for a frame: a base gradient and one light. */
const drawn = (top: string, bottom: string, light: string, x: number, y: number) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90" preserveAspectRatio="none"><linearGradient id="b" x2="0" y2="1"><stop stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient><radialGradient id="l" cx="${x}" cy="${y}" r=".45"><stop stop-color="${light}" stop-opacity=".9"/><stop offset="1" stop-color="${light}" stop-opacity="0"/></radialGradient><rect width="160" height="90" fill="url(#b)"/><rect width="160" height="90" fill="url(#l)"/></svg>`,
  )}`;
/** The last frame this page kept of each camera, and how long before 18:41. */
const frames: Record<string, { url: string; age: number }> = {
  "front-door": { url: drawn("#3a3430", "#100e0c", "#d8a46a", 0.68, 0.22), age: 0 },
  driveway: { url: drawn("#b8c4cc", "#4f5a50", "#e8eef2", 0.5, 0.05), age: 2 * MINUTE },
  "living-room": { url: drawn("#8b6f58", "#3e3127", "#f3dcc0", 0.2, 0.25), age: 12 * MINUTE },
  "macbook-camera": { url: drawn("#5a5a5a", "#222222", "#9a9a9a", 0.5, 0.45), age: 149 * MINUTE },
};

// The clocks as the page loaded them, which a release puts back.
const RealDate = globalThis.Date;
const realNow = performance.now;

/**
 * Stops the page's clocks while a sample state shows, so its ages, countdowns
 * and times read the same in every capture: `Date` stands at 18:41 and
 * `performance.now()` where it was. Returns that time and the release.
 */
export function holdClock(): { at: number; release: () => void } {
  const at = realNow.call(performance);
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [sampleTime], newTarget),
    apply: () => new RealDate(sampleTime).toString(),
    get: (target, key) => (key === "now" ? () => sampleTime : Reflect.get(target, key)),
  });
  performance.now = () => at;
  return {
    at,
    release: () => {
      globalThis.Date = RealDate;
      performance.now = realNow;
    },
  };
}

/** What a sample state needs: the held time and where its actions report. */
export interface SampleContext {
  at: number;
  report: (event: string) => void;
}

/** The manager's view of the sample, with Front door's state as `state` says. */
function installation({ at, report }: SampleContext, front: State): FixtureProps {
  const catalog: CameraList = {
    cameras: cameras.map((camera) => (camera.id === "front-door" ? { ...camera, availability: front } : camera)),
  };
  const previewFor = (id: string): PreviewSource => {
    const frame = frames[id];
    return frame ? { kind: "frame", url: frame.url, at: at - frame.age } : { kind: "none" };
  };
  return {
    catalog,
    previewFor,
    onAddCamera: () => report("Add camera callback; preview only"),
    cameraSettings: () => () => report("Camera settings callback; preview only"),
    // Live asks to play the camera on screen; another camera leaves the sample as it is.
    onSelect: (selection) => {
      if (selection && selection.camera_id !== "front-door")
        report(`Selection callback for ${selection.camera_id}; the sample keeps its state`);
    },
    refreshCatalog: async () => report("Refresh callback; no request"),
  };
}

/** Live with Front door on screen: playing, reconnecting or unreachable. */
export function sampleLive(context: SampleContext, state: "playing" | "reconnecting" | "failed"): FixtureProps {
  const { at, report } = context;
  const error: ErrorBody | undefined =
    state === "failed" ? { code: "camera_unreachable", message: "", retryable: true } : undefined;
  const client = sampleControls(true, samplePatrolStatus("running"));
  const callback = (what: string) => () => report(`${what} callback; preview only`);
  const presentation: PlayerPresentation = {
    state,
    ...(state === "playing" ? { transport: "udp" as const } : {}),
    ...(state === "reconnecting" ? { recoverBy: at + 12_000 } : {}),
    ...(error ? { error } : {}),
    controls: { audio: { enabled: true }, fullscreen: { enabled: true }, pip: { enabled: true } },
    // The stage shows the last frame kept, as a reconnecting player does.
    videoRef: (node: HTMLVideoElement | null) => {
      if (node) node.poster = frames["front-door"]!.url;
    },
    actions: {
      onRetry: callback("Retry"),
      onPlay: callback("Play"),
      onPause: callback("Pause"),
      onStop: callback("Stop"),
      onMute: callback("Mute"),
      onFullscreen: callback("Fullscreen"),
      onPictureInPicture: callback("Picture in picture"),
      onMove: async (direction) => report(`Move ${direction} callback; preview only`),
    },
  };
  return {
    ...installation(context, state),
    viewpointPicker: { client, Picker: ViewpointPicker },
    ...(state === "playing" && { playerTools: (camera: CameraSummary) => createElement(PatrolStrip, {
      camera: camera.id, client, revision, canManage: true,
    }) }),
    viewer: {
      selection: { camera_id: "front-door", stream_id: "main" },
      // Two people watch Front door, this page among them while it plays.
      status: { stream_id: "main", state, viewers: state === "failed" ? 0 : 2, observed_at: new Date(sampleTime).toISOString() },
      statusAt: at,
      observingSince: at - MINUTE,
      presentation,
    },
  };
}

export function samplePanTilt(context: SampleContext, verified: boolean): FixtureProps {
  const props = sampleCameraPage(context, "playing");
  const page = props.cameraPage!;
  const sections = page.sections!;
  const camera = { ...props.catalog.cameras[0]!, can_move: verified };
  return {
    ...props,
    onSelect: () => {},
    viewer: sampleLive(context, "playing").viewer,
    catalog: { ...props.catalog, cameras: [camera, ...props.catalog.cameras.slice(1)] },
    cameraPage: { ...page, sections: { ...sections, settings: {
      ...sections.settings, camera, controls: { client: sampleControls(verified), onSaved: async () => {} }, catalogRevision: revision,
    } } },
  };
}

/** The wall, which plays nothing and shows each camera's last frame. */
export const sampleWall = (context: SampleContext): FixtureProps => installation(context, "playing");

/** The source choice on an empty installation or before adding another camera. */
export function sampleAdd(context: SampleContext, firstRun = false, mode?: ManagementMode, view?: ManagementView): FixtureProps {
  const sample = installation(context, "playing");
  const action = () => context.report("Add camera action; preview only");
  return {
    ...sample,
    ...(firstRun && { catalog: { cameras: [] } }),
    canAdd: true,
    addCamera: {
      mode,
      view: view ?? { phase: "editing", storageReady: true },
      actions: {
        submit: action, importFiles: action, test: action, cancelTest: action,
        save: action, recover: action, cancel: action, close: action, watch: action,
      },
    },
  };
}

export function sampleCheck(context: SampleContext, stage: "source_media" | "passed" | "failed"): FixtureProps {
  const expires = new Date(sampleTime + 60_000).toISOString();
  const test = {
    id: "check",
    attempt_key: "check",
    draft_revision: 1,
    stage,
    expires_at: expires,
    source_media_observed: stage === "passed",
    browser_frames_reported: stage === "passed",
    cleanup: stage === "source_media" ? "pending" as const : "confirmed" as const,
    ...(stage === "failed" ? { error: { code: "authentication_failed" as const, message: "", retryable: true } } : {}),
  };
  return sampleAdd(context, true, "tapo-c260", {
    phase: stage === "source_media" ? "testing" : "review",
    storageReady: true,
    test,
    draft: {
      id: "draft", candidate_id: "front-door", revision: 1, runtime_epoch: "sample", expires_at: expires,
      name: "Front door", endpoint: "rtsp://camera.example/stream2", authentication: "credentials",
      credentials_present: true, warnings: ["creator_only_access"], test,
      state: stage === "passed" ? "tested" : stage === "failed" ? "ready" : "testing",
    },
  });
}

export function sampleDone(context: SampleContext): FixtureProps {
  const props = sampleAdd(context, false, "tapo-c260", {
    phase: "saved",
    storageReady: true,
    saved: { camera_id: "front-door", catalog_revision: { runtime_epoch: "sample", generation: 1 } },
  });
  return { ...props, catalog: { cameras: props.catalog.cameras.slice(0, 1) } };
}

export function sampleCameras(context: SampleContext, proposal = false): FixtureProps {
  const sample = installation(context, "playing");
  const summary = samples.camera_summaries.value as CameraSummaryList;
  return {
    ...sample,
    cameraSummaries: {
      ...summary,
      cameras: summary.cameras.map(row => {
        if (row.camera_id === "mac") return { ...row, camera_id: "macbook-camera", attention: ["source_unavailable"] };
        if (proposal && row.camera_id === "front-door") return { ...row, movement: "verified", attention: [] };
        if (proposal && row.camera_id === "driveway") return { ...row, attention: [], patrol: { enabled: true, active: false } };
        return row;
      }),
    },
  };
}

export function sampleCameraPage(context: SampleContext, state: "playing" | "failed"): FixtureProps {
  const base = sampleCameras(context, true);
  const camera = { ...base.catalog.cameras[0]!, availability: state };
  const action = () => context.report("Camera settings action; preview only");
  const { actions } = sampleAdd(context).addCamera!;
  return {
    ...base,
    catalog: { cameras: [camera, ...base.catalog.cameras.slice(1)] },
    onAddCamera: action,
    openCamera: () => () => () => {},
    cameraPage: {
      id: camera.id,
      sections: {
        view: {
          phase: "editing", storageReady: true,
          settings: {
            camera_id: camera.id, name: camera.name, endpoint: "rtsp://camera.example/stream2", username: "porch-reader",
            authentication: "credentials", catalog_revision: { runtime_epoch: "sample", generation: 1 },
          },
        },
        actions,
        settings: { camera, viewers: state === "playing" ? 2 : 0, reconnect: action, stopPlayback: action },
      },
    },
  };
}

export function sampleConnection(context: SampleContext, state: "editing" | "checking" | "failed" | "configuration"): FixtureProps {
  const props = sampleCameraPage(context, "playing");
  const page = props.cameraPage!;
  const sections = page.sections!;
  if (state === "configuration") {
    const camera = props.catalog.cameras.find(item => item.id === "back-garden")!;
    return {
      ...props,
      cameraPage: {
        id: camera.id,
        sections: {
          ...sections,
          view: { ...sections.view, settings: { ...sections.view.settings!, camera_id: camera.id, name: camera.name, endpoint: "", configured_in_yaml: true } },
          settings: { camera },
        },
      },
    };
  }
  if (state !== "editing") {
    const check = sampleCheck(context, state === "checking" ? "source_media" : "failed").addCamera!.view;
    return {
      ...props,
      cameraPage: {
        ...page,
        sections: {
          ...sections,
          view: {
            ...sections.view, ...check,
            draft: { ...check.draft!, credential_update: true },
          },
        },
      },
    };
  }
  return props;
}
