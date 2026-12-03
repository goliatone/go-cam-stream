import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { unavailableViewpoints, useViewpoints } from "../hooks/use-viewpoints";
import type { CatalogRevision, ManagementErrorCode, PatrolSchedule, PatrolStatus, Viewpoint } from "../services/contracts";
import { managementCode, type ManagementClient } from "../services/management-api";
import { managementMessage } from "../services/management-copy";
import { operationKey } from "../services/management-storage";
import { maxPatrolDwell, maxPatrolSteps, maxPatrolTotal, PatrolClient, patrolCanRun, patrolReasons, patrolTime } from "../services/patrol-api";
import { viewpointsFor } from "../services/viewpoint-api";

export interface PatrolSettingsProps {
  camera: string;
  client: ManagementClient;
  revision: CatalogRevision | undefined;
  canMove: boolean;
  disabled: boolean;
}

type Action = "save" | "run" | "stop";
const uncertain = new Set<ManagementErrorCode>(["deadline_exceeded", "internal", "operation_in_progress", "save_outcome_unknown", "server_unavailable"]);
const newStep = () => ({ viewpoint_id: "", dwell_seconds: 10 });

function zoneValid(timeZone: string) {
  try { new Intl.DateTimeFormat(undefined, { timeZone }); return true; } catch { return false; }
}

function nextRun(value: string, timeZone: string) {
  const date = new Date(value);
  return zoneValid(timeZone)
    ? `${date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone })} (${timeZone})`
    : date.toUTCString();
}

function sameSchedule(left: PatrolSchedule, right: PatrolSchedule | undefined) {
  return right && left.enabled === right.enabled && left.start_at === right.start_at && left.time_zone === right.time_zone &&
    left.steps.length === right.steps.length && left.steps.every((step, i) =>
      step.viewpoint_id === right.steps[i]?.viewpoint_id && step.dwell_seconds === right.steps[i]?.dwell_seconds);
}

function failureMessage(code: ManagementErrorCode) {
  switch (code) {
    case "draft_revision_conflict": return "The patrol route changed elsewhere. Load the saved route before editing again.";
    case "conflict": case "camera_busy": return "The camera is busy or another route is already scheduled for this device. Check patrol status and movement before trying again.";
    case "not_found": return "The camera or a viewpoint is missing. Refresh the viewpoints and review the route.";
    default: return managementMessage(code);
  }
}

