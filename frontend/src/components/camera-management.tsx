import { useEffect, useRef, useState } from "preact/hooks";
import type { CameraChange, CameraSettings, Credentials, DraftInput, DraftReview, ManagementErrorCode, PlaybackConnectionType, SaveCameraResponse, TestResult } from "../services/contracts";
import { draftWarnings as warnings, managementMessage } from "../services/management-copy";
import { readKasaAddress } from "../services/kasa-address";
import { openDialog } from "../services/shortcuts";
import { ConnectionCheck } from "./connection-check";
import { CloseIcon } from "./icon";
import { KasaAddressFields } from "./kasa-address";
import { lazyDialog } from "./lazy-management";
import type { CameraSettingsContext } from "./settings-drawer";

export type ManagementPhase = "editing" | "importing" | "review" | "testing" | "saving" | "saved" | "recovering" | "canceled";
export interface ManagementView {
  phase: ManagementPhase;
  draft?: DraftReview | undefined;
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
  /** The saved camera the settings drawer shows. */
  credentialTarget?: { id: string; name?: string | undefined } | undefined;
  /** That camera's saved name and address, for the manager who added it. */
  settings?: CameraSettings | undefined;
  /** The last rename or removal, once confirmed. */
  change?: CameraChange | undefined;
  duplicateCamera?: string | undefined;
}
export interface ManagementActions {
  submit(input: DraftInput): void;
  importFiles(yaml: File, env?: File): void;
  test(video: HTMLVideoElement): void;
  cancelTest(): void;
  save(): void;
  recover(): void;
  cancel(): void;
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
  openSettings?(cameraID: string): void;
  /** Starts another camera once one is saved. */
  reset?(): void;
  switchConnection?(): Promise<boolean>;
}
export type ManagementMode = "manual" | "kasa" | "import";
export interface ManagementDialogProps { view: ManagementView; actions: ManagementActions; mode?: ManagementMode | undefined; settings?: CameraSettingsContext | undefined; connections?: readonly PlaybackConnectionType[] | undefined }
export { managementMessage } from "../services/management-copy";

const LazySettings = lazyDialog<ManagementDialogProps>(
  () => import("./settings-drawer").then(module => ({default: module.SettingsDrawer})),
  props => props.actions.close(),
);

export function isCameraSettings(view: ManagementView) {
  return Boolean(view.credentialTarget || view.draft?.credential_update || view.saved?.credentials_updated);
}

/** A saved camera's settings open the drawer; anything else, Add Camera. */
export default function CameraManagement(props: ManagementDialogProps) {
  return isCameraSettings(props.view) ? <LazySettings {...props} /> : <AddCameraDialog {...props} />;
}

