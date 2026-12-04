import { Countdown, type ViewState } from "../components/status";

/**
 * A stream's state in the words of `describeView`. Its tone draws a mark whose
 * shape tells the tones apart without colour: a dot for live, a ring for busy
 * and a triangle for danger; idle shows its words alone. On the video it sits
 * on glass. While a lost connection waits to be tried again on its own, it
 * counts down to the next try.
 */
export function StatusPill({
  view,
  surface = "page",
}: {
  view: ViewState;
  surface?: "page" | "stage";
}) {
  return (
    <span class={`pill tone-${view.tone}${surface === "stage" ? " on-stage" : ""}`}>
      <span>
        {view.label}
        {view.retryAt !== undefined && <Countdown until={view.retryAt} prefix=" · " />}
      </span>
    </span>
  );
}
