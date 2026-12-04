import { icon } from "../components/icon";

export type StepState = "done" | "current" | "todo";
export interface Step {
  label: string;
  state: StepState;
}

const CheckIcon = icon("check", 12);

/**
 * The steps of a flow: a check for each one done, the current one ringed in
 * the accent and the rest numbered. The current step is `aria-current`, and a
 * done step says so to screen readers; the marks are drawn for sight only.
 */
export function Stepper({ steps, label }: { steps: readonly Step[]; label: string }) {
  return (
    <ol class="stepper" aria-label={label}>
      {steps.map(({ label: name, state }) => (
        <li key={name} data-state={state} aria-current={state === "current" ? "step" : undefined}>
          <span class="step-mark" aria-hidden="true">{state === "done" && <CheckIcon />}</span>
          {name}
          {state === "done" && <span class="sr-only"> (done)</span>}
        </li>
      ))}
    </ol>
  );
}
