import type { ComponentChildren } from "preact";
import type { CameraSummary, StreamRef, StreamSummary } from "../services/contracts";
import type { ManagementDialogProps, ManagementMode } from "../components/camera-management";
import type { PlayerViewpoints } from "../components/player";
import type { Store } from "./store";

/**
 * What the lazily loaded management host offers once it knows this person's
 * capability. Empty until then, and for those who cannot manage cameras.
 */
export interface ManagementState {
  /** Opens Add camera; set only for those who can manage cameras. */
  onAddCamera?: ((mode?: ManagementMode) => void) | undefined;
  cameraSettings?: ((camera: CameraSummary, remove?: boolean) => (() => void) | undefined) | undefined;
  /** A camera to show on Live, such as one just saved. */
  watchSelection?: StreamRef | undefined;
  /** Asks to reset the source of a stream, after its own confirmation. */
  onReconnect?: ((ref: StreamRef) => void) | undefined;
  /** A reset whose outcome is not known yet keeps Reconnect on offer. */
  recoveryPending?: StreamRef | undefined;
  /** The open management dialog. */
  management?: ManagementDialogProps | undefined;
  viewpointPicker?: PlayerViewpoints | undefined;
  /** Clips and talk under the player; talk waits while the list is stale. */
  playerTools?: ((camera: CameraSummary, stream: StreamSummary, epoch: string | undefined, live: boolean, stale: boolean) => ComponentChildren) | undefined;
}
/** main.tsx starts it empty. */
export type ManagementStore = Store<ManagementState>;
