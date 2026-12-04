import type { ComponentChildren } from "preact";
import type { CameraSummary } from "../services/contracts";
import type { RouteName } from "../shell/router";
import type { ManagementView } from "./camera-management";
import { mediaLabel } from "./status";

/** A camera page's tabs, named by the routes that show them. */
export type CameraTab = Extract<RouteName, "camera" | "camera_connection" | "camera_pan_tilt">;
export const tabLabels: Record<CameraTab, string> = {
  camera: "Overview",
  camera_connection: "Connection",
  camera_pan_tilt: "Pan & tilt",
};

/**
 * The tabs a camera's page has, each holding at least one of the drawer's
 * sections under the drawer's conditions. Without the management view, only
 * Overview. Connection is for a camera the manager added; Pan & tilt for one
 * that moves or can set up movement, or one the manager added once its
 * settings are read.
 */
export function cameraTabs(camera: CameraSummary, view?: ManagementView): CameraTab[] {
  const editable = Boolean(view && camera.can_update_credentials);
  const moves = view && (camera.can_configure_movement || camera.can_move || (editable && view.settings));
  return ["camera", ...(editable ? ["camera_connection" as const] : []), ...(moves ? ["camera_pan_tilt" as const] : [])];
}

/** The camera's status, where it connects to and what fixes it. */
export function CameraStatus({ label, address, children }: { label: string; address?: string | undefined; children?: ComponentChildren }) {
  return (
    <section class="drawer-section" aria-labelledby="camera-status">
      <h2 id="camera-status">Status</h2>
      <dl class="drawer-facts">
        <div>
          <dt>Status</dt>
          <dd>{label}</dd>
        </div>
        {address && (
          <div>
            <dt>Connects to</dt>
            <dd>{address}</dd>
          </div>
        )}
      </dl>
      {children}
    </section>
  );
}

/** What the camera list says of a camera's streams. */
export function CameraAbout({ camera: { streams } }: { camera: CameraSummary }) {
  return (
    <section class="drawer-section" aria-labelledby="camera-about">
      <h2 id="camera-about">About</h2>
      <dl class="drawer-facts">
        <div>
          <dt>{streams.length > 1 ? "Streams" : "Stream"}</dt>
          <dd>{streams.map((item) => item.name).join(", ") || "No supported streams"}</dd>
        </div>
        {streams.length > 0 && (
          <div>
            <dt>Media</dt>
            <dd>{[...new Set(streams.map((item) => mediaLabel(item.capabilities)))].join(", ")}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}
