import type { PlayerPresentation } from "../components/player";
import type { PreviewSource } from "../components/tile-preview";
import type { CameraList, CameraSummary, ErrorBody, State } from "../services/contracts";
import type { FixtureProps } from "../stores/fixtures";

// The proposal's sample installation, as its boards show it at 18:41: six
// cameras with their states, viewer counts, capability and last frames, seen
// by a manager. Nothing here reaches a server or plays media.

/** The boards' clock: 18:41 on 14 November 2026, in the page's time zone. */
export const sampleTime = new Date(2026, 10, 14, 18, 41).getTime();

const MINUTE = 60_000;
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

/** The wall, which plays nothing and shows each camera's last frame. */
export const sampleWall = (context: SampleContext): FixtureProps => installation(context, "playing");