export function AddCameraDialog({ view, actions, mode: initialMode = "manual", connections }: ManagementDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // The draft revision Continue left behind: its successor starts the check.
  const autoCheck = useRef<string | undefined>(undefined);
  const draft = view.draft;
  const rtsp = !connections || connections.includes("rtsp");
  const [mode, setMode] = useState(rtsp ? initialMode : "kasa");
  const kasa = draft ? draft.connection_type === "kasa" : mode === "kasa";
  const [editing, setEditing] = useState(false);
  const [signIn, setSignIn] = useState(draft?.authentication !== "anonymous");
  const [endpoint, setEndpoint] = useState(draft?.endpoint ?? "");
  const [touched, setTouched] = useState(false);
  const [files, setFiles] = useState<{ yaml?: File; env?: File }>({});
  const [fileError, setFileError] = useState("");
  const [over, setOver] = useState(false);
  const blocked = Boolean(view.busy || view.unresolved || !view.storageReady);
  const activeTest = view.phase === "testing" || draft?.state === "cleanup_failed" || draft?.state === "cleaning";
  const error = !view.storageReady ? "recovery_storage_unavailable" : view.error;
  // A change whose outcome is unknown replaces the steps. So does the lookup
  // after a refresh, before the draft is back.
  const stuck = Boolean(view.unresolved && !view.busy) || view.phase === "recovering" && !draft;
  const open = !view.saved && !stuck && view.phase !== "canceled";
  const step = !draft || editing || draft.state === "incomplete" ? 0
    : (draft.state === "tested" || draft.state === "saving" || view.phase === "saving") && error !== "test_expired" ? 2 : 1;
  const key = `${draft?.id}:${draft?.revision}`;
  const address = endpoint.trim();
  const local = /^rtsps?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(address);
  const badAddress = touched && Boolean(address) && !/^rtsps?:\/\/[^\s/@]+(\/\S*)?$/i.test(address);
  const keepHint = draft?.credentials_present ? "management-keep-hint" : undefined;
  const busyText: Partial<Record<ManagementPhase, string>> = { importing: "Reading the files…", saving: "Saving…", recovering: view.checkingSave ? "Checking whether your camera was saved…" : "Checking your last change…" };
  const status = view.phase === "testing" ? "Checking the connection…"
    : view.busy ? busyText[view.phase] ?? "Updating…"
    : view.phase === "canceled" && !error ? "Canceled."
    : open && step === 2 && !error ? "Connection works. Ready to save." : "";
  useEffect(() => {
    const before = document.activeElement;
    openDialog(dialog.current);
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus(); };
  }, []);
  useEffect(() => { setEditing(false); setTouched(false); setSignIn(draft?.authentication !== "anonymous"); setEndpoint(draft?.endpoint ?? ""); }, [draft?.revision, draft?.id]);
  // Only Continue starts a check by itself. A restored or imported draft waits
  // for Check connection, so an imported localhost address can be fixed first.
  useEffect(() => {
    if (autoCheck.current === undefined) return;
    if (error || stuck) autoCheck.current = undefined;
    else if (draft?.state === "ready" && key !== autoCheck.current && !blocked && video.current) {
      autoCheck.current = undefined;
      actions.test(video.current);
    }
  });
  // A step change can remove the focused button. Focus then moves to the new
  // step's first field or action, once one is enabled. Only a step change does
  // this: focus is briefly outside the dialog while it moves between fields.
  const place = useRef(""), refocus = useRef(false);
  useEffect(() => {
    const root = dialog.current, where = `${step}:${open}:${stuck}:${Boolean(view.saved)}`;
    if (place.current !== where) { refocus.current = place.current !== ""; place.current = where; }
    if (!refocus.current || !root) return;
    const next = root.contains(document.activeElement) ? root : root.querySelector<HTMLElement>("input:not(:disabled), .dialog-actions button:not(:disabled)");
    if (next !== root) next?.focus();
    if (next) refocus.current = false;
  });
  const clearSecrets = () => {
    for (const name of ["username", "password"]) {
      const input = form.current?.elements.namedItem(name);
      if (input instanceof HTMLInputElement) input.value = "";
    }
    setFiles({});
  };
  const close = () => { clearSecrets(); actions.close(); };
  const switchMode = async (value: ManagementMode) => {
    clearSecrets(); setFileError(""); setEndpoint(""); setTouched(false);
    if (draft && !await actions.switchConnection?.()) return;
    setMode(value); setEditing(false);
  };
  // Sorts chosen or dropped files into the export's two, checking each size.
  const take = (list?: FileList | null) => {
    const next = { ...files };
    let problem = "";
    for (const file of Array.from(list ?? [])) {
      const yaml = /\.ya?ml$/i.test(file.name);
      if (!yaml && !/\.env$/i.test(file.name)) problem = `${file.name} is not a Camstream export file.`;
      else if (!file.size || file.size > (yaml ? 32768 : 8192)) problem = `${file.name} is ${file.size ? "too large" : "empty"} for a Camstream export.`;
      else if (yaml) next.yaml = file;
      else next.env = file;
    }
    setFiles(next);
    setFileError(problem);
  };
  const notes = draft ? [...draft.authentication === "anonymous" ? ["If this camera needs sign-in, edit the details. The Camstream Mac app always requires it."] : [], ...draft.warnings.map(warning => warnings[warning]).filter(Boolean)] : [];
  const summary = draft && <section class="management-review" aria-label="Camera summary">
    <h3>{draft.name}</h3>
    <dl>
      <dt>Address</dt><dd>{draft.endpoint}</dd>
      {draft.dial_address && <><dt>Connects to</dt><dd>{draft.dial_address}</dd></>}
      <dt>Sign-in</dt><dd>{draft.authentication === "anonymous" ? "Not provided (anonymous access)" : draft.credentials_present ? "Username and password (hidden)" : "Required"}</dd>
      <dt>Video</dt><dd>{kasa ? "Default stream with camera audio" : "Default stream, no audio"}</dd>
      {draft.warnings.includes("creator_only_access") && <><dt>Visible to</dt><dd>Only you</dd></>}
    </dl>
    {notes.length > 0 && <ul>{notes.map(note => <li key={note}>{note}</li>)}</ul>}
  </section>;
  return <dialog ref={dialog} class="dialog management-dialog" aria-labelledby="management-title" onCancel={(event) => { event.preventDefault(); close(); }}>
    <div class="dialog-inner">
      <div class="dialog-head"><h2 id="management-title">{view.saved ? "Camera saved" : error === "receipt_expired" ? "Camera save" : "Add Camera"}</h2><button type="button" class="icon-button" aria-label="Close Add Camera" onClick={close}><CloseIcon /></button></div>
      {open && <ol class="stepper" aria-label="Steps">{["Connect", "Check", "Save"].map((label, i) => <li key={label} class={i < step ? "done" : undefined} aria-current={i === step ? "step" : undefined}>{label}{i < step && <span class="sr-only"> (done)</span>}</li>)}</ol>}
      <div role="status" aria-live="polite">{status}</div>
      {error && <p class="management-error" role="alert">{managementMessage(error)}</p>}
      {view.duplicateCamera && actions.openSettings && <button type="button" class="secondary-button" disabled={blocked} onClick={() => { clearSecrets(); actions.openSettings?.(view.duplicateCamera!); }}>Open camera settings</button>}
      {stuck && view.unresolved && !error && !view.busy && <p>Your last change isn’t confirmed yet. Check again before making another.</p>}
      {open && step === 0 && <>
        {(!draft || editing && actions.switchConnection) && <div class="segmented" role="radiogroup" aria-label="Camera type">{([
          ["manual", "Network camera (RTSP)"], ["kasa", "TP-Link Kasa (experimental)"], ["import", "Camstream Mac app"],
        ] as const).filter(([value]) => value === "kasa" ? connections?.includes("kasa") : rtsp).map(([value, label]) =>
          <label key={value} class="segment"><input type="radio" name="management-mode"
            checked={(draft ? kasa ? "kasa" : "manual" : mode) === value} disabled={blocked}
            onChange={() => { void switchMode(value); }} /><span>{label}</span></label>
        )}</div>}
        <form id="management-form" ref={form} key={`${key}:${mode}`} onSubmit={(event) => {
          event.preventDefault(); if (blocked) return;
          const data = new FormData(event.currentTarget);
          const username = String(data.get("username") ?? ""), password = String(data.get("password") ?? "");
          if (mode === "import" && !draft) {
            if (!files.yaml) { setFileError("Add the exported .yaml file."); return; }
            actions.importFiles(files.yaml, files.env);
          } else {
            autoCheck.current = key;
            actions.submit({ name: String(data.get("name") ?? ""), endpoint: String(data.get("endpoint") ?? ""),
              ...(kasa ? {connection_type: "kasa", ...readKasaAddress(data)} : {}), authentication: kasa || signIn ? "credentials" : "anonymous",
              ...((kasa || signIn) && (username || password) ? { credentials: { username, password } } : {}) });
          }
          clearSecrets(); setFileError("");
        }}>
          <fieldset disabled={blocked}>
          {mode === "import" && !draft ? <>
            <div class={over ? "drop-zone over" : "drop-zone"} onDragOver={(event) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(event) => { event.preventDefault(); setOver(false); take(event.dataTransfer?.files); }}>
              <p>Drop the exported .yaml and .env files here</p>
              <button type="button" class="secondary-button" aria-describedby={fileError ? "management-files-hint management-file-error" : "management-files-hint"} onClick={() => picker.current?.click()}>Choose files</button>
              <input ref={picker} type="file" multiple hidden onChange={(event) => { take(event.currentTarget.files); event.currentTarget.value = ""; }} />
              {(files.yaml || files.env) && <ul class="file-list">{files.yaml && <li>{files.yaml.name} · connection</li>}{files.env && <li>{files.env.name} · sign-in</li>}</ul>}
            </div>
            <p id="management-files-hint" class="hint">{files.yaml && !files.env ? "Without the .env file, you’ll enter the username and password next. " : ""}{warnings.imported_grants_ignored}</p>
            {fileError && <p id="management-file-error" class="field-error" role="alert">{fileError}</p>}
            <details class="disclosure"><summary>Where do I find these?</summary><p>In the Mac app, choose Connection Details → Export Connection Files → Show Files in Finder. Keep the camera running for the check.</p></details>
          </> : <>
            <label>Camera name <input name="name" required maxLength={120} defaultValue={draft?.name ?? ""} autoComplete="off" /></label>
            {kasa ? <KasaAddressFields endpoint={draft?.endpoint} /> : <>
            <label>RTSP address <input name="endpoint" required maxLength={2048} placeholder="rtsp://localhost:18556/macbook" defaultValue={draft?.endpoint ?? ""} autoComplete="off" spellcheck={false} aria-invalid={badAddress || undefined}
              aria-describedby={local ? "management-address-hint management-local-hint" : "management-address-hint"} onInput={(event) => setEndpoint(event.currentTarget.value)} onBlur={() => setTouched(true)} /></label>
            <p id="management-address-hint" class={badAddress ? "hint field-error" : "hint"}>{badAddress ? "Use rtsp://host:port/path, without a username or password." : "An address the server can reach, without a username or password."}</p>
            {local && <p id="management-local-hint" class="hint">{warnings.server_relative_localhost}</p>}
            <label class="switch"><input type="checkbox" role="switch" checked={signIn} aria-describedby={signIn ? undefined : "management-sign-in-hint"} onChange={(event) => { clearSecrets(); setSignIn(event.currentTarget.checked); }} />Requires sign-in</label>
            {!signIn && <p id="management-sign-in-hint" class="hint">Leave this on for the Camstream Mac app, which always requires sign-in.</p>}
            </>}
          </>}
          {((signIn && (mode === "manual" || draft)) || kasa) && <>
            <label>{kasa ? "TP-Link email" : "Username"} <input name="username" inputMode={kasa ? "email" : undefined} autoComplete="off" maxLength={1024} required={!draft?.credentials_present} aria-describedby={keepHint} /></label>
            <label>Password <input name="password" type="password" autoComplete="new-password" maxLength={4096} required={!draft?.credentials_present} aria-describedby={keepHint ?? "management-password-hint"} /></label>
            {keepHint ? <p id={keepHint} class="hint">Leave both blank to keep the ones already entered.</p> : <p id="management-password-hint" class="hint">{kasa ? "Camstream stores your TP-Link sign-in on the server when you save." : "For the Camstream Mac app, both are in its private .env file."}</p>}
          </>}
          </fieldset>
        </form>
      </>}
      {open && step > 0 && summary}
      {open && step === 1 && <ConnectionCheck test={view.test} active={activeTest} video={video} />}
      {view.saved && <p>Your camera is in the camera list. The video you’re watching keeps playing until you switch.</p>}
      {/* The close icon and Esc always close. Cancel shows only when there is a
          draft to discard, and Close only once nothing is left. */}
      <div class="dialog-actions">
        {view.saved ? <>
          <button class="primary-button" type="button" onClick={() => actions.watch(view.saved!.camera_id)}>Watch now</button>
          {actions.reset && <button type="button" class="secondary-button" onClick={actions.reset}>Add another</button>}
          <button type="button" class="secondary-button" onClick={close}>Close</button>
        </> : stuck ? <>
          {view.storageReady && !view.busy && <button type="button" class="secondary-button" onClick={actions.recover}>Check again</button>}
          {view.canRetrySave && <button type="button" class="secondary-button" disabled={view.busy} onClick={actions.retrySave}>Try saving again</button>}
          {view.canAbandon && <button type="button" class="danger-button" onClick={actions.abandon}>Discard changes</button>}
        </> : view.phase === "canceled" ? <button type="button" class="secondary-button" onClick={close}>Close</button> : <>
          {step === 0 && <button class="primary-button" type="submit" form="management-form" disabled={blocked}>{editing ? "Update details" : "Continue"}</button>}
          {step === 0 && editing && <button type="button" class="secondary-button" onClick={() => setEditing(false)}>Back</button>}
          {step === 1 && (activeTest ? <>
            <button type="button" class="secondary-button" disabled={view.unresolved} onClick={actions.cancelTest}>Stop check</button>
            {view.test?.source_media_observed && <button type="button" class="secondary-button" onClick={() => { void video.current?.play().catch(() => {}); }}>Play preview</button>}
          </> : <button type="button" class="primary-button" disabled={blocked || draft?.state === "expired" || draft?.state === "canceled"} onClick={() => { if (video.current) actions.test(video.current); }}>{view.test ? "Check again" : "Check connection"}</button>)}
          {step === 2 && <button type="button" class="primary-button" disabled={blocked || draft?.state !== "tested" || draft.test?.cleanup !== "confirmed"} onClick={actions.save}>Save camera</button>}
          {step > 0 && <button type="button" class="secondary-button" disabled={blocked || activeTest || draft?.state === "saving"} onClick={() => setEditing(true)}>Edit details</button>}
          {draft && <button type="button" class="ghost-button" disabled={blocked} onClick={() => { clearSecrets(); actions.cancel(); }}>Cancel</button>}
        </>}
      </div>
    </div>
  </dialog>;
}
