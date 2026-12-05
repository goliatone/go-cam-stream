import { useEffect, useRef, useState } from "preact/hooks";
import { useViewpoints, unavailableViewpoints } from "../hooks/use-viewpoints";
import type { CatalogRevision, ManagementErrorCode, Mutation, ViewpointChange } from "../services/contracts";
import { managementCode, type ManagementClient } from "../services/management-api";
import { managementMessage } from "../services/management-copy";
import { cameraMutation, runOperation, useOperation } from "../services/operations";
import { viewpointOperation, viewpointsFor } from "../services/viewpoint-api";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";
import { Field } from "../ui/field";

export interface ViewpointSettingsProps {
  camera: string;
  client: ManagementClient;
  revision: CatalogRevision | undefined;
  scope: string | undefined;
  disabled: boolean;
}

function readRecovery(key: string | undefined) {
  if (!key) return;
  try {
    const raw = sessionStorage.getItem(key);
    if (raw && raw.length < 512) return viewpointOperation(JSON.parse(raw));
  } catch {}
}

function remember(key: string | undefined, operation: Mutation) {
  if (!key) return;
  try { sessionStorage.setItem(key, JSON.stringify({ operation_key: operation.operation_key, runtime_epoch: operation.runtime_epoch })); } catch {}
}

function forget(key: string | undefined, operation: Mutation) {
  if (!key || readRecovery(key)?.operation_key !== operation.operation_key) return;
  try { sessionStorage.removeItem(key); } catch {}
}

function terminal(code: ManagementErrorCode, checking: boolean) {
  if (code === "viewpoint_not_applied" || code === "viewpoint_outcome_unverified" || code === "not_found") return true;
  return !checking && !["save_outcome_unknown", "server_unavailable", "deadline_exceeded", "internal"].includes(code);
}

function failureMessage(code: ManagementErrorCode, checking: boolean) {
  if (checking && code === "not_found") return "Camstream found no record of that change. Review the current viewpoints before trying again.";
  if (code === "conflict" || code === "camera_busy") return "The camera is busy or needs a movement check. Try again when it’s ready.";
  if (code === "capacity_exceeded") return "The camera has no room for another viewpoint.";
  if (code === "viewpoint_not_applied") return "The camera inventory shows no viewpoint change. You can start a new save or removal.";
  if (code === "save_outcome_unknown" || code === "server_unavailable" || code === "deadline_exceeded" || code === "internal") {
    return "The last viewpoint change hasn’t been confirmed. Check again before starting another change.";
  }
  return managementMessage(code);
}

