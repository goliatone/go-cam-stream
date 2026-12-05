import type { CameraSummary } from "../../services/contracts";
import { linkFor } from "../../services/links";
import { href } from "../../shell/router";
import { Button, buttonClass } from "../../ui/button";
import { CameraThumb } from "../../ui/camera-thumb";
import { columnsStyle, panelStyle } from "../../ui/page-layout";
import { stores } from "../../stores/store";

export function Done({ camera, tapo, creatorOnly, onAnother, onShortcuts }: {
  camera: CameraSummary;
  tapo: boolean;
  creatorOnly: boolean;
  onAnother(): void;
  onShortcuts(): void;
}) {
  return <section class="camera-body" aria-label="Camera saved">
    <div class="camera-body" style={{ ...columnsStyle, ...panelStyle }}>
      <CameraThumb source={stores?.playback.previewFor(camera.id) ?? { kind: "none" }} />
      <div class="camera-body">
        <h2>{camera.name} is saved</h2>
        <p>The connection check passed. {creatorOnly && "Only you can see this camera."}</p>
        <div class="dialog-actions">
          <a class={buttonClass("primary")} href={linkFor(camera)}>Watch now</a>
          <a class={buttonClass()} href={href("camera", camera.id)}>Open camera page</a>
        </div>
      </div>
    </div>
    <div class="drawer-row">
      {(tapo || camera.can_configure_movement) && <a class={buttonClass()} href={href("camera_pan_tilt", camera.id)}>Set up pan &amp; tilt</a>}
      <Button onClick={onAnother}>Add another camera</Button>
      <Button kind="ghost" onClick={onShortcuts}>Keyboard shortcuts</Button>
    </div>
  </section>;
}
