import { useEffect, useRef, useState } from "preact/hooks";
import type { CatalogRevision, MoveDirection, MovementDraft, MovementSettings, Mutation, SaveMovementDraftRequest } from "../services/contracts";
import { ManagementFailure, managementCode, type ManagementClient } from "../services/management-api";
import { managementMessage } from "../services/management-copy";
import { operationKey } from "../services/management-storage";

export interface MovementSettingsProps {
  camera: string;
  client: ManagementClient;
  disabled: boolean;
  live: boolean;
  onSaved(revision: CatalogRevision): Promise<void>;
  onClose(): void;
}

const stateLabels = {
  unconfigured: "Not set up",
  needs_check: "Needs a new check",
  verified: "Verified",
  unsupported: "Unavailable for this camera",
  temporarily_unavailable: "Temporarily unavailable",
};

export default function MovementSettingsPanel({ camera, client, disabled, live, onSaved, onClose }: MovementSettingsProps) {
  const [settings, setSettings] = useState<MovementSettings>();
  const [draft, setDraft] = useState<MovementDraft>();
  const [separate, setSeparate] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [direction, setDirection] = useState<MoveDirection>("left");
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const preview = useRef<HTMLVideoElement>(null);
  const connection = useRef<HTMLParagraphElement>(null);
  const testButton = useRef<HTMLButtonElement>(null);
  const pendingSave = useRef<SaveMovementDraftRequest | undefined>(undefined);
  const active = useRef({ closed: false, busy: false, cancel: undefined as (() => Promise<void>) | undefined });

  const mutation = (current: MovementSettings): Mutation => ({
    runtime_epoch: current.catalog_revision.runtime_epoch,
    operation_key: operationKey(),
  });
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
    setSeparate(!current.can_reuse_sign_in);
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
  useEffect(() => { if (settings) connection.current?.focus(); }, [Boolean(settings)]);
  useEffect(() => { if (draft?.checked) testButton.current?.focus(); }, [draft?.id]);
  useEffect(() => {
    const video = preview.current;
    const source = document.querySelector<HTMLVideoElement>("main .player .video-stage > video")?.srcObject;
    if (!video || !source) return;
    // Display the viewer's existing stream inside the drawer, including on phones.
    video.srcObject = source;
    return () => { video.srcObject = null; };
  }, [Boolean(draft?.checked), live]);

  const check = async (form: HTMLFormElement) => {
    if (!settings) return;
    const data = new FormData(form);
    const read = (name: string) => String(data.get(name) ?? "");
    const request = settings.read_only ? {} : {
      port: Number(read("port")),
      invert_pan: data.has("invert-pan"),
      ...(separate ? { credentials: { username: read("control-user"), password: read("control-password") } }
        : { use_camera_sign_in: true }),
    };
    for (const name of ["control-user", "control-password"]) {
      const field = form.elements.namedItem(name);
      if (field instanceof HTMLInputElement) field.value = "";
    }
    const created = await client.createMovement(camera, {
      ...mutation(settings), catalog_revision: settings.catalog_revision, ...request,
    });
    active.current.cancel = () => client.cancelMovement(camera, created.id, mutation(settings));
    if (active.current.closed) return;
    try {
      const checked = await client.checkMovement(camera, created.id, {
        ...mutation(settings), expected_revision: created.revision,
      });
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
    const result = await client.testMovement(camera, draft.id, {
      ...mutation(settings), expected_revision: draft.revision, direction,
    });
    if (!active.current.closed) setDraft(result);
  };
  const save = async () => {
    if (!settings || !draft) return;
    let change;
    const pending = pendingSave.current;
    if (pending) {
      const result = await client.operation(pending.operation_key, pending.runtime_epoch, camera, "movement_save", draft.id);
      if (result.kind !== "movement_save" || result.operation_key !== pending.operation_key) throw new ManagementFailure();
      if (result.state === "succeeded" && result.change?.camera_id === camera) {
        change = result.change;
      } else if (result.state === "not_committed") {
        pendingSave.current = undefined;
        throw new ManagementFailure(result.error?.code ?? "storage_unavailable");
      } else if (result.state === "expired") {
        pendingSave.current = undefined;
        await cancel();
        if (!active.current.closed) {
          setDraft(undefined);
          setConfirmed(false);
          setSettings(undefined);
          await load();
        }
        throw new ManagementFailure("receipt_expired");
      } else if (result.state !== "not_found" || result.runtime_epoch !== pending.runtime_epoch) {
        throw new ManagementFailure(result.state === "processing" ? "operation_in_progress" : "save_outcome_unknown");
      }
    }
    if (!change) {
      if (active.current.closed) return;
      const request = pending ?? {
        ...mutation(settings), expected_revision: draft.revision, confirmed, enabled,
      };
      pendingSave.current = request;
      try {
        change = await client.saveMovement(camera, draft.id, request);
      } catch (reason) {
        if (!["server_unavailable", "save_outcome_unknown", "operation_in_progress"].includes(managementCode(reason))) {
          pendingSave.current = undefined;
        }
        throw reason;
      }
    }
    active.current.cancel = undefined;
    pendingSave.current = undefined;
    if (!active.current.closed) setDraft(undefined);
    await onSaved(change.catalog_revision);
    if (!active.current.closed) {
      setNote("Movement settings saved.");
      setSettings(undefined);
      await load();
    }
  };
  const blocked = disabled || Boolean(busy);
  const saving = Boolean(pendingSave.current);
  return <>
    {settings && <p ref={connection} tabIndex={-1}>{stateLabels[settings.state]}{settings.state === "verified" && (settings.enabled ? " · Enabled" : " · Disabled")}</p>}
    {settings?.read_only && <p>These movement settings come from the server configuration.</p>}
    {settings && !draft && <form onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      void run("Checking the control connection…", () => check(form));
    }}>
      {!settings.read_only && <fieldset key={settings.catalog_revision.generation} disabled={blocked}>
        <label>ONVIF port <input name="port" type="number" min={1} max={65535} step={1} required defaultValue={settings.port ?? 2020} /></label>
        {settings.can_reuse_sign_in && <label><input type="checkbox" checked={separate} onChange={event => setSeparate(event.currentTarget.checked)} /> Use a separate ONVIF sign-in</label>}
        {separate && <>
          <label>ONVIF username <input name="control-user" autoComplete="off" required maxLength={1024} /></label>
          <label>ONVIF password <input name="control-password" type="password" autoComplete="new-password" required maxLength={4096} /></label>
        </>}
        <label><input name="invert-pan" type="checkbox" defaultChecked={settings.invert_pan} /> Reverse left and right</label>
      </fieldset>}
      <button type="submit" class="secondary-button" disabled={blocked}>Check pan and tilt</button>
    </form>}
    {draft?.checked && <>
      {live && <div class="management-preview"><video ref={preview} autoPlay muted playsInline aria-label="Live camera view for movement test" /></div>}
      <p>The control connection responded. Choose a direction and watch the camera during the short test.</p>
      <div class="drawer-row">
        <label>Direction <select disabled={blocked || saving} value={direction} onChange={event => {
          setDirection(event.currentTarget.value as MoveDirection);
          setConfirmed(false);
          setDraft({ ...draft, tested: false });
        }}>
          <option value="left">Left</option><option value="right">Right</option><option value="up">Up</option><option value="down">Down</option>
        </select></label>
        <button ref={testButton} type="button" class="secondary-button" disabled={blocked || saving} onClick={() => void run("Testing movement…", test)}>Test move</button>
      </div>
      {draft.tested && !error && <p role="status">Test command complete.</p>}
      {draft.tested && !draft.read_only && <fieldset disabled={blocked || saving}>
        <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.currentTarget.checked)} /> The camera moved as expected and stopped</label>
        <label><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.currentTarget.checked)} /> Enable pan and tilt in the viewer</label>
      </fieldset>}
      <div class="drawer-row">
        {!draft.read_only && <button type="button" class="primary-button" disabled={blocked || !confirmed || !draft.tested} onClick={() => void run("Saving movement settings…", save)}>{saving ? "Check save" : "Save movement settings"}</button>}
        <button type="button" class="secondary-button" disabled={blocked || saving} onClick={() => void run("Refreshing movement settings…", async () => {
          await cancel();
          setDraft(undefined);
          setConfirmed(false);
          await load();
        })}>{draft.read_only ? "Finish check" : "Change setup"}</button>
      </div>
    </>}
    <div role="status">{busy || note}</div>
    {error && <p class="management-error" role="alert">{error}</p>}
    {!settings && !busy && <button type="button" class="secondary-button" disabled={disabled} onClick={() => void run("Reading movement settings…", load)}>Retry</button>}
    <button type="button" class="secondary-button" onClick={onClose}>Close movement setup</button>
  </>;
}
