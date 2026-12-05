import { useEffect, useRef, useState } from "preact/hooks";
import type { CatalogRevision, MoveDirection, MovementDraft, MovementSettings, Mutation, SaveMovementDraftRequest } from "../services/contracts";
import { ManagementFailure, managementCode, type ManagementClient } from "../services/management-api";
import { managementMessage } from "../services/management-copy";
import { cameraMutation, runOperation, unknownOperation, useOperation } from "../services/operations";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { Checkbox } from "../ui/choice";
import { Field } from "../ui/field";
import { SetupPill } from "../ui/setup-pill";
import { Stepper } from "../ui/stepper";

export interface MovementSettingsProps {
  camera: string;
  client: ManagementClient;
  disabled: boolean;
  live: boolean;
  inline?: boolean;
  startOpen?: boolean;
  onSaved(revision: CatalogRevision): Promise<void>;
  onClose(): void;
}

export default function MovementSettingsPanel({ camera, client, disabled, live, inline = false, startOpen = false, onSaved, onClose }: MovementSettingsProps) {
  const [settings, setSettings] = useState<MovementSettings>();
  const [draft, setDraft] = useState<MovementDraft>();
  const [separate, setSeparate] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [direction, setDirection] = useState<MoveDirection>("left");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(!inline || startOpen);
  const preview = useRef<HTMLVideoElement>(null);
  const connection = useRef<HTMLParagraphElement>(null);
  const testButton = useRef<HTMLButtonElement>(null);
  const operationState = useOperation(camera);
  const pendingSave = useRef<SaveMovementDraftRequest | undefined>(undefined);
  const active = useRef({ closed: false, busy: false, cancel: undefined as (() => Promise<void>) | undefined });

  const mutation = (current: MovementSettings): Mutation => cameraMutation(current.catalog_revision.runtime_epoch);
  const cancel = async () => {
    const discard = active.current.cancel;
    active.current.cancel = undefined;
    if (discard) await discard().catch(() => {});
  };
  const run = async (status: string, work: () => Promise<void>) => {
    const session = active.current;
    if (session.busy || session.closed) return;
    session.busy = true;
    setBusy(status);
    setError("");
    setNote("");
    try { await work(); }
    catch (reason) {
      if (!session.closed) {
        const code = managementCode(reason);
        setError(code === "cleanup_incomplete"
          ? "The camera did not confirm that it stopped. Run Check pan and tilt before testing again."
          : managementMessage(code));
      }
    } finally {
      session.busy = false;
      if (session.closed) await cancel();
      else setBusy("");
    }
  };
  const load = async () => {
    const current = await client.movementSettings(camera);
    if (active.current.closed) return;
    setSettings(current);
    setSeparate(current.sign_in === "separate" || !current.can_reuse_sign_in);
    setEnabled(current.state === "unconfigured" || current.enabled);
  };
  useEffect(() => {
    const session = active.current;
    void run("Reading movement settings…", load);
    return () => {
      session.closed = true;
      if (!session.busy) void cancel();
    };
  }, []);
  useEffect(() => { if (settings && !inline) connection.current?.focus(); }, [Boolean(settings)]);
  useEffect(() => { if (draft?.checked) testButton.current?.focus(); }, [draft?.id]);
  useEffect(() => {
    const video = preview.current;
    const source = document.querySelector<HTMLVideoElement>("main .player .video-stage > video")?.srcObject;
    if (!video || !source) return;
    // Display the viewer's existing stream inside the drawer, including on phones.
    video.srcObject = source;
    return () => { video.srcObject = null; };
  }, [Boolean(draft?.checked), live]);

  const check = async (data: FormData, form?: HTMLFormElement) => {
    if (!settings) return;
    const read = (name: string) => String(data.get(name) ?? "");
    const request = settings.read_only ? {} : {
      port: form ? Number(read("port")) : settings.port ?? 2020,
      invert_pan: form ? data.has("invert-pan") : settings.invert_pan,
      ...(form && separate ? { credentials: { username: read("control-user"), password: read("control-password") } }
        : { use_camera_sign_in: true }),
    };
    for (const name of ["control-user", "control-password"]) {
      const field = form?.elements.namedItem(name);
      if (field instanceof HTMLInputElement) field.value = "";
    }
    const created = await runOperation(camera, settings.catalog_revision.runtime_epoch, op => client.createMovement(camera, {
      ...op, catalog_revision: settings.catalog_revision, ...request,
    }));
    active.current.cancel = () => client.cancelMovement(camera, created.id, mutation(settings));
    if (active.current.closed) return;
    try {
      const checked = await runOperation(camera, settings.catalog_revision.runtime_epoch, op => client.checkMovement(camera, created.id, {
        ...op, expected_revision: created.revision,
      }));
      if (!active.current.closed) {
        setDraft(checked);
        if (settings.state === "temporarily_unavailable") {
          void Promise.all([client.movementSettings(camera), onSaved(settings.catalog_revision)]).then(([current]) => {
            if (!active.current.closed) setSettings(current);
          }, () => {});
        }
      }
    } catch (reason) {
      await cancel();
      throw reason;
    }
  };
  const test = async () => {
    if (!settings || !draft) return;
    setConfirmed(false);
    setDraft({ ...draft, tested: false });
    const result = await runOperation(camera, settings.catalog_revision.runtime_epoch, op => client.testMovement(camera, draft.id, {
      ...op, expected_revision: draft.revision, direction,
    }));
    if (!active.current.closed) setDraft(result);
  };
  const save = async () => {
    if (!settings || !draft) return;
    const pending = pendingSave.current;
    const request = pending ?? { ...mutation(settings), expected_revision: draft.revision, confirmed, enabled };
    pendingSave.current = request;
    let expired = false;
    let confirmedFailure = false;
    let change;
    try {
      change = await runOperation(camera, request, async () => {
        if (pending) {
          const result = await client.operation(request.operation_key, request.runtime_epoch, camera, "movement_save", draft.id);
          if (result.kind !== "movement_save" || result.operation_key !== request.operation_key) throw new ManagementFailure();
          if (result.state === "succeeded" && result.change?.camera_id === camera) return result.change;
          if (result.state === "not_committed") {
            confirmedFailure = true;
            throw new ManagementFailure(result.error?.code ?? "storage_unavailable");
          }
          if (result.state === "expired") {
            expired = true;
            throw new ManagementFailure("receipt_expired");
          }
          if (result.state !== "not_found" || result.runtime_epoch !== request.runtime_epoch)
            throw new ManagementFailure(result.state === "processing" ? "operation_in_progress" : "save_outcome_unknown");
        }
        return client.saveMovement(camera, draft.id, request);
      }, reason => !confirmedFailure && unknownOperation(reason));
    } catch (reason) {
      if (confirmedFailure || !unknownOperation(reason)) pendingSave.current = undefined;
      if (expired) {
        await cancel();
        if (!active.current.closed) {
          setDraft(undefined);
          setConfirmed(false);
          await load();
        }
      }
      throw reason;
    }
    active.current.cancel = undefined;
    pendingSave.current = undefined;
    if (!active.current.closed) setDraft(undefined);
    await onSaved(change.catalog_revision);
    if (!active.current.closed) {
      setNote("Movement settings saved.");
      if (inline) setEditing(false);
      setSettings(undefined);
      await load();
    }
  };
  const blocked = disabled || Boolean(busy) || operationState !== "idle" && !pendingSave.current;
  const saving = Boolean(pendingSave.current);
  const step = !draft?.checked ? 0 : !confirmed ? 1 : 2;
  return <>
    {settings && <p ref={connection} tabIndex={-1}><SetupPill state={settings.state} />{settings.state === "verified" && (settings.enabled ? " · Enabled" : " · Disabled")}</p>}
    {settings?.read_only && <p>These movement settings come from the server configuration.</p>}
    {inline && settings && !editing && !draft && <>
      <dl class="drawer-facts">
        <div><dt>Last checked</dt><dd>{settings.checked_at ? new Date(settings.checked_at).toLocaleString() : "No check recorded"}</dd></div>
        {settings.port && <div><dt>Controls port</dt><dd>{settings.port}</dd></div>}
        {settings.sign_in && <div><dt>Sign-in</dt><dd>{settings.sign_in === "camera" ? "Camera sign-in" : "Separate sign-in"}</dd></div>}
        <div><dt>Left and right</dt><dd>{settings.invert_pan ? "Reversed" : "Standard"}</dd></div>
        <div><dt>Viewer controls</dt><dd>{settings.enabled ? "Enabled" : "Disabled"}</dd></div>
      </dl>
      <div class="drawer-row">
        {settings.state !== "unconfigured" && <Button disabled={blocked} onClick={() => {
          if (settings.read_only || settings.sign_in === "camera") {
            void run("Checking the control connection…", () => check(new FormData()));
          }
          setEditing(true);
        }}>Check again</Button>}
        {!settings.read_only && <Button kind="primary" disabled={blocked} onClick={() => setEditing(true)}>
          {settings.state === "unconfigured" ? "Set up pan and tilt" : "Change setup"}
        </Button>}
      </div>
    </>}
    {inline && editing && settings && <Stepper label="Pan and tilt setup" steps={
      ["Connect controls", "Try a small move", "Enable controls"].map((label, index) => ({ label, state: index < step ? "done" : index === step ? "current" : "todo" }))
    } />}
    {settings && editing && !draft && <form onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      void run("Checking the control connection…", () => check(new FormData(form), form));
    }}>
      {!settings.read_only && <fieldset key={settings.catalog_revision.generation} disabled={blocked}>
        <Field label="ONVIF port"><input name="port" type="number" min={1} max={65535} step={1} required defaultValue={settings.port ?? 2020} /></Field>
        {settings.can_reuse_sign_in && <Checkbox label="Use a separate ONVIF sign-in" checked={separate} onChange={event => setSeparate(event.currentTarget.checked)} />}
        {separate && <>
          <Field label="ONVIF username"><input name="control-user" autoComplete="off" required maxLength={1024} /></Field>
          <Field label="ONVIF password"><input name="control-password" type="password" autoComplete="new-password" required maxLength={4096} /></Field>
        </>}
        <Checkbox label="Reverse left and right" name="invert-pan" defaultChecked={settings.invert_pan} />
      </fieldset>}
      <Button type="submit" disabled={blocked}>Check pan and tilt</Button>
    </form>}
    {draft?.checked && <>
      {live && <div class="management-preview"><video ref={preview} autoPlay muted playsInline aria-label="Live camera view for movement test" /></div>}
      <p>The control connection responded. Choose a direction and watch the camera during the short test.</p>
      <div class="drawer-row field-row">
        <Field label="Direction"><select disabled={blocked || saving} value={direction} onChange={event => {
          setDirection(event.currentTarget.value as MoveDirection);
          setConfirmed(false);
          setDraft({ ...draft, tested: false });
        }}>
          <option value="left">Left</option><option value="right">Right</option><option value="up">Up</option><option value="down">Down</option>
        </select></Field>
        <Button ref={testButton} disabled={blocked || saving} onClick={() => void run("Testing movement…", test)}>Test move</Button>
      </div>
      {draft.tested && !error && <p role="status">Test command complete.</p>}
      {draft.tested && !draft.read_only && <fieldset disabled={blocked || saving}>
        <Checkbox label="The camera moved as expected and stopped" checked={confirmed} onChange={event => setConfirmed(event.currentTarget.checked)} />
        <Checkbox label="Enable pan and tilt in the viewer" checked={enabled} onChange={event => setEnabled(event.currentTarget.checked)} />
      </fieldset>}
      <div class="drawer-row">
        {!draft.read_only && <Button kind="primary" disabled={blocked || !confirmed || !draft.tested} onClick={() => void run("Saving movement settings…", save)}>{saving ? "Check save" : "Save movement settings"}</Button>}
        <Button disabled={blocked || saving} onClick={() => void run("Refreshing movement settings…", async () => {
          await cancel();
          setDraft(undefined);
          setConfirmed(false);
          await load();
        })}>{draft.read_only ? "Finish check" : "Change setup"}</Button>
      </div>
    </>}
    <div role="status">{busy || (saving ? "Checking your last change…" : note)}</div>
    {error && <Callout tone="danger" role="alert">{error}</Callout>}
    {!settings && !busy && <Button disabled={disabled} onClick={() => void run("Reading movement settings…", load)}>Retry</Button>}
    {!inline && <Button onClick={onClose}>Close movement setup</Button>}
    {inline && editing && <Button disabled={Boolean(busy) || saving} onClick={() => void run("Closing movement setup…", async () => {
      await cancel(); setDraft(undefined); setConfirmed(false); setEditing(false); onClose();
    })}>Close movement setup</Button>}
  </>;
}
