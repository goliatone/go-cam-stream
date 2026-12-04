import { CameraGrid } from "../../components/camera-grid";
import { linkFor, parseLink, resolveSelection } from "../../services/links";
import { liveQuery, navigate } from "../../shell/router";
import { stores, useStore } from "../../stores/store";
import { StaleNotice } from "./camera-panel";
import { CatalogMessage } from "./live";
import { StatusStrip, ViewSwitch } from "./status-strip";

/**
 * The wall: every camera as a tile with the last frame this page played of
 * it. It plays nothing, so it holds no viewer slot; a tile opens its camera on
 * Live, and the camera last played keeps its stream.
 */
export function Wall() {
  const { catalog: list, playback } = stores;
  const { catalog, loading, error, stale } = useStore(list);
  // Each frame kept publishes, so the tiles show it.
  useStore(playback);
  const { onAddCamera } = useStore(stores.management);
  const cameras = error || loading ? [] : catalog.cameras;
  const last = resolveSelection(cameras, parseLink(liveQuery));
  return (
    <div class="app" data-norail="" data-view="grid">
      <StatusStrip heading="All cameras" actions={cameras.length > 1 && <ViewSwitch wall />} />
      <main id="viewer" tabIndex={-1}>
        {stale && <StaleNotice refresh={list.refresh} />}
        {loading && !error ? (
          <p role="status">Loading cameras…</p>
        ) : cameras.length ? (
          <CameraGrid
            cameras={cameras}
            selected={last}
            previewFor={playback.previewFor}
            onSelect={({ camera_id }) =>
              navigate(
                camera_id === last?.camera_id
                  ? `/live${liveQuery}`
                  : linkFor(cameras.find((item) => item.id === camera_id)!),
              )
            }
          />
        ) : (
          <CatalogMessage error={error} onAddCamera={onAddCamera && (() => onAddCamera())} />
        )}
      </main>
    </div>
  );
}
