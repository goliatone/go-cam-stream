import { cleanup, render, screen, within } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { CheckList } from "./check-list";

afterEach(cleanup);

describe("check list", () => {
  it("names each check's state, with a passed check's duration and a failed one's code", () => {
    render(
      <CheckList
        label="Connection check"
        checks={[
          { label: "Reaching the camera", state: "passed", duration: 420 },
          { label: "Receiving video", state: "failed", code: "source_unavailable" },
          { label: "Playing in this browser", state: "checking", duration: 900, code: "camera_busy" },
          { label: "Saving the camera", state: "waiting", code: "camera_busy" },
        ]}
      />,
    );
    const checks = within(screen.getByRole("list", { name: "Connection check" })).getAllByRole(
      "listitem",
    );
    // Screen readers keep the words the connection check has always used.
    expect(checks.map((check) => check.querySelector(".sr-only")!.textContent)).toEqual([
      ": done",
      ": failed",
      ": checking",
      ": waiting",
    ]);
    // Only a passed check shows its duration, and only a failed one its code.
    expect(checks.map((check) => check.querySelector(".check-detail")?.textContent ?? "")).toEqual([
      "0.4 s",
      "source_unavailable",
      "",
      "",
    ]);
    expect(checks.map((check) => check.dataset["state"])).toEqual([
      "passed",
      "failed",
      "checking",
      "waiting",
    ]);
    // The marks are for sight: a check, a cross, and rings the stylesheet draws.
    const marks = checks.map((check) => check.querySelector(".check-mark")!);
    expect(marks.map((mark) => mark.getAttribute("aria-hidden"))).toEqual(["true", "true", "true", "true"]);
    expect(
      marks.map((mark) => mark.querySelector("use")?.getAttribute("href")?.split("#")[1] ?? ""),
    ).toEqual(["check", "cross", "", ""]);
  });

  it("shows no detail for a passed check without a duration", () => {
    render(<CheckList checks={[{ label: "Reaching the camera", state: "passed" }]} />);
    expect(screen.getByRole("listitem").textContent).toBe("Reaching the camera: done");
  });
});
