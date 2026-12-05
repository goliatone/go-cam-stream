import type { CameraSettingsContext } from "../components/camera-sections";
import type { CameraChange, CameraSettings, Credentials, DraftInput, DraftReview, ManagementErrorCode, SaveCameraResponse, TestResult } from "./contracts";
import type { SetupPreset } from "./management-storage";

export type ManagementPhase = "editing" | "importing" | "review" | "testing" | "saving" | "saved" | "recovering" | "canceled";
export interface ManagementView {
  phase: ManagementPhase;
  draft?: DraftReview | undefined;
  setupPreset?: SetupPreset | undefined;
  test?: TestResult | undefined;
  saved?: SaveCameraResponse | undefined;
  error?: ManagementErrorCode | undefined;
  busy?: boolean;
  storageReady: boolean;
  unresolved?: boolean;
  /** Recovery is finding out whether a save went through. */
  checkingSave?: boolean;
  canAbandon?: boolean;
  canRetrySave?: boolean;
  /** The saved camera whose page shows its settings, and what a link to it asked for. */
  credentialTarget?: { id: string; name?: string | undefined; movement?: boolean; remove?: boolean } | undefined;
  /** That camera's saved name and address, for the manager who added it. */
  settings?: CameraSettings | undefined;
  /** The last rename or removal, once confirmed. */
  change?: CameraChange | undefined;
  duplicateCamera?: string | undefined;
}
export interface ManagementActions {
  submit(input: DraftInput, setupPreset?: SetupPreset): void;
  importFiles(yaml: File, env?: File): void;
  test(video: HTMLVideoElement): void;
  cancelTest(): void;
  save(): void;
  recover(): void;
  cancel(): void | Promise<boolean>;
  close(): void;
  abandon?(): void;
  retrySave?(): void;
  watch(cameraID: string): void;
  submitCredentials?(credentials: Credentials): void;
  /** Checks and saves an address or sign-in change in one step, stopping everyone's playback first with stop. */
  checkAndSave?(video: HTMLVideoElement, credentials?: Credentials, endpoint?: string, stop?: boolean): void;
  rename?(name: string): void;
  /** With stop, the removal ends everyone's playback of the camera. */
  remove?(stop: boolean): void;
  openSettings?(cameraID: string, movement?: boolean): void;
  /** Starts another camera once one is saved. */
  reset?(): void;
  switchConnection?(): Promise<boolean>;
}
export type ManagementMode = "manual" | SetupPreset | "import";
export interface ManagementFormProps { view: ManagementView; actions: ManagementActions; mode?: ManagementMode | undefined; settings?: CameraSettingsContext | undefined }
