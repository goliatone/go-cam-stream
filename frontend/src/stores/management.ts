import type { ComponentChildren } from "preact";
import type { CameraSummary, CameraSummaryList, StreamRef, StreamSummary } from "../services/contracts";
import type { ManagementFormProps, ManagementMode } from "../services/management-view";
import type { PlayerViewpoints } from "../components/player";
import type { Store } from "./store";

/**
 * What the lazily loaded management host offers once it knows this person's
 * capability. Empty until then, and for those who cannot manage cameras.
 */
export interface ManagementState {
  /** Whether capability discovery allows adding cameras. */
  readSummaries?: ((signal: AbortSignal) => Promise<CameraSummaryList>) | undefined;
  cameraSummaries?: CameraSummaryList | undefined;
  canAdd?: boolean | undefined;
  addCamera?: ManagementFormProps | undefined;
  /** Opens Add camera; set only for those who can manage cameras. */
  onAddCamera?: ((mode?: ManagementMode) => void) | undefined;
  /**
   * Opens a camera's page, at its removal with remove, for a camera this
   * person can change: any camera for those who can manage cameras, and one
   * whose movement they may set up or use for anyone else.
   */
  cameraSettings?: ((camera: CameraSummary, remove?: boolean) => (() => void) | undefined) | undefined;
  /** A camera to show on Live, such as one just saved. */
  watchSelection?: StreamRef | undefined;
  /** Asks to reset the source of a stream, after its own confirmation. */
  onReconnect?: ((ref: StreamRef) => void) | undefined;
  /** A reset whose outcome is not known yet keeps Reconnect on offer. */
  recoveryPending?: StreamRef | undefined;
  /**
   * For a camera this person can change, as cameraSettings decides, opens the
   * settings on its page; the function that returns closes them.
   */
  openCamera?: ((camera: CameraSummary) => (() => () => void) | undefined) | undefined;
  /** The open camera page's settings, once they are that camera's. */
  cameraPage?: CameraPage | undefined;
  viewpointPicker?: PlayerViewpoints | undefined;
  /** Clips and talk under the player; talk waits while the list is stale. */
  playerTools?: ((camera: CameraSummary, stream: StreamSummary, epoch: string | undefined, live: boolean, stale: boolean) => ComponentChildren) | undefined;
}
/**
 * A camera page's settings: its sections' state and actions, or while another
 * camera's change is open, that camera.
 */
export interface CameraPage {
  id: string;
  sections?: ManagementFormProps | undefined;
  held?: string | undefined;
  adding?: boolean | undefined;
}
/** main.tsx starts it empty. */
export type ManagementStore = Store<ManagementState>;
