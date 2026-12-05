import { icon } from "../components/icon";
import type { CameraFeatureState } from "../services/contracts";

const CheckIcon = icon("check", 14);

// The reviewed words for whether a camera capability, such as movement, is set
// up. They live with the pill, which only views loaded on demand show, so they
// stay out of the viewer's initial payload.
type SetupState = CameraFeatureState | "patrol_running" | "patrol_paused";
const labels: Record<SetupState, string> = {
  unconfigured: "Not set up",
  needs_check: "Needs a new check",
  verified: "Verified",
  unsupported: "Unavailable for this camera",
  temporarily_unavailable: "Temporarily unavailable",
  patrol_running: "Patrol running",
  patrol_paused: "Patrol paused",
};

/**
 * Whether a camera capability is set up, in its reviewed words: a check once
 * verified, the busy ring while it needs a new check, and the words alone
 * otherwise. It takes the status pill's styles.
 */
export function SetupPill({ state }: { state: SetupState }) {
  return (
    <span
      class={`pill ${state === "verified" ? "verified" : state === "patrol_running" ? "tone-live" : state === "needs_check" || state === "patrol_paused" ? "tone-busy" : "tone-idle"}`}
    >
      {state === "verified" && <CheckIcon />}
      {labels[state]}
    </span>
  );
}