export default function PatrolSettings({ camera, client: transport, revision, canMove, disabled }: PatrolSettingsProps) {
  const client = useMemo(() => new PatrolClient(transport), [transport]);
  const { list, loading, error: inventoryError, refresh } = useViewpoints(viewpointsFor(transport), camera, revision);
  const [status, setStatus] = useState<PatrolStatus>();
  const [error, setError] = useState<ManagementErrorCode>();
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState<Action>();
  const [poll, setPoll] = useState(0);
  const [draft, setDraft] = useState<{ base: number; epoch: string; schedule: PatrolSchedule }>();
  const mounted = useRef(false);
  const writing = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    async function read() {
      const turn = generation.current;
      if (!writing.current && !document.hidden) {
        try {
          const current = await client.read(camera);
          if (disposed || turn !== generation.current) return;
          setStatus(current);
          setError(undefined);
          if (!current.can_manage && !canMove) return;
        } catch (reason) {
          if (disposed || turn !== generation.current) return;
          const code = managementCode(reason);
          setError(code);
          if (unavailableViewpoints(code)) {
            setStatus(undefined);
            return;
          }
        }
      }
      if (!disposed) timer = setTimeout(read, 1250);
    }
    void read();
    return () => { disposed = true; clearTimeout(timer); };
  }, [camera, client, canMove, poll, revision?.runtime_epoch, revision?.generation]);

  if (unavailableViewpoints(error) || status && !status.schedule && (!status.can_manage || unavailableViewpoints(inventoryError))) return null;

  const saved = status?.schedule;
  const viewpoints = list?.viewpoints ?? [];
  const stale = draft && (draft.base !== status?.revision || draft.epoch !== status.catalog_revision.runtime_epoch);
  const locked = disabled || !!busy || !status || !!error;
  const canEdit = !locked && !!status?.can_manage && !status.active;
  const canVerify = !loading && !!list?.can_manage && viewpoints.length >= 2;

  function edit() {
    if (!status) return;
    const schedule = saved ?? {
      enabled: false, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      start_at: "09:00", steps: [newStep(), newStep()],
    };
    setDraft({ base: status.revision, epoch: status.catalog_revision.runtime_epoch, schedule });
    setFailure("");
    void refresh(true);
  }

  async function act(...args: ["save", PatrolSchedule] | ["run" | "stop"]) {
    const [action, schedule] = args;
    if (locked || !status || writing.current) return;
    writing.current = true;
    generation.current++;
    setBusy(action);
    setMessage("");
    setFailure("");
    const request = {
      operation_key: operationKey(), runtime_epoch: status.catalog_revision.runtime_epoch,
      catalog_revision: status.catalog_revision, expected_revision: status.revision,
    };
    const success = action === "save" ? "Patrol schedule saved." : action === "run" ? "Patrol started." : "";

    function apply(current: PatrolStatus) {
      if (!mounted.current) return;
      setStatus(current);
      setError(undefined);
    }
    try {
      const current = action === "save"
        ? await client.save(camera, { ...request, schedule })
        : await client[action](camera, request);
      apply(current);
      if (mounted.current) {
        if (action === "save") setDraft(undefined);
        setMessage(success);
      }
    } catch (reason) {
      const code = managementCode(reason);
      if (!mounted.current) return;
      setFailure(uncertain.has(code) ? "Camstream couldn’t confirm the request. Check the current patrol status before trying again." : failureMessage(code));
      try {
        const current = await client.read(camera);
        apply(current);
        if (mounted.current && uncertain.has(code) && schedule && current.revision > status.revision && sameSchedule(schedule, current.schedule)) {
          setDraft(undefined);
          setFailure("");
          setMessage(success);
        }
      } catch (readError) {
        if (mounted.current) setError(managementCode(readError));
      }
      if (mounted.current && code === "not_found") void refresh(true);
    } finally {
      writing.current = false;
      if (mounted.current) {
        setBusy(undefined);
        setPoll(value => value + 1);
      }
    }
  }

  return <section class="drawer-section" aria-labelledby="settings-patrol">
    <h3 id="settings-patrol">Patrol</h3>
    {!status && !error && <p role="status">Loading patrol…</p>}
    {error && <p class="management-error" role="alert">{managementMessage(error)}</p>}
    {status && <div role="status">
      {saved && <p>{status.active ? status.step ? `Patrol running · Step ${status.step} of ${saved.steps.length}` : "Patrol starting…" :
        saved.enabled ? "Daily schedule enabled" : "Daily schedule disabled"}</p>}
      {status.next_run && saved && <p>Next run <time dateTime={status.next_run}>{nextRun(status.next_run, saved.time_zone)}</time></p>}
      {status.reason && <p>{patrolReasons[status.reason]}</p>}
    </div>}
    {(busy || message) && <p role="status">{busy ? "Updating patrol…" : message}</p>}
    {failure && <p class="management-error" role="alert">{failure}</p>}
    {status && <>
      <div class="drawer-row">
        {saved && canMove && (status.active
          ? <button type="button" class="secondary-button" disabled={locked} onClick={() => void act("stop")}>Stop patrol</button>
          : <button type="button" class="secondary-button" disabled={locked || !patrolCanRun(status.reason)} onClick={() => void act("run")}>Run patrol</button>)}
        {status.can_manage && !draft && <button type="button" class="secondary-button" disabled={!canEdit}
          onClick={edit}>{saved ? "Edit patrol schedule" : "Set up patrol"}</button>}
      </div>
      {!saved && !loading && list && viewpoints.length < 2 && <p class="hint">Save at least two viewpoints to set up patrol.</p>}
      {(draft || !saved && inventoryError) && <>
        {inventoryError && <p class="management-error" role="alert">{managementMessage(inventoryError)}</p>}
        {(inventoryError || draft && !canVerify && !loading) && <button type="button" class="secondary-button" disabled={loading || !!busy} onClick={() => void refresh(true)}>Refresh viewpoints</button>}
      </>}
      {draft && (stale ? <>
        <p class="management-error" role="alert">The saved route changed. Load it again before saving.</p>
        <button type="button" class="secondary-button" disabled={!canEdit} onClick={edit}>Load saved route</button>
      </> : <PatrolEditor schedule={draft.schedule} viewpoints={viewpoints} disabled={!canEdit} canVerify={canVerify} saved={saved}
        onChange={schedule => setDraft({ ...draft, schedule })} onSave={schedule => void act("save", schedule)}
        onCancel={() => setDraft(undefined)} />)}
    </>}
  </section>;
}

