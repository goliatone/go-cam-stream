import { useEffect, useRef, useState } from "preact/hooks";
import type { CameraSummary, CatalogRevision, ManagedCameraSummary } from "../services/contracts";
import type { ManagementClient } from "../services/management-api";
import { draftWarnings, managementMessage } from "../services/management-copy";
// Add Camera's chunk carries the connection check for both.
import { ConnectionCheck } from "./connection-check";
import type { ManagementFormProps } from "../services/management-view";
import type { CameraTab } from "./camera-tabs";
import { Overview } from "../screens/camera/overview";
import { lazyDialog, useOptional } from "./lazy-management";
import type { MovementSettingsProps } from "./movement-settings";
import type { SpeakerSettingsProps } from "./speaker-settings";
import type { ViewpointSettingsProps } from "./viewpoint-settings";
import { describeView } from "./status";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { Field } from "../ui/field";
import { Checkbox } from "../ui/choice";
import { columnsStyle, panelStyle } from "../ui/page-layout";

/** What the page knows about the camera its sections change. */
export interface CameraSettingsContext {
  camera?: CameraSummary | undefined;
  /** People watching any of its streams, once the server says. */
  viewers?: number | undefined;
  summary?: ManagedCameraSummary | undefined;
  stopPlayback?: (() => void) | undefined;
  /** Opens Reconnect for the camera's source; set only when the source needs it. */
  reconnect?: (() => void) | undefined;
  controls?: { client: ManagementClient; onSaved(revision?: CatalogRevision): Promise<void> } | undefined;
  catalogRevision?: CatalogRevision | undefined;
  viewpointScope?: string | undefined;
}
/**
 * A camera page's sections, with the tab on show and the status its page
 * shows, so the two never disagree.
 */
export type CameraSectionsProps = ManagementFormProps & { tab: CameraTab; statusLabel?: string };

type Section = "name" | "connection" | "remove";
/** How often the page asks how many people watch its camera. */
const VIEWERS_MS = 4000;
const people = (n: number) => n === 1 ? "1 person" : `${n} people`;
/** "3 people are watching". The page itself plays nothing. */
const watchers = (n: number) => `${people(n)} ${n === 1 ? "is" : "are"} watching`;
const LOCAL = /^rtsps?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i;
const MovementSettings = lazyDialog<MovementSettingsProps>(() => import("./movement-settings"), props => props.onClose());
const loadMovementPreview = () => import("../screens/camera/pan-tilt");
const loadPatrol = () => import("../screens/camera/patrol");
const ViewpointSettings = lazyDialog<ViewpointSettingsProps & { onClose(): void }>(() => import("./viewpoint-settings"), props => props.onClose());
const SpeakerSettings = lazyDialog<SpeakerSettingsProps & { onClose(): void }>(() => import("./speaker-settings"), props => props.onClose());

/**
 * A camera page's sections, with a count of who watches the camera kept
 * current while a change to it could be refused for that: the server refuses a
 * new address or sign-in, and a removal, while anyone watches. Hidden pages
 * skip the request.
 */
export default function CameraSections(props: CameraSectionsProps) {
  const { view, settings = {} } = props;
  const client = settings.controls?.client, camera = settings.camera?.id;
  const editable = Boolean(settings.camera?.can_update_credentials);
  const counted = !view.saved && Boolean(settings.camera?.can_remove || editable);
  const [viewers, setViewers] = useState<number>();
  useEffect(() => {
    if (!client || !camera || !counted) return;
    let active = true, timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (document.visibilityState !== "hidden") {
        let next: number | undefined;
        try { next = editable ? await client.viewers(camera) : (await client.settings(camera)).active_viewers; } catch {}
        if (!active) return;
        setViewers(next);
      }
      timer = setTimeout(poll, VIEWERS_MS);
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
    // Stopping everyone's playback asks again at once.
  }, [camera, counted, editable, Boolean(view.draft?.fenced)]);
  // A count the page already has shows until the server's.
  return <CameraSectionsView {...props} settings={{ ...settings, viewers: viewers ?? settings.viewers }} />;
}

