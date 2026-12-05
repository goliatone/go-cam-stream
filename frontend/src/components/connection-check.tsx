import type { Ref } from "preact";
import type { ErrorCode, TestResult } from "../services/contracts";
import { managementTestMessage } from "../services/management-copy";
import { ErrorDetails } from "./status";
import { Callout } from "../ui/callout";
import { CheckList } from "../ui/check-list";

const ROWS = ["Reaching the camera", "Receiving video", "Playing in this browser"];
// Failures that stop the check before the camera is reached, and those in the
// browser's own playback. Any other failure means no video arrived.
const REACH: readonly string[] = ["authentication_failed", "camera_unreachable", "source_credentials_unavailable", "destination_denied", "address_unavailable", "identity_unverified", "duplicate_camera", "capacity_exceeded", "camera_busy", "signaling_failed"];
const PLAY: readonly string[] = ["media_connection_failed", "playback_evidence_unavailable", "playback_evidence_insufficient"];

/**
 * A connection check: a mark for each stage above the muted preview, and what
 * to fix when one fails. A row passes only once the server reports camera
 * video, or the check passed; the row a failure points at is failed, with the
 * failure's code, and the rest stay waiting.
 */
export function ConnectionCheck({ test, active, video, hidden, poster }: {
  test: TestResult | undefined;
  /** A check is running or still closing. */
  active: boolean;
  video: Ref<HTMLVideoElement>;
  /** Kept out of view, with its preview, until a check starts. */
  hidden?: boolean;
  poster?: string | undefined;
}) {
  const code = test?.error?.code ?? "";
  const media = test?.source_media_observed;
  const failed = !code ? -1 : media || PLAY.includes(code) ? 2 : REACH.includes(code) ? 0 : 1;
  const checks = ROWS.map((label, i) => ({ label, code,
    state: test?.stage === "passed" || media && i < 2 ? "passed" as const : i === failed ? "failed" as const
      : failed < 0 && active && i === (media ? 2 : 0) ? "checking" as const : "waiting" as const }));
  return <section class="management-preview" aria-label="Connection check" hidden={hidden}>
    <CheckList checks={checks} />
    <video ref={video} poster={poster} muted playsInline aria-label="Camera preview" />
    {test?.error && <Callout tone="danger">
      <p role="alert">{managementTestMessage(test)}</p>
      <details class="disclosure"><summary>Details</summary><ErrorDetails code={test.error.code as ErrorCode} where={[ROWS[failed] ?? ""]} /></details>
    </Callout>}
    {test?.stage === "canceled" && !test.error && <p>The check stopped before it finished.</p>}
  </section>;
}