export default function ViewpointSettings({ camera, client: transport, revision, scope, disabled }: ViewpointSettingsProps) {
  const client = viewpointsFor(transport);
  const { list, error, loading, refresh } = useViewpoints(client, camera, revision);
  const key = scope ? `camstream.viewpoint-operation.v1.${scope}.${camera}` : undefined;
  const operationState = useOperation(camera);
  const [local, setLocal] = useState(() => readRecovery(key));
  const [settled, setSettled] = useState("");
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const active = useRef(true);
  const section = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement | null>(null);
  const candidate = list?.viewpoints.find(item => item.id === confirm && item.managed);
  const pending = local ?? (list?.pending?.operation_key !== settled ? list?.pending : undefined);
  const atCapacity = Boolean(list && list.viewpoints.length >= list.capacity);
  const locked = disabled || loading || !!busy || operationState !== "idle" && !pending;
  const writable = !!list?.can_manage && !locked && !pending && operationState === "idle";
  const renamingItem = list?.viewpoints.find(item => item.id === renaming && item.managed);
  const trimmed = name.trim();
  const full = atCapacity && !renamingItem;
  const validName = trimmed && new TextEncoder().encode(trimmed).length <= 80 && !/\p{Cc}/u.test(trimmed);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (candidate) cancel.current?.focus();
  }, [candidate?.id]);

  async function run(operation: Mutation, label: string, action: () => Promise<ViewpointChange>, checking = false) {
    const original = { operation_key: operation.operation_key, runtime_epoch: operation.runtime_epoch };
    remember(key, original);
    setLocal(original);
    setBusy(label);
    setMessage("");
    setFailure("");
    try {
      const change = await runOperation(camera, original, action, reason => !terminal(managementCode(reason), checking));
      forget(key, operation);
      if (!active.current) return;
      setLocal(undefined);
      setSettled(operation.operation_key);
      setMessage(change.removed ? `Removed ${change.viewpoint.name}.` : `Saved ${change.viewpoint.name}.`);
      if (!change.removed) { setName(""); setRenaming(""); }
    } catch (reason) {
      const code = managementCode(reason);
      const finished = terminal(code, checking);
      if (finished) forget(key, operation);
      if (!active.current) return;
      if (finished) {
        setLocal(undefined);
        setSettled(operation.operation_key);
      }
      setFailure(failureMessage(code, checking));
    } finally {
      if (active.current) {
        setConfirm("");
        if (confirm && section.current?.contains(document.activeElement)) section.current.focus();
        await refresh(true);
        if (active.current) setBusy("");
      }
    }
  }

  if (unavailableViewpoints(error) || list && !list.can_manage) return null;
  return <section ref={section} tabIndex={-1} class="drawer-section" aria-labelledby="settings-viewpoints">
    <h2 id="settings-viewpoints">Viewpoints</h2>
    <p role="status">{busy || message || (loading ? "Loading viewpoints…" : "")}</p>
    {/* Keys keep each note's own element, and the focus in it, as others come and go. */}
    {failure && <Callout key="failure" tone="danger" role="alert">{failure}</Callout>}
    {error && <Callout key="error" tone="danger" role="alert">{managementMessage(error)}</Callout>}
    {pending && <Callout key="pending" tone="warning" action={<Button disabled={locked} onClick={() => {
      void run(pending, "Checking your last change…", () => client.resolveViewpoint(camera, pending), true);
    }}>Check again</Button>}>
      <p>Check the last viewpoint change before saving or removing a position.</p>
    </Callout>}
    {error && !pending && <Button disabled={locked}
      onClick={() => { setFailure(""); void refresh(true); }}>Try again</Button>}
    {list && <>
      <p class="hint">{list.viewpoints.length} of {list.capacity} positions used</p>
      {list.viewpoints.length ? <ul class="viewpoint-list">
        {list.viewpoints.map(item => <li key={item.id}>
          <span>{item.name}</span>
          {item.managed ? <div class="drawer-row"><Button disabled={!writable || !!candidate} aria-label={`Rename ${item.name}`} onClick={() => {
            setRenaming(item.id); setName(item.name);
          }}>Rename</Button><Button disabled={!writable || !!candidate}
            aria-label={`Remove ${item.name}`} onClick={event => {
              removeButton.current = event.currentTarget;
              setConfirm(item.id);
            }}>Remove…</Button></div> : <span class="small">On camera</span>}
        </li>)}
      </ul> : <p>No saved viewpoints.</p>}
      {candidate && <Callout tone="warning" role="group" aria-labelledby="viewpoint-remove-confirmation" action={<>
        <Button kind="danger" disabled={!writable} onClick={() => {
          const request = { ...cameraMutation(list.catalog_revision.runtime_epoch),
            catalog_revision: list.catalog_revision, expected_revision: list.revision };
          void run(request, "Removing viewpoint…", () => client.removeViewpoint(camera, candidate.id, request));
        }}>Remove viewpoint</Button>
        <Button ref={cancel} disabled={!!busy} onClick={() => {
          setConfirm("");
          requestAnimationFrame(() => removeButton.current?.focus());
        }}>Cancel</Button>
      </>}>
        <p id="viewpoint-remove-confirmation">Remove {candidate.name} from this camera?</p>
      </Callout>}
      <form onSubmit={event => {
        event.preventDefault();
        if (!writable || !validName || full || candidate || renamingItem?.name === trimmed) return;
        const request = { ...cameraMutation(list.catalog_revision.runtime_epoch),
          catalog_revision: list.catalog_revision, expected_revision: list.revision, name: trimmed,
          ...(renamingItem ? { viewpoint_id: renamingItem.id } : {}) };
        void run(request, "Saving viewpoint…", () => client.saveViewpoint(camera, request));
      }}>
        <fieldset>
          <Field label="Viewpoint name" error={trimmed && !validName && "Enter a shorter name without control characters."}>
            <input value={name} onInput={event => setName(event.currentTarget.value)} autoComplete="off"
              disabled={!writable || full || !!candidate} required maxLength={80} />
          </Field>
          <Button kind="primary" type="submit" disabled={!writable || !validName || full || !!candidate || renamingItem?.name === trimmed}>
            {renamingItem ? "Save viewpoint name" : "Save current view"}
          </Button>
          {renamingItem && <Button disabled={!writable} onClick={() => { setRenaming(""); setName(""); }}>Discard name</Button>}
        </fieldset>
      </form>
      {atCapacity && <p class="hint">Remove a saved position to make room.</p>}
    </>}
  </section>;
}