function PatrolEditor({ schedule, viewpoints, saved, disabled, canVerify, onChange, onSave, onCancel }: {
  schedule: PatrolSchedule; viewpoints: readonly Viewpoint[]; saved: PatrolSchedule | undefined; disabled: boolean; canVerify: boolean;
  onChange(schedule: PatrolSchedule): void; onSave(schedule: PatrolSchedule): void; onCancel(): void;
}) {
  const { steps } = schedule;
  const count = new Set(steps.map(step => step.viewpoint_id)).size;
  const total = steps.reduce((sum, step) => sum + step.dwell_seconds, 0);
  const canDisable = saved?.enabled && !schedule.enabled && sameSchedule({ ...schedule, enabled: true }, saved);
  const validRoute = canVerify && count >= 2 && total <= maxPatrolTotal && steps.every(step =>
    viewpoints.some(item => item.id === step.viewpoint_id) && Number.isInteger(step.dwell_seconds) &&
    step.dwell_seconds >= 1 && step.dwell_seconds <= maxPatrolDwell);
  const valid = canDisable || validRoute && zoneValid(schedule.time_zone) && patrolTime.test(schedule.start_at);

  function updateStep(index: number, patch: Partial<PatrolSchedule["steps"][number]>) {
    onChange({ ...schedule, steps: steps.map((step, i) => i === index ? { ...step, ...patch } : step) });
  }

  function moveStep(index: number, offset: number, group: HTMLElement | null) {
    const reordered = steps.slice();
    const item = reordered.splice(index, 1)[0];
    if (!item) return;
    reordered.splice(index + offset, 0, item);
    onChange({ ...schedule, steps: reordered });
    requestAnimationFrame(() => group?.querySelectorAll<HTMLSelectElement>("li select").item(index + offset)?.focus());
  }

  return <form onSubmit={event => {
    event.preventDefault();
    if (valid && !disabled) onSave(schedule);
  }}>
    <fieldset disabled={disabled}>
      <legend>Patrol schedule</legend>
      <label class="switch"><input type="checkbox" checked={schedule.enabled}
        onChange={event => onChange({ ...schedule, enabled: event.currentTarget.checked })} /> Run daily</label>
      <label>Start time <input type="time" required value={schedule.start_at}
        onInput={event => onChange({ ...schedule, start_at: event.currentTarget.value })} /></label>
      <label>Time zone <input required maxLength={128} value={schedule.time_zone} spellcheck={false}
        aria-describedby="patrol-time-zone-hint" onInput={event => onChange({ ...schedule, time_zone: event.currentTarget.value })} /></label>
      <p class="hint" id="patrol-time-zone-hint">Enter an IANA time zone such as America/Los_Angeles or UTC.</p>
      <p class="hint">Use at least two different viewpoints. Set each dwell to 1–300 seconds, with up to 900 seconds total.</p>
      <ol aria-label="Patrol route" class="drawer-facts">
        {steps.map((step, i) => <li key={i} class="drawer-section">
          <fieldset>
            <label for={`patrol-viewpoint-${i}`}>Viewpoint {i + 1}</label>
            <select id={`patrol-viewpoint-${i}`} value={step.viewpoint_id} required
              onChange={event => updateStep(i, { viewpoint_id: event.currentTarget.value })}>
              <option value="">Select a viewpoint</option>
              {step.viewpoint_id && !viewpoints.some(item => item.id === step.viewpoint_id) &&
                <option value={step.viewpoint_id}>{canVerify ? "Missing viewpoint" : "Saved viewpoint (unverified)"}</option>}
              {viewpoints.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <label>Dwell {i + 1} (seconds)
              <input type="number" required min={1} max={maxPatrolDwell} value={Number.isNaN(step.dwell_seconds) ? "" : step.dwell_seconds}
                onInput={event => updateStep(i, { dwell_seconds: event.currentTarget.valueAsNumber })} />
            </label>
            <div class="drawer-row">
              <button type="button" class="secondary-button" aria-label={`Move step ${i + 1} up`} disabled={!i}
                onClick={event => moveStep(i, -1, event.currentTarget.closest("ol"))}>Up</button>
              <button type="button" class="secondary-button" aria-label={`Move step ${i + 1} down`} disabled={i === steps.length - 1}
                onClick={event => moveStep(i, 1, event.currentTarget.closest("ol"))}>Down</button>
              <button type="button" class="secondary-button" aria-label={`Remove step ${i + 1}`} disabled={steps.length <= 2}
                onClick={() => onChange({ ...schedule, steps: steps.filter((_, index) => i !== index) })}>Remove</button>
            </div>
          </fieldset>
        </li>)}
      </ol>
      <div class="drawer-row">
        <button type="button" class="secondary-button" disabled={steps.length >= maxPatrolSteps}
          onClick={() => onChange({ ...schedule, steps: [...steps, newStep()] })}>Add step</button>
        <button type="submit" class="primary-button" disabled={!valid}>Save patrol schedule</button>
        <button type="button" class="secondary-button" onClick={onCancel}>Cancel edit</button>
      </div>
    </fieldset>
  </form>;
}
