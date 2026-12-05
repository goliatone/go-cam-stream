import { useState } from "preact/hooks";
import { unavailableViewpoints, useViewpoints } from "../../hooks/use-viewpoints";
import type { CatalogRevision, ManagementErrorCode, PatrolSchedule, Viewpoint } from "../../services/contracts";
import { managementCode, type ManagementClient } from "../../services/management-api";
import { managementMessage } from "../../services/management-copy";
import { useOperation } from "../../services/operations";
import { samePatrolSchedule, usePatrol } from "../../stores/patrol";
import { patrolCanRun, patrolReasons } from "../../services/patrol-copy";
import { PatrolCountdown } from "../../ui/patrol-countdown";
import { maxPatrolDwell, maxPatrolSteps, maxPatrolTotal, patrolTime } from "../../services/patrol-api";
import { viewpointsFor } from "../../services/viewpoint-api";
import { Button } from "../../ui/button";
import { Callout } from "../../ui/callout";
import { Checkbox } from "../../ui/choice";
import { Field } from "../../ui/field";
import { columnsStyle, panelStyle } from "../../ui/page-layout";

export interface PatrolSettingsProps {
  camera: string;
  client: ManagementClient;
  revision: CatalogRevision | undefined;
  canMove: boolean;
  disabled: boolean;
  active?: boolean;
}

type Action = "save" | "run" | "stop";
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

function failureMessage(code: ManagementErrorCode) {
  switch (code) {
    case "draft_revision_conflict": return "The patrol route changed elsewhere. Load the saved route before editing again.";
    case "conflict": case "camera_busy": return "The camera is busy or another route is already scheduled for this device. Check patrol status and movement before trying again.";
    case "not_found": return "The camera or a viewpoint is missing. Refresh the viewpoints and review the route.";
    default: return managementMessage(code);
  }
}

