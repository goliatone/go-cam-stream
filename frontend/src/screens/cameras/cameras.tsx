import { PlusIcon } from "../../components/icon";
import type { CameraScreenProps } from "../../shell/lazy-screen";
import { href } from "../../shell/router";
import { stores, useStore } from "../../stores/store";
import { statusFor } from "../../stores/status";
import { Button } from "../../ui/button";
import { CameraThumb } from "../../ui/camera-thumb";
import { StatusPill } from "../../ui/status-pill";

/**
 * Cameras: every camera in the list with its status, each a link to its page,
 * and Add camera for those who can manage cameras. The shell shows the list's
 * failure and its first step instead. web-redesign-camera-pages replaces this
 * list.
 */
export default function Cameras({ notice }: CameraScreenProps) {
  const { catalog: list, playback, management } = stores;
  const { catalog, loading } = useStore(list);
  const { viewer } = useStore(playback);
  const { onAddCamera } = useStore(management);
  const cameras = loading ? [] : catalog.cameras;
  const add = onAddCamera && (() => onAddCamera());
  return (
    <main id="viewer" class="camera-page" tabIndex={-1}>
      <div class="page-head">
        <h1 class="view-title">Cameras</h1>
        {add && cameras.length > 0 && (
          <Button kind="primary" icon={PlusIcon} onClick={add}>
            Add camera
          </Button>
        )}
      </div>
      {notice}
      {loading ? (
        <div role="status" aria-busy="true">
          <span class="sr-only">Loading cameras</span>
          {[0, 1, 2].map((row) => (
            <div key={row} class="row-skeleton" aria-hidden="true">
              <span class="skeleton" />
              <span class="skeleton" />
            </div>
          ))}
        </div>
      ) : (
        <ul class="camera-list">
          {cameras.map((camera) => {
            const { badge, shown, dim } = statusFor(camera, viewer);
            return (
              <li key={camera.id}>
                <a class={dim ? "camera-choice dim" : "camera-choice"} href={href("camera", camera.id)}>
                  <CameraThumb source={playback.previewFor(camera.id)} size="row" />
                  <span class="camera-label">
                    <strong>{camera.name}</strong>
                    {!camera.streams.length ? (
                      <span class="small">No supported streams</span>
                    ) : (
                      shown && <StatusPill view={badge} />
                    )}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
