import type { ComponentChildren } from "preact";
import type { CameraSummary } from "../services/contracts";
import type { RouteName } from "../shell/router";
import type { ManagementView } from "../services/management-view";
import { mediaLabel } from "./status";
import { panelStyle } from "../ui/page-layout";

/** A camera page's tabs, named by the routes that show them. */
export type CameraTab = Extract<RouteName, "camera" | "camera_connection" | "camera_pan_tilt" | "camera_patrol">;
export const tabLabels: Record<CameraTab, string> = {
  camera: "Overview",
  camera_connection: "Connection",
  camera_pan_tilt: "Pan & tilt",
  camera_patrol: "Patrol",
};

/**
 * The tabs a camera's page has, each holding at least one of the drawer's
 * sections under the drawer's conditions. Without the management view, only
 * Overview. Connection is for a camera the manager added; Pan & tilt for one
 * that moves or can set up movement, or one the manager added once its
 * settings are read.
 */
export function cameraTabs(camera: CameraSummary, view?: ManagementView, configured = false, patrol = false): CameraTab[] {
  const editable = Boolean(view && camera.can_update_credentials);
  const moves = view && (camera.can_configure_movement || camera.can_move || (editable && view.settings));
  const tabs: CameraTab[] = ["camera"];
  if (editable || configured) tabs.push("camera_connection");
  if (moves) tabs.push("camera_pan_tilt");
  if (patrol) tabs.push("camera_patrol");
  return tabs;
}

/** The camera's status, where it connects to and what fixes it. */
export function CameraStatus({ label, address, health, children }: { label: string; address?: string | undefined; health?: boolean; children?: ComponentChildren }) {
  return (
    <section class="drawer-section" style={health ? panelStyle : undefined} aria-labelledby="camera-status">
      <h2 id="camera-status">{health ? "Health" : "Status"}</h2>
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
export function CameraAbout({ camera: { streams }, panel }: { camera: CameraSummary; panel?: boolean }) {
  return (
    <section class="drawer-section" style={panel ? panelStyle : undefined} aria-labelledby="camera-about">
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
