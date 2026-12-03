import type { PatrolAction, PatrolReason, PatrolSchedule, PatrolStatus, SavePatrolRequest } from "./contracts";
import { ManagementFailure, type ManagementClient } from "./management-api";

export const patrolReasons: Record<PatrolReason, string> = {
  manual_override: "Patrol paused by manual movement.",
  stopped: "Patrol stopped.",
  privacy: "Patrol suspended while camera privacy is active. Review and save the route before running again.",
  access_revoked: "Patrol suspended because movement access changed.",
  binding_changed: "Patrol suspended. Check pan and tilt in Settings, then review and save the route.",
  viewpoint_missing: "Patrol suspended because a viewpoint is missing. Update the route and save it again.",
  cleanup_incomplete: "Camstream couldn’t confirm the camera stopped. Check pan and tilt in Settings before running again.",
  movement_failed: "Patrol suspended after a movement error. Review the camera and save the route before running again.",
  step_missed: "A scheduled patrol or step was skipped.",
};

export const patrolCanRun = (reason: PatrolReason | undefined) =>
  !reason || reason === "manual_override" || reason === "stopped" || reason === "step_missed";
export const patrolTime = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
export const maxPatrolSteps = 8;
export const maxPatrolDwell = 300;
export const maxPatrolTotal = 900;

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
const id = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value);
function invalid(): never { throw new ManagementFailure(); }

function schedule(value: unknown): PatrolSchedule {
  if (!object(value) || typeof value.enabled !== "boolean" || typeof value.time_zone !== "string" ||
      !value.time_zone || value.time_zone.length > 128 || typeof value.start_at !== "string" || !patrolTime.test(value.start_at) ||
      !Array.isArray(value.steps) || value.steps.length < 2 || value.steps.length > maxPatrolSteps) return invalid();
  const steps = value.steps.map(step => {
    if (!object(step) || !id(step.viewpoint_id) || !integer(step.dwell_seconds) ||
        step.dwell_seconds < 1 || step.dwell_seconds > maxPatrolDwell) return invalid();
    return { viewpoint_id: step.viewpoint_id, dwell_seconds: step.dwell_seconds };
  });
  if (new Set(steps.map(step => step.viewpoint_id)).size < 2 ||
      steps.reduce((total, step) => total + step.dwell_seconds, 0) > maxPatrolTotal) return invalid();
  return { enabled: value.enabled, time_zone: value.time_zone, start_at: value.start_at, steps };
}

function status(value: unknown): PatrolStatus {
  if (!object(value) || !object(value.catalog_revision) || !id(value.catalog_revision.runtime_epoch) ||
      !integer(value.catalog_revision.generation) || value.catalog_revision.generation < 1 ||
      !integer(value.revision) || value.revision < 0 || typeof value.can_manage !== "boolean" || typeof value.active !== "boolean") return invalid();
  const plan = value.schedule === undefined ? undefined : schedule(value.schedule);
  if (Boolean(plan) !== (value.revision > 0) || value.active && !plan) return invalid();
  const { step, next_run, reason } = value;
  if (step !== undefined && (!integer(step) || step < 1 || step > (plan?.steps.length ?? 0) || !value.active)) return invalid();
  if (next_run !== undefined && (typeof next_run !== "string" || !Number.isFinite(Date.parse(next_run)) || !plan?.enabled)) return invalid();
  if (reason !== undefined && (typeof reason !== "string" || !Object.prototype.hasOwnProperty.call(patrolReasons, reason))) return invalid();
  return {
    catalog_revision: { runtime_epoch: value.catalog_revision.runtime_epoch, generation: value.catalog_revision.generation },
    revision: value.revision, can_manage: value.can_manage, active: value.active,
    ...(plan ? { schedule: plan } : {}), ...(step ? { step } : {}), ...(next_run ? { next_run } : {}),
    ...(reason ? { reason: reason as PatrolReason } : {}),
  };
}

export class PatrolClient {
  constructor(readonly transport: ManagementClient) {}
  async read(camera: string) {
    return status(await this.transport.requestControl(camera, "/patrol"));
  }
  async save(camera: string, request: SavePatrolRequest) {
    return status(await this.transport.requestControl(camera, "/patrol", "PUT", request));
  }
  async run(camera: string, request: PatrolAction) {
    return status(await this.transport.requestControl(camera, "/patrol/run", "POST", request));
  }
  async stop(camera: string, request: PatrolAction) {
    return status(await this.transport.requestControl(camera, "/patrol/stop", "POST", request));
  }
}
