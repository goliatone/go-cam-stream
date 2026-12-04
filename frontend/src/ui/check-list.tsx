import { icon } from "../components/icon";

export type CheckState = "waiting" | "checking" | "passed" | "failed";
export interface Check {
  label: string;
  state: CheckState;
  /** How long a passed check took, in milliseconds. */
  duration?: number | undefined;
  /** The reviewed code a failed check stopped on. */
  code?: string | undefined;
}

const CheckIcon = icon("check", 12);
const CrossIcon = icon("cross", 12);

/**
 * A list of checks, each with a mark for sight and its state in words for
 * screen readers. A passed check may show its duration and a failed one its
 * code. The list is not a live region; whoever runs the checks announces them.
 */
export function CheckList({ checks, label }: { checks: readonly Check[]; label?: string }) {
  return (
    <ol class="check-list" aria-label={label}>
      {checks.map(({ label: name, state, duration, code }) => {
        const detail = state === "passed" ? duration !== undefined && `${(duration / 1000).toFixed(1)} s`
          : state === "failed" && code;
        return (
          <li key={name} data-state={state}>
            <span class="check-mark" aria-hidden="true">
              {state === "passed" ? <CheckIcon /> : state === "failed" && <CrossIcon />}
            </span>
            {name}
            {/* Screen readers keep the connection check's words: a passed check is done. */}
            <span class="sr-only">: {state === "passed" ? "done" : state}</span>
            {detail && <span class="check-detail">{detail}</span>}
          </li>
        );
      })}
    </ol>
  );
}