export default function PatrolSettings({ camera, client: transport, revision, canMove, disabled, active = true }: PatrolSettingsProps) {
  const { list, loading, error: inventoryError, refresh } = useViewpoints(viewpointsFor(transport), camera, revision);
  const { status, error, pending, change, refresh: refreshStatus } = usePatrol(transport, camera, revision, active);
  const operation = useOperation(camera);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState<Action>();
  const [draft, setDraft] = useState<{ base: number; epoch: string; schedule: PatrolSchedule }>();

  if (unavailableViewpoints(error) || status && !status.schedule && (!status.can_manage || unavailableViewpoints(inventoryError))) return null;

  const saved = status?.schedule;
  const viewpoints = list?.viewpoints ?? [];
  const stale = draft && (draft.base !== status?.revision || draft.epoch !== status.catalog_revision.runtime_epoch);
  const locked = disabled || !!busy || !status || !!error || operation !== "idle";
  const canEdit = !locked && !!status?.can_manage && !status.active;
  const canVerify = !loading && !!list?.can_manage;

  function edit() {
    if (!status) return;
    const schedule = saved ?? {
      enabled: false, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      start_at: "09:00", steps: [newStep(), newStep()],
    };
    setDraft({ base: status.revision, epoch: status.catalog_revision.runtime_epoch, schedule });
    setFailure("");
    if (!loading) void refresh();
  }

  async function act(...args: ["save", PatrolSchedule] | ["run" | "stop"] | []) {
    const [action, schedule] = args;
    if (busy || !status || (action ? locked : !pending) || action === "save" && !draft) return;
    const kind = action ?? pending!.action;
    setBusy(kind);
    setMessage("");
    setFailure("");
    try {
      await change(action === "save" ? { action, schedule, expectedRevision: draft!.base } : action ? { action } : undefined);
      if (kind === "save") setDraft(undefined);
      setMessage(kind === "save" ? "Patrol schedule saved." : kind === "run" ? "Patrol started." : "");
    } catch (reason) {
      const code = managementCode(reason);
      setFailure(failureMessage(code));
      if (code === "not_found") void refresh(true);
      await refreshStatus();
    } finally {
      setBusy(undefined);
    }
  }

  return <section class="drawer-section" aria-labelledby="settings-patrol">
    <h2 id="settings-patrol">Patrol</h2>
    {!status && !error && <p role="status">Loading patrol…</p>}
    {error && <Callout tone="danger" role="alert" action={<Button onClick={() => void refreshStatus()}>Try again</Button>}>{managementMessage(error)}</Callout>}
    {pending && <Callout tone="warning" action={<Button disabled={!!busy} onClick={() => void act()}>Check again</Button>}>
      Checking your last change…
    </Callout>}
    {status && <div role="status">
      {saved && <p>{status.active ? status.step ? `Patrol running · Step ${status.step} of ${saved.steps.length}` : "Patrol starting…" :
        saved.enabled ? "Daily schedule enabled" : "Daily schedule disabled"}</p>}
      {status.next_run && saved && <p>Next run <time dateTime={status.next_run}>{nextRun(status.next_run, saved.time_zone)}</time></p>}
      {status.reason && <p>{patrolReasons[status.reason]}</p>}
    </div>}
    {(busy || message) && <p role="status">{busy ? "Updating patrol…" : message}</p>}
    {failure && !pending && <Callout tone="danger" role="alert">{failure}</Callout>}
    {status && <>
      <div class="drawer-row">
        {saved && canMove && (status.active
          ? <Button disabled={locked} onClick={() => void act("stop")}>Stop patrol</Button>
          : <Button disabled={locked || loading || !patrolCanRun(status.reason)} onClick={() => void act("run")}>Run now</Button>)}
        {status.can_manage && !draft && <Button disabled={!canEdit}
          onClick={edit}>{saved ? "Edit patrol schedule" : "Set up patrol"}</Button>}
      </div>
      {!draft && saved && <div class="camera-body" style={columnsStyle}>
      <ol class="patrol-steps" style={panelStyle} aria-label="Patrol steps">
        {saved.steps.map((step, index) => {
          const viewpoint = viewpoints.find(item => item.id === step.viewpoint_id);
          const current = status.active && status.step === index + 1;
          const missing = Boolean(list && !loading && !viewpoint);
          return <li key={index} class="drawer-row" data-current={current || undefined} data-missing={missing || undefined}
            style={{ background: current ? "var(--accent-soft)" : missing ? "var(--danger-soft)" : undefined }}>
            <strong>{index + 1}</strong>
            <span>{viewpoint?.name ?? (list && !loading ? "Missing viewpoint. Choose another." : "Saved viewpoint")}</span>
            <span>{step.dwell_seconds} s</span>
            {status.active && status.step === index + 1 && <PatrolCountdown deadline={status.step_ends_at} />}
          </li>;
        })}
      </ol>
      <aside class="camera-body" style={panelStyle}>
        <h3>Schedule</h3>
        <dl class="drawer-facts">
          <div><dt>Run daily</dt><dd>{saved.enabled ? "On" : "Off"}</dd></div>
          <div><dt>Starts at</dt><dd>{saved.start_at}</dd></div>
          <div><dt>Time zone</dt><dd>{saved.time_zone}</dd></div>
        </dl>
      </aside>
      </div>}
      <p class="hint">The server runs the daily schedule even if nobody is watching. Moving the camera or recalling a viewpoint ends a run. Privacy, missing viewpoints or a failed move pause it until fixed.</p>
      {!saved && !loading && list && viewpoints.length < 2 && <p class="hint">Save at least two viewpoints to set up patrol.</p>}
      {(draft || !saved && inventoryError) && <>
        {inventoryError && <Callout tone="danger" role="alert">{managementMessage(inventoryError)}</Callout>}
        {(inventoryError || draft && !canVerify && !loading) && <Button disabled={loading || !!busy} onClick={() => void refresh(true)}>Refresh viewpoints</Button>}
      </>}
      {draft && (stale ? <>
        <Callout tone="danger" role="alert">The saved route changed. Load it again before saving.</Callout>
        <Button disabled={!canEdit} onClick={edit}>Load saved route</Button>
        <Button onClick={() => setDraft(undefined)}>Discard</Button>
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
  const canDisable = saved?.enabled && !schedule.enabled && samePatrolSchedule({ ...schedule, enabled: true }, saved);
  const validRoute = canVerify && count >= 2 && steps.length >= 2 && steps.length <= maxPatrolSteps && total <= maxPatrolTotal && steps.every(step =>
    viewpoints.some(item => item.id === step.viewpoint_id) && Number.isInteger(step.dwell_seconds) &&
    step.dwell_seconds >= 1 && step.dwell_seconds <= maxPatrolDwell);
  const valid = canDisable || validRoute && zoneValid(schedule.time_zone) && patrolTime.test(schedule.start_at);

  const timeZones = [...new Set([schedule.time_zone, "UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])])];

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
      <div class="drawer-row">
        <Checkbox look="switch" label="Run every day" checked={schedule.enabled}
          onChange={event => onChange({ ...schedule, enabled: event.currentTarget.checked })} />
        <Field label="Start time" look="soft" error={!patrolTime.test(schedule.start_at) && "Enter a daily start time."}>
          <input type="time" required value={schedule.start_at} onInput={event => onChange({ ...schedule, start_at: event.currentTarget.value })} />
        </Field>
        <Field label="Time zone" look="soft" error={!zoneValid(schedule.time_zone) && "Choose a time zone."}>
          <select value={schedule.time_zone} onInput={event => onChange({ ...schedule, time_zone: event.currentTarget.value })}>
            {timeZones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
          </select>
        </Field>
      </div>
      <p class="hint">Use 2–8 steps across at least two different viewpoints. Stay 1–300 seconds per step, with no more than 15 minutes total.</p>
      {steps.every(step => step.viewpoint_id) && count < 2 && <p role="alert">Choose at least two different viewpoints.</p>}
      {total > maxPatrolTotal && <p role="alert">Keep the total stay within 15 minutes.</p>}
      <ol aria-label="Patrol route" class="patrol-steps">
        {steps.map((step, i) => {
          const missing = Boolean(step.viewpoint_id && !viewpoints.some(item => item.id === step.viewpoint_id));
          const dwell = step.dwell_seconds;
          return <li key={i} data-missing={canVerify && missing || undefined}
            style={canVerify && missing ? { background: "var(--danger-soft)" } : undefined}>
          <div class="drawer-row">
            <Field label={`Viewpoint ${i + 1}`} look="quiet" error={canVerify && missing && "This viewpoint was removed. Choose another."}>
              <select id={`patrol-viewpoint-${i}`} value={step.viewpoint_id} required
                onChange={event => updateStep(i, { viewpoint_id: event.currentTarget.value })}>
                <option value="">Select a viewpoint</option>
                {missing &&
                  <option value={step.viewpoint_id}>{canVerify ? "Missing viewpoint" : "Saved viewpoint (unverified)"}</option>}
                {viewpoints.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </Field>
            <Field label={`Dwell ${i + 1} (seconds)`} look="soft" error={(!Number.isInteger(dwell) || dwell < 1 || dwell > maxPatrolDwell) && "Enter 1–300 seconds."}>
              <input type="number" required min={1} max={maxPatrolDwell} value={Number.isNaN(step.dwell_seconds) ? "" : step.dwell_seconds}
                onInput={event => updateStep(i, { dwell_seconds: event.currentTarget.valueAsNumber })} />
            </Field>
            <div class="drawer-row">
              <Button aria-label={`Move step ${i + 1} up`} disabled={!i}
                onClick={event => moveStep(i, -1, event.currentTarget.closest("ol"))}>Up</Button>
              <Button aria-label={`Move step ${i + 1} down`} disabled={i === steps.length - 1}
                onClick={event => moveStep(i, 1, event.currentTarget.closest("ol"))}>Down</Button>
              <Button aria-label={`Remove step ${i + 1}`} disabled={steps.length <= 2}
                onClick={() => onChange({ ...schedule, steps: steps.filter((_, index) => i !== index) })}>Remove</Button>
            </div>
          </div>
        </li>; })}
      </ol>
      <div class="drawer-row">
        <Button disabled={steps.length >= maxPatrolSteps}
          onClick={() => onChange({ ...schedule, steps: [...steps, newStep()] })}>Add step</Button>
        <Button kind="primary" type="submit" disabled={!valid}>Save patrol schedule</Button>
        <Button onClick={onCancel}>Discard</Button>
      </div>
    </fieldset>
  </form>;
}
