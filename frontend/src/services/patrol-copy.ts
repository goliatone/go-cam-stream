import type { PatrolReason } from "./contracts";

export const patrolReasons: Record<PatrolReason, string> = {
  manual_override: "Manual movement ended the patrol. The next run starts as scheduled.",
  stopped: "Patrol stopped. The next run starts as scheduled.",
  privacy: "Camera privacy paused the patrol. Turn privacy off, then review and save the route.",
  access_revoked: "Movement access changed. Restore movement access, then review and save the route.",
  binding_changed: "The camera’s movement setup changed. Check pan and tilt, then save the route again.",
  viewpoint_missing: "A viewpoint is missing. Choose another viewpoint for the missing step and save.",
  cleanup_incomplete: "The camera has yet to confirm it stopped. Wait for cleanup, then check pan and tilt.",
  movement_failed: "A move failed. Check pan and tilt, then review and save the route.",
  step_missed: "A scheduled patrol or step was skipped.",
};

export const patrolCanRun = (reason: PatrolReason | undefined) =>
  !reason || reason === "manual_override" || reason === "stopped" || reason === "step_missed";
