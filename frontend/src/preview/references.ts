import type { FixtureProps } from "../stores/fixtures";
import { sampleAdd, sampleCameraPage, sampleCameras, sampleCheck, sampleConnection, sampleDone, sampleLive, samplePanTilt, samplePatrol, sampleWall, type SampleContext } from "./sample";

/**
 * A screen of the web redesign proposal that visual QA compares the app with,
 * by its ID in the proposal's `screens.json`. `state` shows it from the sample
 * installation once its spec has built the screen; until then the harness
 * names the spec. web-redesign-foundations keeps the references and the webcap
 * scenarios that open these states.
 */
export interface Reference {
  id: string;
  spec: string;
  /** The app address the screen is at. */
  route: string;
  state?: (context: SampleContext) => FixtureProps;
}

const shell = "web-redesign-shell-routes";
const add = "web-redesign-add-camera";
const pages = "web-redesign-camera-pages";
const patrol = "web-redesign-patrol";

export const references: readonly Reference[] = [
  { id: "04a-live-playing", spec: shell, route: "/live?camera=front-door", state: (c) => sampleLive(c, "playing") },
  { id: "04b-live-reconnecting", spec: shell, route: "/live?camera=front-door", state: (c) => sampleLive(c, "reconnecting") },
  { id: "04c-live-unavailable", spec: shell, route: "/live?camera=front-door", state: (c) => sampleLive(c, "failed") },
  { id: "05b-wall-comfortable", spec: shell, route: "/live/wall", state: sampleWall },
  // The phone's reference is Live at 390 × 844.
  { id: "06-phone", spec: shell, route: "/live?camera=front-door", state: (c) => sampleLive(c, "playing") },
  { id: "07a-add-source-first-run", spec: add, route: "/add", state: (c) => sampleAdd(c, true) },
  { id: "07b-add-source-adding-another", spec: add, route: "/add", state: (c) => sampleAdd(c) },
  { id: "08a-add-details-network-camera", spec: add, route: "/add/details", state: (c) => sampleAdd(c, true, "manual") },
  { id: "08b-add-details-tapo-c260", spec: add, route: "/add/details", state: (c) => sampleAdd(c, true, "tapo-c260") },
  { id: "08c-add-details-mac-app", spec: add, route: "/add/details", state: (c) => sampleAdd(c, true, "import") },
  { id: "09a-add-check-checking", spec: add, route: "/add/check", state: (c) => sampleCheck(c, "source_media") },
  { id: "09b-add-check-passed", spec: add, route: "/add/check", state: (c) => sampleCheck(c, "passed") },
  { id: "09c-add-check-failed", spec: add, route: "/add/check", state: (c) => sampleCheck(c, "failed") },
  { id: "10-add-done", spec: add, route: "/add/done?camera=front-door", state: sampleDone },
  { id: "11-cameras", spec: pages, route: "/cameras", state: (c) => sampleCameras(c, true) },
  { id: "12a-camera-overview-all-good", spec: pages, route: "/cameras/front-door", state: (c) => sampleCameraPage(c, "playing") },
  { id: "12b-camera-overview-camera-unreachable", spec: pages, route: "/cameras/front-door", state: (c) => sampleCameraPage(c, "failed") },
  { id: "13a-camera-connection-editing", spec: pages, route: "/cameras/front-door/connection", state: (c) => sampleConnection(c, "editing") },
  { id: "13b-camera-connection-checking", spec: pages, route: "/cameras/front-door/connection", state: (c) => sampleConnection(c, "checking") },
  { id: "13c-camera-connection-check-failed", spec: pages, route: "/cameras/front-door/connection", state: (c) => sampleConnection(c, "failed") },
  { id: "13d-camera-connection-server-config", spec: pages, route: "/cameras/back-garden/connection", state: (c) => sampleConnection(c, "configuration") },
  { id: "14a-camera-pan-tilt-verified", spec: pages, route: "/cameras/front-door/pan-tilt", state: (c) => samplePanTilt(c, true) },
  { id: "14b-camera-pan-tilt-not-set-up", spec: pages, route: "/cameras/front-door/pan-tilt", state: (c) => samplePanTilt(c, false) },
  { id: "15a-camera-patrol-scheduled", spec: patrol, route: "/cameras/front-door/patrol", state: (c) => samplePatrol(c, "scheduled") },
  { id: "15b-camera-patrol-running", spec: patrol, route: "/cameras/front-door/patrol", state: (c) => samplePatrol(c, "running") },
  { id: "15c-camera-patrol-paused", spec: patrol, route: "/cameras/front-door/patrol", state: (c) => samplePatrol(c, "paused") },
];
