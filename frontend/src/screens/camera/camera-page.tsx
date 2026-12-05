import { useEffect, useRef } from "preact/hooks";
import { CameraAbout, CameraStatus, cameraTabs, tabLabels, type CameraTab } from "../../components/camera-tabs";
import { useOptional } from "../../components/lazy-management";
import { linkFor } from "../../services/links";
import { pageTitle, showPageState } from "../../services/page-meta";
import type { CameraScreenProps } from "../../shell/lazy-screen";
import { href, place } from "../../shell/router";
import { stores, useStore } from "../../stores/store";
import { ownerLabels } from "../cameras/cameras";
import { useSummaries } from "../../stores/summaries";
import { statusFor } from "../../stores/status";
import { Button, buttonClass } from "../../ui/button";
import { Callout } from "../../ui/callout";
import { CameraThumb } from "../../ui/camera-thumb";
import { StatusPill } from "../../ui/status-pill";
import { Tabs } from "../../ui/tabs";
import { NotAvailable } from "./not-available";

const loadSections = () => import("../../components/camera-sections").then((module) => ({ default: module.default }));

/**
 * A camera's page: its name and status above its tabs, each tab at its own
 * address. For those who can change the camera the tabs hold the Settings
 * drawer's sections, which load on the first visit; anyone else reads what
 * the camera list already tells them. A camera outside that list shows the
 * not-available view, as it does once removed while its page is open.
 */
export default function CameraPage({ notice }: CameraScreenProps) {
  const { name, camera: id } = useStore(place);
  const { catalog, loading } = useStore(stores.catalog);
  const { viewer } = useStore(stores.playback);
  const { openCamera, cameraPage, canAdd } = useStore(stores.management);
  const summaries = useSummaries(catalog.revision);
  const camera = loading ? undefined : catalog.cameras.find((item) => item.id === id);
  const page = camera && cameraPage?.id === camera.id ? cameraPage : undefined;
  const sections = page?.sections;
  const summary = summaries?.cameras.find(row => row.camera_id === id);
  const number = camera ? catalog.cameras.indexOf(camera) + 1 : 0;
  const endpoint = sections?.view.settings?.endpoint;
  let connectionHost: string | undefined;
  if (endpoint) {
    try { connectionHost = new URL(endpoint).host; } catch {}
  }
  const tabs = camera ? cameraTabs(camera, sections?.view,
    Boolean(canAdd && (summary?.source === "configuration" || sections?.view.settings?.configured_in_yaml)),
    Boolean(canAdd && (summary?.patrol || camera.can_move || camera.can_configure_movement))) : [];
  // An address for a tab the camera does not have shows Overview.
  const tab = tabs.includes(name as CameraTab) ? (name as CameraTab) : "camera";
  const open = camera && openCamera?.(camera);
  const { Content: Sections, failed } = useOptional(loadSections, Boolean(open));
  const seen = useRef(false);
  if (camera) seen.current = true;

  useEffect(() => open?.(), [camera?.id, Boolean(open)]);
  useEffect(() => {
    showPageState(
      pageTitle(camera?.name ?? (loading ? "Cameras" : "Camera not available"), camera && tabLabels[tab]),
      null,
    );
  }, [camera?.name, tab, loading]);

  if (loading)
    return (
      <main id="viewer" class="camera-page" tabIndex={-1} aria-busy="true">
        <h1>
          <span class="skeleton title-skeleton" aria-hidden="true" />
          <span class="sr-only">Camera</span>
        </h1>
      </main>
    );
  if (!camera) return <NotAvailable focus={seen.current} />;
  const { badge, shown } = statusFor(camera, viewer);
  const held = page?.held && catalog.cameras.find((item) => item.id === page.held);
  const retry = location.pathname + location.search;
  return (
    <main id="viewer" class="camera-page" tabIndex={-1}>
      <div class="small"><a href={href("cameras")}>Cameras</a> / {camera.name}</div>
      <div class="page-head">
        <CameraThumb source={stores.playback.previewFor(camera.id)} size="row" />
        <h1 class="view-title">{camera.name}</h1>
        {shown && <StatusPill view={badge} />}
        {number > 0 && number <= 9 && <kbd aria-label={`Camera key ${number}`}>{number}</kbd>}
        {canAdd && summary && <span class="small">{summary.viewers} watching · Added by {ownerLabels[summary.added_by]}</span>}
        {canAdd && connectionHost && <span class="small">{connectionHost}</span>}
        {canAdd && sections?.settings?.reconnect && <Button onClick={sections.settings.reconnect}>Reconnect</Button>}
        {camera.streams.length > 0 && (
          <a class={buttonClass("primary")} href={linkFor(camera)}>
            Watch
          </a>
        )}
      </div>
      {notice}
      {tabs.length > 1 && (
        <Tabs
          label="Camera"
          tabs={tabs.map((item) => ({ href: href(item, camera.id), label: tabLabels[item], current: item === tab }))}
        />
      )}
      {sections && Sections ? (
        <Sections key={camera.id} tab={tab} statusLabel={badge.label} {...sections} settings={{ ...sections.settings, reconnect: canAdd ? undefined : sections.settings?.reconnect, summary }} />
      ) : open && !failed && !page?.held ? (
        <p class="sr-only" role="status">
          Loading the camera’s settings…
        </p>
      ) : (
        <>
          {failed && (
            <Callout tone="danger" role="alert" action={<a class={buttonClass()} href={retry} target="_self">Try again</a>}>
              Couldn’t load this camera’s settings.
            </Callout>
          )}
          {page?.adding && <Callout tone="warning" action={<a class={buttonClass()} href={href("add")}>Resume Add Camera</a>}>
            Finish or cancel the new camera draft to make changes here.
          </Callout>}
          {held && (
            <Callout tone="warning" action={<a class={buttonClass()} href={href("camera", held.id)}>Open {held.name}</a>}>
              {`A change to ${held.name} is still open. Finish or cancel it before changing this camera.`}
            </Callout>
          )}
          <CameraStatus label={badge.label} />
          <CameraAbout camera={camera} />
        </>
      )}
    </main>
  );
}
