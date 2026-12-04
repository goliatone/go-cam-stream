import type { ComponentChildren } from "preact";
import type { CameraSummary, StreamStatus, StreamSummary } from "../../services/contracts";
import { FocusIcon, GridIcon, SettingsIcon } from "../../components/icon";
import { duration, useTick, type ViewState } from "../../components/status";
import { stateLabels } from "../../services/copy";
import { href, liveQuery } from "../../shell/router";
import { buttonClass } from "../../ui/button";
import { StatusPill } from "../../ui/status-pill";

/** Status updates that stop for this long, while the page asks, warn. */
const STALE_MS = 10000;

/**
 * The strip atop Live and the wall: the screen's heading, on Live the camera's
 * facts and its stream choice, then the actions, which wrap below on a narrow
 * screen.
 */
export function StatusStrip({
  heading,
  children,
  actions,
}: {
  heading: ComponentChildren;
  children?: ComponentChildren;
  actions?: ComponentChildren;
}) {
  return (
    <header class="topbar">
      <h1 class="view-title">{heading}</h1>
      {children}
      <div class="info-actions">{actions}</div>
    </header>
  );
}

/** Single and Wall, Live's two views. Single returns to the camera last played. */
export function ViewSwitch({ wall = false }: { wall?: boolean }) {
  return (
    <nav class="segmented view-switch" aria-label="View">
      <a class="segment" href={`/live${liveQuery}`} aria-current={wall ? undefined : "page"} aria-keyshortcuts="g">
        <FocusIcon />
        Single
      </a>
      <a class="segment" href="/live/wall" aria-current={wall ? "page" : undefined} aria-keyshortcuts="g">
        <GridIcon />
        Wall
      </a>
    </nav>
  );
}

/**
 * The camera's page, where those who manage cameras change its settings. A
 * phone's strip shows only its icon, so the label also names it.
 */
export function CameraPageLink({ camera, manager }: { camera: CameraSummary; manager: boolean }) {
  const label = manager ? "Camera settings" : "Camera details";
  return (
    <a class={buttonClass()} href={href("camera", camera.id)} aria-label={label}>
      <SettingsIcon />
      <span>{label}</span>
    </a>
  );
}

// The camera on screen: its status, for those who manage cameras its viewers
// once the server reports them, how fresh that is, and the stream choice when
// there is one. The strip's heading names the camera; the sheet names it here.
export function CameraDetails({
  id,
  camera,
  stream,
  view,
  mine,
  manager,
  named = false,
  status,
  statusAt,
  observingSince,
  onChange,
}: {
  id: string;
  camera: CameraSummary;
  stream: StreamSummary;
  view: ViewState;
  mine: boolean;
  manager: boolean;
  named?: boolean;
  status: StreamStatus | undefined;
  statusAt: number | undefined;
  observingSince: number | undefined;
  onChange: (stream_id: string) => void;
}) {
  // A count observed before this page connected still includes it.
  const viewers =
    !manager || status?.viewers == null
      ? undefined
      : mine
        ? Math.max(status.viewers, 1)
        : status.viewers;
  return (
    <>
      <div class="camera-facts">
        {named && <strong>{camera.name}</strong>}
        {view.label !== stateLabels.unknown && <StatusPill view={view} />}
        {viewers !== undefined && (
          <span>
            {!viewers
              ? "No one watching"
              : mine && viewers === 1
                ? "Only you watching"
                : `${viewers} watching`}
          </span>
        )}
        <Freshness at={statusAt} since={observingSince} />
      </div>
      {camera.streams.length > 1 && (
        <div class="stream-select">
          <label for={id}>Stream</label>
          <select
            id={id}
            value={stream.id}
            onChange={(event) => onChange(event.currentTarget.value)}
          >
            {camera.streams.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  );
}

// How current the status is, timed on this device: server observation times
// may be skewed against its clock. It warns only once the page has asked for a
// whole window without an update, so a page shown again does not warn while
// its first new request runs.
function Freshness({
  at,
  since,
}: {
  at: number | undefined;
  since: number | undefined;
}) {
  useTick(at !== undefined || since !== undefined);
  const now = performance.now();
  const age = at === undefined ? undefined : now - at;
  const quiet = since === undefined ? 0 : now - Math.max(at ?? since, since);
  if (quiet >= STALE_MS)
    return <span class="stale">No update for {duration(age ?? quiet)}</span>;
  if (age === undefined) return null;
  return <span>Updated {age < 3000 ? "just now" : `${duration(age)} ago`}</span>;
}
