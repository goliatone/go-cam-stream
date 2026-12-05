import { useState } from "preact/hooks";
import { useViewpoints } from "../../hooks/use-viewpoints";
import type { CatalogRevision, PatrolStatus } from "../../services/contracts";
import { managementCode, type ManagementClient } from "../../services/management-api";
import { managementMessage } from "../../services/management-copy";
import { useOperation } from "../../services/operations";
import { patrolCanRun, patrolReasons } from "../../services/patrol-copy";
import { viewpointsFor } from "../../services/viewpoint-api";
import { href } from "../../shell/router";
import { usePatrol } from "../../stores/patrol";
import { Button, buttonClass } from "../../ui/button";
import { PatrolCountdown } from "../../ui/patrol-countdown";
import { SetupPill } from "../../ui/setup-pill";

export interface PatrolStripProps {
  camera: string;
  client: ManagementClient;
  revision: CatalogRevision | undefined;
  canManage: boolean;
}

function ActiveStep({ status, camera, client, revision }: Omit<PatrolStripProps, "canManage"> & { status: PatrolStatus }) {
  const { list } = useViewpoints(viewpointsFor(client), camera, revision);
  const step = status.step ? status.schedule?.steps[status.step - 1] : undefined;
  const name = list?.viewpoints.find(item => item.id === step?.viewpoint_id)?.name;
  return <>
    <span role="status" class="drawer-row">
      <SetupPill state="patrol_running" />
      {step ? <><span>Step {status.step} of {status.schedule!.steps.length}</span>{name && <strong>{name}</strong>}</>
        : <span>Moving to the first viewpoint…</span>}
    </span>
    <PatrolCountdown deadline={status.step_ends_at} />
  </>;
}

export default function PatrolStrip({ camera, client, revision, canManage }: PatrolStripProps) {
  const { status, pending, change } = usePatrol(client, camera, revision);
  const operation = useOperation(camera);
  const [failure, setFailure] = useState("");
  const canCheck = canManage && pending?.action === "stop";
  const reason = status?.reason;
  const paused = !status?.active && !patrolCanRun(reason);
  const ended = !status?.active && (reason === "stopped" || reason === "manual_override");
  const endedCopy = ended && (status?.schedule?.enabled
    ? patrolReasons[reason]
    : reason === "stopped" ? "Patrol stopped." : "Manual movement ended the patrol.");
  if (!status || !status.active && !paused && !ended && !canCheck) return null;

  const stop = async () => {
    setFailure("");
    try { await change(canCheck ? undefined : { action: "stop" }); }
    catch (reason) { setFailure(managementMessage(managementCode(reason))); }
  };
  return <section aria-label="Live patrol" class="drawer-row" style={{ paddingBlock: "var(--space-2)" }}>
    {status.active && <ActiveStep status={status} camera={camera} client={client} revision={revision} />}
    {paused && reason && <p role="status"><SetupPill state="patrol_paused" /> {patrolReasons[reason]}</p>}
    {endedCopy && <p role="status">{endedCopy}</p>}
    {canManage && status.active && !canCheck && <Button disabled={operation !== "idle"} onClick={() => void stop()}>Stop patrol</Button>}
    {canManage && paused && <a href={href("camera_patrol", camera)} class={buttonClass()}>Review patrol</a>}
    {canCheck && <><span role="status">Checking your last change…</span>
      <Button disabled={operation === "pending"} onClick={() => void stop()}>Check again</Button></>}
    {failure && !canCheck && <p role="alert">{failure}</p>}
    {status.active && <p class="hint">Moving or recalling a viewpoint ends this run.</p>}
  </section>;
}
