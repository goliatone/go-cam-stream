import { cleanup, render, screen, within } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { Stepper } from "./stepper";

afterEach(cleanup);

describe("stepper", () => {
  it("marks the steps done, the current one and those to come", () => {
    render(
      <Stepper
        label="Steps"
        steps={[
          { label: "Connect", state: "done" },
          { label: "Check", state: "current" },
          { label: "Save", state: "todo" },
        ]}
      />,
    );
    const steps = within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem");
    // Screen readers hear a done step say so and the current one as current.
    expect(steps.map((step) => step.textContent)).toEqual(["Connect (done)", "Check", "Save"]);
    expect(steps.map((step) => step.getAttribute("aria-current"))).toEqual([null, "step", null]);
    expect(steps.map((step) => step.dataset["state"])).toEqual(["done", "current", "todo"]);
    // The marks are for sight: a check once done, and otherwise an empty mark
    // whose number the stylesheet draws.
    const marks = steps.map((step) => step.querySelector(".step-mark")!);
    expect(marks.map((mark) => mark.getAttribute("aria-hidden"))).toEqual(["true", "true", "true"]);
    expect(marks[0]!.querySelector("use")!.getAttribute("href")!.split("#")[1]).toBe("check");
    expect(marks.slice(1).map((mark) => mark.childNodes.length)).toEqual([0, 0]);
  });

  it("follows the flow as it moves on", () => {
    const at = (current: number) =>
      ["Connect", "Check", "Save"].map((label, i) => ({
        label,
        state: i < current ? ("done" as const) : i === current ? ("current" as const) : ("todo" as const),
      }));
    const { rerender } = render(<Stepper label="Steps" steps={at(0)} />);
    const current = () => document.querySelector("[aria-current='step']")?.textContent;
    expect(current()).toBe("Connect");
    rerender(<Stepper label="Steps" steps={at(2)} />);
    expect(current()).toBe("Save");
    expect(document.querySelectorAll(".stepper [data-state='done']")).toHaveLength(2);
  });
});
