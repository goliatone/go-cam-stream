import { useEffect } from "preact/hooks";
import type { CatalogRevision, ManagementErrorCode, PatrolAction, PatrolSchedule, PatrolStatus } from "../services/contracts";
import { ManagementFailure, managementCode, type ManagementClient } from "../services/management-api";
import { cameraMutation, runOperation, unknownOperation } from "../services/operations";
import { PatrolClient } from "../services/patrol-api";
import { createStore, useStore } from "./store";

type Change = { action: "save"; schedule: PatrolSchedule; expectedRevision: number } | { action: "run" | "stop" };
type Pending = Change & { request: PatrolAction };
interface State {
  status?: PatrolStatus | undefined;
  error?: ManagementErrorCode | undefined;
  pending?: Pending | undefined;
}

const interval = 4_000;

export function samePatrolSchedule(left: PatrolSchedule, right: PatrolSchedule | undefined) {
  return right && left.enabled === right.enabled && left.start_at === right.start_at && left.time_zone === right.time_zone &&
    left.steps.length === right.steps.length && left.steps.every((step, index) =>
      step.viewpoint_id === right.steps[index]?.viewpoint_id && step.dwell_seconds === right.steps[index]?.dwell_seconds);
}

function createPatrolControl(transport: ManagementClient, camera: string) {
  const client = new PatrolClient(transport);
  const state = createStore<State>({});
  let version = 0;
  let readInFlight: Promise<void> | undefined;
  let writing = false;

  function refresh() {
    if (writing) return Promise.resolve();
    if (readInFlight) return readInFlight;
    const turn = version;
    readInFlight = client.read(camera).then(
      status => { if (turn === version) state.set({ ...state.get(), status, error: undefined }); },
      reason => {
        if (turn === version) {
          const error = managementCode(reason);
          const hidden = error === "access_denied" || error === "not_found" || error === "unsupported_capability";
          state.set({ ...state.get(), error, ...(hidden ? { status: undefined } : {}) });
        }
      },
    ).finally(() => { readInFlight = undefined; });
    return readInFlight;
  }

  async function change(change?: Change) {
    const { status, pending } = state.get();
    if (writing || !status || change && pending || !change && !pending) throw new ManagementFailure("operation_in_progress");
    const current = pending ?? {
      ...change!,
      request: { ...cameraMutation(status.catalog_revision.runtime_epoch),
        catalog_revision: status.catalog_revision, expected_revision: change?.action === "save" ? change.expectedRevision : status.revision },
    };
    const { request, action } = current;
    let retain = false;
    let terminal = false;
    writing = true;
    version++;
    try {
      const saved = await runOperation(camera, request, async () => {
        if (pending && action !== "save") {
          const receipt = await transport.operation(request.operation_key, request.runtime_epoch, camera, action === "run" ? "patrol_run" : "patrol_stop");
          if (receipt.state === "succeeded") return client.read(camera);
          if (receipt.state === "not_committed" || receipt.state === "expired" || receipt.runtime_epoch !== request.runtime_epoch) {
            terminal = true;
            throw new ManagementFailure(receipt.error?.code ?? "receipt_expired");
          }
          if (receipt.state !== "not_found") throw new ManagementFailure("save_outcome_unknown");
        }
        if (action !== "save") return client[action](camera, request);
        try {
          return await client.save(camera, { ...request, schedule: current.schedule });
        } catch (reason) {
          if (unknownOperation(reason)) {
            const observed = await client.read(camera).catch(() => undefined);
            if (observed?.revision === request.expected_revision + 1 && samePatrolSchedule(current.schedule, observed.schedule))
              return observed;
          }
          throw reason;
        }
      }, reason => retain = !terminal && unknownOperation(reason));
      state.set({ status: saved });
      return saved;
    } catch (reason) {
      state.set({ ...state.get(), pending: retain || pending && !terminal && managementCode(reason) === "operation_in_progress" ? current : undefined });
      throw reason;
    } finally {
      writing = false;
      void refresh();
    }
  }

  return { state, refresh, change };
}

const clients = new WeakMap<ManagementClient, Map<string, ReturnType<typeof createPatrolControl>>>();
function patrolFor(client: ManagementClient, camera: string) {
  let controls = clients.get(client);
  if (!controls) clients.set(client, controls = new Map());
  let control = controls.get(camera);
  if (!control) controls.set(camera, control = createPatrolControl(client, camera));
  return control;
}

/** The same per-camera state serves the Patrol tab and Live, with visible-only polling. */
export function usePatrol(client: ManagementClient, camera: string, revision?: CatalogRevision, shown = true) {
  const control = patrolFor(client, camera);
  const state = useStore(control.state);
  useEffect(() => {
    if (!shown) return;
    let active = true, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (document.visibilityState !== "hidden") await control.refresh();
      if (active) timer = setTimeout(poll, interval);
    };
    const visibility = () => { if (!document.hidden) void control.refresh(); };
    document.addEventListener("visibilitychange", visibility);
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [control, shown, revision?.runtime_epoch, revision?.generation]);
  return { ...state, refresh: control.refresh, change: control.change };
}
