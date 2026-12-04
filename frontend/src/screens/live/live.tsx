import { useEffect, useRef, useState } from "preact/hooks";
import type { CameraSummary, ErrorBody, StreamRef } from "../../services/contracts";
import { CameraLinks, type CameraAction } from "../../components/camera-selector";
import { CameraIcon, CloseIcon, RefreshIcon } from "../../components/icon";
import { Player } from "../../components/player";
import { ErrorDetails } from "../../components/status";
import { errorCopy, stateLabels } from "../../services/copy";
import { Button } from "../../ui/button";
import { linkFor, parseLink, resolveSelection, withView } from "../../services/links";
import { pageTitle, showPageState } from "../../services/page-meta";
import { closeDialog, openDialog } from "../../services/shortcuts";
import { navigate, place } from "../../shell/router";
import { stores, useStore } from "../../stores/store";
import { sessionView } from "../../stores/status";
import { CameraPanel, StaleNotice, usePanel } from "./camera-panel";
import { CameraDetails, CameraPageLink, StatusStrip, ViewSwitch } from "./status-strip";

const sameStream = (a: StreamRef, b: StreamRef) =>
  a.camera_id === b.camera_id && a.stream_id === b.stream_id;

/**
 * What a screen of cameras shows instead when the list failed or is empty:
 * the failure with a retry, or the first step.
 */
export function CatalogMessage({
  error,
  onAddCamera,
  children,
}: {
  error: ErrorBody | undefined;
  onAddCamera: (() => void) | undefined;
  children?: preact.ComponentChildren;
}) {
  return error ? (
    <div class="catalog-message" role="alert">
      <CameraIcon />
      <h2>{errorCopy[error.code].title}</h2>
      <p>{errorCopy[error.code].detail}</p>
      {error.retryable && (
        <Button kind="primary" onClick={stores.catalog.reload}>
          Try again
        </Button>
      )}
      <ErrorDetails code={error.code} where={[]} />
    </div>
  ) : (
    <div class="catalog-message" role="status">
      <CameraIcon />
      {onAddCamera ? (
        <>
          <h2>Add your first camera</h2>
          <Button kind="primary" onClick={onAddCamera}>Add Camera</Button>
        </>
      ) : (
        <>
          <h2>No cameras yet</h2>
          <p>Ask your Camstream administrator for camera access.</p>
        </>
      )}
      {children}
    </div>
  );
}

/**
 * Live: one camera, chosen by the address, under the strip that names it and
 * beside the panel of every camera.
 */
