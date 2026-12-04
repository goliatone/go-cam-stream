import type { CameraSummary } from "../services/contracts";
import { cameraStatus } from "../components/camera-selector";
import type { PlayerPresentation } from "../components/player";
import { describeView, type ViewState } from "../components/status";
import type { ViewerInput } from "./playback";

/**
 * The state this page's player shows. A lost connection that is tried again on
 * its own counts down to the try.
 */
export const sessionView = (presentation: PlayerPresentation): ViewState => ({
  ...describeView(presentation),
  retryAt: presentation.error && presentation.retryAt,
});

/**
 * One status per camera, the same on every screen: this page's session for
 * the camera it plays, and the catalog's availability for any other.
 */
export const statusFor = (camera: CameraSummary, viewer: ViewerInput | undefined) =>
  cameraStatus(camera, viewer?.selection.camera_id === camera.id ? sessionView(viewer.presentation) : undefined);
