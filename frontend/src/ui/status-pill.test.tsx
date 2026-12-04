import { act, cleanup, render } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeView } from "../components/status";
import type { CameraFeatureState } from "../services/contracts";
import { SetupPill } from "./setup-pill";
import { StatusPill } from "./status-pill";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** What a screen reader reads: the text outside `aria-hidden` parts. */
function spoken(element: Element) {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) hidden.remove();
  return copy.textContent;
}

describe("status pill", () => {
  it("shows each tone in the words of describeView, on the page and on the video", () => {
    const states = [
      ["playing", "Live", "live"],
      ["connecting", "Connecting", "busy"],
      ["failed", "Unavailable", "danger"],
      ["closed", "Stopped", "idle"],
    ] as const;
    for (const [state, words, tone] of states)
      for (const surface of ["page", "stage"] as const) {
        const { container, unmount } = render(
          <StatusPill view={describeView({ state })} surface={surface} />,
        );
        const pill = container.firstElementChild!;
        // The tone's class draws the mark: a dot, a ring, a triangle or none.
        expect([...pill.classList]).toEqual([
          "pill",
          `tone-${tone}`,
          ...(surface === "stage" ? ["on-stage"] : []),
        ]);
        expect(pill.textContent).toBe(words);
        expect(spoken(pill)).toBe(words);
        unmount();
      }
  });

  it("counts down to the next try visually, and says only the state", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const view = describeView({
      state: "failed",
      error: { code: "media_connection_failed", message: "", retryable: true },
      retryAt: 12_000,
    });
    const { container } = render(
      <StatusPill view={{ ...view, retryAt: 12_000 }} surface="stage" />,
    );
    const pill = container.firstElementChild!;
    expect(pill.classList.contains("tone-busy")).toBe(true);
    expect(pill.textContent).toBe("Reconnecting · 12 s");
    expect(spoken(pill)).toBe("Reconnecting");
    now.mockReturnValue(11_500);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(pill.textContent).toBe("Reconnecting · 1 s");
    now.mockReturnValue(12_000);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(pill.textContent).toBe("Reconnecting");
  });
});

describe("setup pill", () => {
  it("shows whether a capability is set up in its reviewed words", () => {
    const states: [CameraFeatureState, string, string][] = [
      ["verified", "Verified", "verified"],
      ["needs_check", "Needs a new check", "tone-busy"],
      ["unconfigured", "Not set up", "tone-idle"],
      ["unsupported", "Unavailable for this camera", "tone-idle"],
      ["temporarily_unavailable", "Temporarily unavailable", "tone-idle"],
    ];
    for (const [state, words, look] of states) {
      const { container, unmount } = render(<SetupPill state={state} />);
      const pill = container.firstElementChild!;
      expect([...pill.classList]).toEqual(["pill", look]);
      expect(pill.textContent).toBe(words);
      // Only Verified shows a check, which adds nothing to its words.
      const check = pill.querySelector("svg");
      expect(Boolean(check)).toBe(state === "verified");
      if (check) expect(check.getAttribute("aria-hidden")).toBe("true");
      unmount();
    }
  });
});