// A saved camera's settings on its page, each section in its tab. The manager
// who added the camera renames it, moves it to another address, changes its
// sign-in or removes it; other managers read its details. A new address or
// sign-in and a removal replace the camera's source, so they wait until no one
// watches it in any browser, or stop everyone's playback after a confirmation.
// The page says how many watch before anything is tried. Every tab stays
// mounted, so a check or a half-filled form outlasts a change of tab.
export function CameraSectionsView({ tab, statusLabel, view, actions, settings = {} }: CameraSectionsProps) {
  const root = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const prompt = useRef<HTMLDivElement>(null);
  const asked = useRef<string | undefined>(undefined);
  const { camera, viewers, reconnect, controls } = settings;
  const draft = view.draft, saved = view.settings;
  // The section whose action ran last shows its progress and refusals.
  const [last, setLast] = useState<Section>("connection");
  // The confirmation on show: stopping everyone's playback, or the removal.
  const [ask, setAsk] = useState<"remove" | undefined>(view.credentialTarget?.remove ? "remove" : undefined);
  const [address, setAddress] = useState<string>();
  const [confirmedViewers, setConfirmedViewers] = useState<number>();
  const [formRevision, setFormRevision] = useState(0);
  const [validation, setValidation] = useState("");
  const [movementSeen, seeMovement] = useState(tab === "camera_pan_tilt");
  const { Content: MovementPreview } = useOptional(loadMovementPreview, tab === "camera_pan_tilt" && Boolean(controls));
  const { Content: Patrol, failed: patrolLoadFailed } = useOptional(loadPatrol, tab === "camera_patrol" && Boolean(controls));
  useEffect(() => { if (tab === "camera_pan_tilt") seeMovement(true); }, [tab]);
  // A section that failed to load mounts again to try once more.
  const [tries, retry] = useState(0);
  const again = () => retry(n => n + 1);
  const name = camera?.name ?? draft?.name ?? view.credentialTarget?.name ?? saved?.name;
  const error = !view.storageReady ? "recovery_storage_unavailable" : view.error;
  // A change whose outcome is unknown replaces the forms until it is known.
  const stuck = Boolean(view.unresolved && !view.busy) || view.phase === "recovering" && !draft;
  const testing = view.phase === "testing" || draft?.state === "cleaning" || draft?.state === "cleanup_failed";
  const blocked = Boolean(view.busy || view.unresolved || !view.storageReady) || testing;
  // Server cameras and other managers' are read-only. A restored change shows
  // before the camera list does.
  const editable = camera ? Boolean(camera.can_update_credentials) : Boolean(draft?.credential_update || view.saved);
  const editing = editable && !stuck && !view.saved;
  const removable = Boolean(camera?.can_remove || editable);
  const startup = saved?.configured_in_yaml === true || Boolean(camera?.can_remove && !editable) || settings.summary?.source === "configuration";
  const removing = removable && !stuck && !view.saved;
  const count = viewers ?? saved?.active_viewers;
  const fenced = Boolean(draft?.fenced);
  const stopRequired = Boolean(count && !fenced);
  const stopConfirmed = stopRequired && confirmedViewers === count;
  // The address on show: a draft's new one, else the saved one. What is sent
  // is the new address, or empty while the saved one stays.
  const shownAddress = draft?.credential_update && draft.endpoint || saved?.endpoint;
  const typed = (address ?? shownAddress ?? "").trim();
  const endpoint = typed !== (saved?.endpoint ?? "") ? typed : "";
  // A draft for this address that holds a sign-in is checked again as is.
  const kept = Boolean(draft?.credentials_present) && draft?.endpoint === endpoint;
  const anonymous = saved?.authentication === "anonymous";
  const pass = kept ? "Leave blank to check the password you entered again." : !anonymous ? "Leave blank to keep the saved password." : "";
  const status = testing ? "Checking the connection…" : view.phase === "saving" ? "Saving the change…"
    : view.phase === "recovering" ? "Checking your last change…" : !view.busy ? ""
    : last === "name" ? "Saving the name…" : last === "remove" ? "Removing the camera…" : "Starting the check…";
  const message = error && (error === "camera_busy"
    ? "Someone is watching this camera, or another change to it is running. Wait until it’s free, or stop everyone’s playback."
    : managementMessage(error));
  // Progress and refusals show beside the action that caused them.
  const note = (at: Section, done = "") => <>
    <div role="status" aria-live="polite">{last === at && status || done}</div>
    {last === at && message && <Callout tone="danger" role="alert">{message}</Callout>}
  </>;
  // A confirmation replaces the button that opens it, takes focus, and gives
  // it back to that button once it closes.
  useEffect(() => {
    if (ask) { asked.current = ask; prompt.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(); }
    else if (asked.current) root.current?.querySelector<HTMLElement>(`[data-ask="${asked.current}"]`)?.focus();
  }, [ask, Boolean(saved)]);
  // Once a change is saved, focus moves on to watching the camera.
  useEffect(() => { if (view.saved) root.current?.querySelector<HTMLElement>("[data-next]")?.focus(); }, [Boolean(view.saved)]);
  const clearSecrets = () => {
    for (const field of ["username", "password"]) {
      const input = form.current?.elements.namedItem(field);
      if (input instanceof HTMLInputElement) input.value = "";
    }
  };
  // One press checks and saves what was typed. With stop, everyone's playback
  // ends first.
  const run = (stop = false) => {
    const f = form.current;
    if (!f || blocked || !video.current || !f.reportValidity()) return;
    const data = new FormData(f);
    const username = String(data.get("username") ?? ""), password = String(data.get("password") ?? "");
    if (!username && !password && !endpoint && !kept) {
      setValidation("Enter a new address or sign-in before checking.");
      return;
    }
    setValidation("");
    setLast("connection");
    setAsk(undefined);
    actions.checkAndSave?.(video.current, username || password ? { username, password } : undefined, endpoint, stop);
    clearSecrets();
  };
  if (view.change?.removed) return <Callout tone="success" role="status">The camera has been removed.</Callout>;
  return <div class="camera-body" ref={root}>
    {stuck && <>
      <div role="status" aria-live="polite">{status}</div>
      {message && <Callout tone="danger" role="alert">{message}</Callout>}
      {view.unresolved && !error && !view.busy && <p>Your last change isn’t confirmed yet. Check again before making another.</p>}
      <div class="drawer-row">
        {view.storageReady && !view.busy && <Button onClick={actions.recover}>Check again</Button>}
        {view.canRetrySave && <Button disabled={view.busy} onClick={actions.retrySave}>Try saving again</Button>}
        {view.canAbandon && <Button kind="danger" onClick={actions.abandon}>Discard changes</Button>}
      </div>
    </>}
    <div class="camera-tab" hidden={tab !== "camera"}>
      {camera && !editable && <Callout>{startup ? "The connection settings come from the server’s YAML configuration." : "Only the server’s configuration, or the manager who added this camera, can change it."}</Callout>}
      <Overview camera={camera} label={statusLabel ?? describeView({ state: camera?.availability ?? "unknown" }).label}
        settings={saved} summary={settings.summary} viewers={count} onReconnect={reconnect} onStop={settings.stopPlayback}>
        {camera?.can_configure_speaker && controls &&
          <SpeakerSettings key={`${camera.id}:${tries}`} camera={camera.id} client={controls.client} onSaved={controls.onSaved} disabled={blocked} onClose={again} />}
      </Overview>
      {removing && <section class="drawer-section" style={panelStyle} aria-labelledby="settings-remove">
        <h2 id="settings-remove">Remove camera</h2>
        {ask === "remove" ? <Callout ref={prompt} tone="warning" role="group" aria-labelledby="settings-remove-ask" action={<>
          <Button kind="danger" disabled={blocked || !saved} onClick={() => { setLast("remove"); setAsk(undefined); actions.remove?.(Boolean(count)); }}>{count ? "Stop playback and remove" : "Remove camera"}</Button>
          <Button onClick={() => setAsk(undefined)}>Cancel</Button>
        </>}>
          <p id="settings-remove-ask">{`Remove ${name}? ${startup ? "It leaves every camera list, including after a restart. Its YAML entry stays in the server configuration." : "It leaves every camera list, and its saved address and sign-in are deleted."}${count ? ` ${watchers(count)} it, and removing it stops that playback.` : ""}`}</p>
        </Callout> : <Button kind="danger" data-ask="remove" disabled={blocked || !saved} onClick={() => setAsk("remove")}>Remove camera…</Button>}
        {note("remove")}
      </section>}
    </div>
    {startup && !editable && <div class="camera-tab" hidden={tab !== "camera_connection"}>
      <section class="drawer-section"><h2>Connection</h2><p>Change this camera’s connection in the server configuration file.</p></section>
    </div>}
    {editable && <div class="camera-tab" hidden={tab !== "camera_connection"}>
      {editing && <section class="drawer-section" aria-labelledby="settings-name">
        <h2 id="settings-name">Name</h2>
        <form class="drawer-row" onSubmit={(event) => {
          event.preventDefault();
          if (blocked) return;
          setLast("name");
          actions.rename?.(String(new FormData(event.currentTarget).get("name") ?? ""));
        }}>
          <input class="input" name="name" aria-labelledby="settings-name" required maxLength={120} autoComplete="off" defaultValue={saved?.name ?? name} disabled={blocked || !saved} />
          <Button type="submit" disabled={blocked || !saved}>Save name</Button>
        </form>
        {note("name", view.change ? "Name saved." : "")}
      </section>}
      <div class="camera-body" style={columnsStyle}>
      <section class="drawer-section" style={panelStyle} aria-labelledby="settings-connection">
        <h2 id="settings-connection">Connection</h2>
        {view.saved ? <>
          <Callout tone="success" role="status">{`The camera now uses the new ${draft?.endpoint ? "address" : draft ? "sign-in" : "settings"}.`}</Callout>
          <div class="drawer-row">
            <Button kind="primary" data-next onClick={() => actions.watch(view.saved!.camera_id)}>Watch now</Button>
            <Button onClick={actions.close}>Done</Button>
          </div>
        </> : editing && <>
          <Callout tone={stopRequired ? "warning" : "info"}>
            <p id="settings-watchers" role="status">{fenced ? "Playback is stopped until this check finishes or the change is discarded."
              : count === undefined ? "Checking who is watching this camera."
              : !count ? "No one is watching this camera."
              : `${watchers(count)} this camera.`}</p>
          </Callout>
          <form key={formRevision} id="settings-form" ref={form}
            onSubmit={(event) => { event.preventDefault(); if (!stopRequired || stopConfirmed) run(stopConfirmed); }}>
            <fieldset disabled={blocked}>
              <Field label="Address" mono hint={["An address the server can reach, without a username or password.", LOCAL.test(endpoint) && draftWarnings.server_relative_localhost]}>
                <input name="endpoint" maxLength={2048} autoComplete="off" spellcheck={false} defaultValue={shownAddress} disabled={!saved}
                  onInput={(event) => setAddress(event.currentTarget.value)} />
              </Field>
              <Field label="Username" hint={anonymous ? "This camera connects without a sign-in. Leave both blank to keep it that way." : "Leave blank to keep the saved username."}>
                <input name="username" autoComplete="off" maxLength={1024} />
              </Field>
              <Field label="New password" hint={pass}>
                <input name="password" type="password" autoComplete="new-password" maxLength={4096} />
              </Field>
              {stopRequired && count !== undefined && <Checkbox label={`Stop playback for ${people(count)} before checking and saving`}
                checked={stopConfirmed} onChange={event => setConfirmedViewers(event.currentTarget.checked ? count : undefined)} />}
            </fieldset>
          </form>
          <div class="drawer-row">
            <Button kind="primary" type="submit" form="settings-form" disabled={blocked || stopRequired && !stopConfirmed} aria-describedby="settings-watchers">{testing ? "Checking…" : view.phase === "saving" ? "Saving…" : "Check and save"}</Button>
            {!blocked && <Button onClick={async () => {
              if (draft && !await actions.switchConnection?.()) return;
              setAddress(undefined);
              setValidation("");
              setConfirmedViewers(undefined);
              setFormRevision(revision => revision + 1);
            }}>Discard</Button>}
            {testing && <Button disabled={view.unresolved} onClick={actions.cancelTest}>Stop check</Button>}
            {/* A browser that blocks autoplay plays the preview on a press. */}
            {testing && view.test?.source_media_observed && <Button onClick={() => { void video.current?.play().catch(() => {}); }}>Play preview</Button>}
          </div>
          {validation && <Callout role="alert" tone="danger">{validation}</Callout>}
          {note("connection")}
        </>}
        {!view.saved && <ConnectionCheck test={view.test} active={testing} video={video} hidden={!testing && !view.test} />}
      </section>
      {saved && <aside class="camera-body" style={panelStyle}>
        <h2>Before saving</h2>
        <p>Camstream checks the new address and sign-in, receives video, and confirms playback in this browser before saving.</p>
        <dl class="drawer-facts"><div><dt>Current address</dt><dd>{saved.endpoint}</dd></div></dl>
      </aside>}
      </div>
    </div>}
    <div class="camera-tab" hidden={tab !== "camera_pan_tilt"}>
      {camera && controls && (camera.can_configure_movement || saved && editable) &&
        <section class="drawer-section" style={panelStyle} aria-labelledby="settings-movement">
          <h2 id="settings-movement">Pan and tilt</h2>
          {(tab === "camera_pan_tilt" || movementSeen) && <MovementSettings key={camera.id} camera={camera.id} client={controls.client} disabled={blocked} live={false}
            inline startOpen={Boolean(view.credentialTarget?.movement)} onSaved={controls.onSaved} onClose={again} />}
        </section>}
      <div class="camera-body" style={columnsStyle}>
        {tab === "camera_pan_tilt" && camera && controls && MovementPreview &&
          <MovementPreview camera={camera} client={controls.client} revision={settings.catalogRevision} />}
        {camera?.can_move && editable && controls &&
          <ViewpointSettings key={`${camera.id}:${settings.viewpointScope ?? ""}:${tries}`} camera={camera.id}
            client={controls.client} revision={settings.catalogRevision} scope={settings.viewpointScope} disabled={blocked} onClose={again} />}
      </div>
    </div>
    {Patrol && camera && controls && <div class="camera-tab" hidden={tab !== "camera_patrol"}>
      <Patrol camera={camera.id} client={controls.client} revision={settings.catalogRevision}
        active={tab === "camera_patrol"} canMove={!!camera.can_move} disabled={blocked} />
    </div>}
    {tab === "camera_patrol" && patrolLoadFailed && <Callout tone="danger" role="alert">Couldn’t load Patrol. Reload to try again.</Callout>}
  </div>;
}