export function Live() {
  const { catalog: list, playback, management: manage } = stores;
  const { catalog, loading, error, stale } = useStore(list);
  const { viewer } = useStore(playback);
  const { search } = useStore(place);
  const {
    onAddCamera, cameraSettings, onReconnect, recoveryPending, viewpointPicker, playerTools,
  } = useStore(manage);
  const [open, toggle] = usePanel();
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheet = useRef<HTMLDialogElement>(null);
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const viewerRoot = useRef<HTMLElement>(null);
  // Resolve against the current filtered catalog on every render. Never retain a removed scope.
  const cameras = error || loading ? [] : catalog.cameras;
  const selected = resolveSelection(cameras, parseLink(search));
  const camera = cameras.find((item) => item.id === selected?.camera_id);
  const stream = camera?.streams.find(
    (item) => item.id === selected?.stream_id,
  );
  const current =
    selected && viewer && sameStream(selected, viewer.selection)
      ? viewer
      : undefined;
  const status =
    current?.status?.stream_id === stream?.id ? current?.status : undefined;
  const statusAt = status && current?.statusAt;
  const observingSince = current?.observingSince;
  const presentation = current?.presentation ?? { state: "unknown" as const };
  const view = sessionView(presentation);
  // "Status unknown" adds nothing to a tab title.
  const word = view.label === stateLabels.unknown ? undefined : view.label;
  const noRail = Boolean(error) || (!loading && !cameras.length);
  // Only those who can manage cameras see how many watch one.
  const manager = Boolean(onAddCamera);
  const others = cameras.some(
    (item) => item.id !== camera?.id && item.streams.length > 0,
  );
  // This page holds one of the stream's viewer slots.
  const mine = presentation.state === "playing" || presentation.state === "reconnecting";
  const link = camera && linkFor(camera, stream?.id);

  // The playback store plays the camera on screen: the one the address asks
  // for, else the first that can play, and the next after a revocation. Leaving
  // Live ends the session after keeping its frame.
  useEffect(() => {
    playback.select(selected);
  }, [selected?.camera_id, selected?.stream_id]);
  useEffect(() => () => playback.select(undefined), []);
  // The address names the view on screen without adding a history entry.
  // Loading, denied and empty states leave it alone, so a reload retries it.
  useEffect(() => {
    const next = link && location.pathname === "/live" && withView(location.href, link);
    if (next && next !== location.href) navigate(next, true);
  }, [link, search]);
  useEffect(() => {
    if (camera) showPageState(pageTitle(camera.name, word), view.tone);
    else showPageState(pageTitle(), error ? "danger" : null);
  }, [camera?.name, word, view.tone, Boolean(error)]);

  useEffect(() => () => clearTimeout(noticeTimer.current), []);
  // The camera on screen can leave the list, removed or no longer shared. The
  // next playable camera takes its place, and the page says why. A reload or a
  // failed list in between keeps the camera that was on screen.
  const shown = useRef<CameraSummary | undefined>(undefined);
  useEffect(() => {
    if (loading || error) return;
    const gone = shown.current;
    if (gone && !cameras.some((item) => item.id === gone.id))
      tell(`${gone.name} was removed from the camera list.`);
    shown.current = camera;
  }, [camera, cameras, loading, Boolean(error)]);

  // Each camera or stream chosen here adds a history entry, so back returns
  // to the one before.
  function select(next: StreamRef) {
    const choice = cameras.find((item) => item.id === next.camera_id);
    if (choice && !(selected && sameStream(selected, next)))
      navigate(withView(location.href, linkFor(choice, next.stream_id)));
  }
  // A row names a camera; choosing the one on screen keeps its stream.
  function choose(next: StreamRef) {
    const root = viewerRoot.current;
    // Switching replaces the player. Focus on one of its controls, or on the
    // sheet the Cameras button opened, would fall back to the page.
    const keepFocus =
      sheetOpen || Boolean(root?.contains(document.activeElement));
    hideCameras();
    if (next.camera_id === selected?.camera_id) return;
    select(next);
    if (keepFocus) root?.focus({ preventScroll: true });
  }
  function showCameras() {
    setSheetOpen(true);
    openDialog(sheet.current);
  }
  function hideCameras() {
    closeDialog(sheet.current);
    setSheetOpen(false);
  }
  // A closed dialog returns focus to the control that opened it. A camera or
  // stream switch may have replaced that control along with the player; keep
  // focus in the viewer rather than on the page.
  function dialogClosed() {
    const active = document.activeElement;
    if (!active || active === document.body)
      viewerRoot.current?.focus({ preventScroll: true });
  }
  const chooseStream = (stream_id: string) =>
    camera && select({ camera_id: camera.id, stream_id });
  // The stream whose source Reconnect resets: for the camera on screen, the
  // stream it shows; for another, the first whose source needs it.
  function needsReconnect(item: CameraSummary): StreamRef | undefined {
    const found = (item.id === camera?.id && stream ? [stream] : item.streams).find(
      (one) =>
        one.can_reconnect &&
        (one.recovery_required ||
          (recoveryPending?.camera_id === item.id &&
            recoveryPending.stream_id === one.id)),
    );
    return found && { camera_id: item.id, stream_id: found.id };
  }
  function tell(text: string) {
    clearTimeout(noticeTimer.current);
    setNotice(text);
    noticeTimer.current = setTimeout(() => setNotice(""), 4000);
  }
  function copyLink(item: CameraSummary) {
    const href = new URL(linkFor(item), location.href).href;
    // Pages without a secure origin have no clipboard.
    void (navigator.clipboard?.writeText(href) ?? Promise.reject()).then(
      () => tell(`Copied the link to ${item.name}.`),
      () => tell("Couldn’t copy the link. Open the camera and copy the page address."),
    );
  }
  const menu = (item: CameraSummary): CameraAction[] => {
    const ref = onReconnect && needsReconnect(item);
    const settings = cameraSettings?.(item);
    const remove = item.can_remove && cameraSettings?.(item, true);
    return [
      ...(settings ? [["Settings", settings] as const] : []),
      ...(ref ? [["Reconnect", () => onReconnect(ref)] as const] : []),
      ["Copy link", () => copyLink(item)],
      ...(remove ? [["Remove camera…", () => { hideCameras(); remove(); }] as const] : []),
    ];
  };
  // Reconnect comes and goes before the camera's page and the switch, which
  // end the strip and the sheet in fixed places. The switch ends the strip on
  // the wall too, so it stays put between the two views.
  const reconnect = camera && onReconnect && needsReconnect(camera);
  const actions = (views: boolean) => (
    <>
      {reconnect && (
        <Button icon={RefreshIcon} onClick={() => { hideCameras(); onReconnect(reconnect); }}>
          Reconnect
        </Button>
      )}
      {camera && <CameraPageLink camera={camera} manager={manager} />}
      {views && cameras.length > 1 && <ViewSwitch />}
    </>
  );
  const details = (id: string, named = false) =>
    camera &&
    stream && (
      <CameraDetails
        id={id}
        named={named}
        camera={camera}
        stream={stream}
        view={view}
        mine={mine}
        manager={manager}
        status={status}
        statusAt={statusAt}
        observingSince={observingSince}
        onChange={chooseStream}
      />
    );

  return (
    <div
      class="app"
      data-rail={open ? "open" : "collapsed"}
      {...(noRail ? { "data-norail": "" } : {})}
    >
      <StatusStrip
        heading={
          loading ? (
            <>
              <span class="skeleton title-skeleton" aria-hidden="true" />
              <span class="sr-only">Camera viewer</span>
            </>
          ) : (
            (camera?.name ?? "Camera viewer")
          )
        }
        actions={actions(true)}
      >
        {details("stream-select")}
      </StatusStrip>
      <main id="viewer" ref={viewerRoot} tabIndex={-1} data-player-root="">
        {loading && !error ? (
          // The same layout as the player, so nothing jumps when cameras arrive.
          <div class="stage-skeleton" role="status" aria-busy="true">
            <div class="sr-only">
              <h2>Loading cameras</h2>
              <p>Finding the cameras you can watch.</p>
            </div>
          </div>
        ) : noRail ? (
          <CatalogMessage error={error} onAddCamera={onAddCamera && (() => onAddCamera())}>
            {stale && <StaleNotice refresh={list.refresh} />}
          </CatalogMessage>
        ) : camera && stream ? (
          <Player
            key={JSON.stringify([camera.id, stream.id])}
            cameraName={camera.name}
            stream={stream}
            presentation={presentation}
            viewpoints={stream.capabilities.video && viewpointPicker
              ? { ...viewpointPicker, camera: camera.id, revision: catalog.revision } : undefined}
            reloadHref={link!}
            onCameras={showCameras}
            {...(others ? { onChooseCamera: showCameras } : {})}
          >
            {playerTools?.(camera, stream, catalog.revision?.runtime_epoch,
              status?.state === "playing" && presentation.state === "playing" && !presentation.paused, stale)}
          </Player>
        ) : (
          <div class="catalog-message" role="status">
            <h2>No supported streams</h2>
            <p>These cameras have no streams this viewer can play.</p>
          </div>
        )}
      </main>
      {!noRail && (
        <CameraPanel
          open={open}
          onToggle={toggle}
          count={loading ? undefined : cameras.length}
          stale={stale}
          refresh={list.refresh}
        >
          {loading ? (
            <div aria-hidden="true">
              {[0, 1, 2].map((row) => (
                <div key={row} class="row-skeleton">
                  <span class="skeleton" />
                  <span class="skeleton" />
                </div>
              ))}
            </div>
          ) : (
            <CameraLinks
              cameras={cameras}
              selected={selected}
              view={view}
              onSelect={choose}
              titles={!open}
              actions={menu}
              previewFor={playback.previewFor}
            />
          )}
        </CameraPanel>
      )}
      <dialog
        ref={sheet}
        class="dialog camera-sheet"
        aria-labelledby="sheet-title"
        onClose={() => {
          setSheetOpen(false);
          dialogClosed();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) hideCameras();
        }}
      >
        <div class="dialog-inner">
          <div class="dialog-head">
            <h2 id="sheet-title">Cameras</h2>
            <Button
              kind="ghost"
              icon={CloseIcon}
              aria-label="Close"
              onClick={hideCameras}
            />
          </div>
          {/* Where the page shows only the player, the stream choice and
              its details live here too. */}
          {sheetOpen && camera && stream && (
            <div class="sheet-stream">
              {details("sheet-stream-select", true)}
              <div class="info-actions">{actions(false)}</div>
            </div>
          )}
          {sheetOpen && stale && <StaleNotice refresh={list.refresh} />}
          {sheetOpen && (
            <CameraLinks
              cameras={cameras}
              selected={selected}
              view={view}
              onSelect={choose}
              actions={menu}
              previewFor={playback.previewFor}
            />
          )}
        </div>
      </dialog>
      <p class="toast" role="status">{notice}</p>
    </div>
  );
}
