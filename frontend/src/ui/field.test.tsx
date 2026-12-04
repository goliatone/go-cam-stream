import { cleanup, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { Field } from "./field";

afterEach(cleanup);

/** The text of what describes a control, in the order a screen reader reads it. */
const description = (control: Element) =>
  (control.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent);

describe("field", () => {
  it("labels its control, then describes it by its hints, the error and its own notes", () => {
    const address = (error?: string) => (
      <>
        <Field
          label="Camera address"
          hint={["The address on your network.", "", "Not localhost."]}
          {...(error ? { error } : {})}
          mono
        >
          <input aria-describedby="shared" />
        </Field>
        <p id="shared">Both fields use the same sign-in.</p>
      </>
    );
    const { rerender } = render(address());
    const input = screen.getByLabelText("Camera address");
    expect(input.className).toBe("input mono");
    // An empty hint is left out.
    expect(description(input)).toEqual([
      "The address on your network.",
      "Not localhost.",
      "Both fields use the same sign-in.",
    ]);
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    rerender(address("Enter an address without spaces."));
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("Enter an address without spaces.");
    expect(screen.getByRole("alert").className).toBe("hint error");
    expect(description(input)).toEqual([
      "The address on your network.",
      "Not localhost.",
      "Enter an address without spaces.",
      "Both fields use the same sign-in.",
    ]);
  });

  it("keeps a control's own id and class, and draws only text inputs as fields", () => {
    render(
      <>
        <Field label="Viewpoint 1">
          <select id="patrol-viewpoint-0" class="wide">
            <option>Door</option>
          </select>
        </Field>
        <Field label="Name" hint="Shown in the camera list.">
          <input class="wide" />
        </Field>
        <Field label="Other name">
          <input />
        </Field>
      </>,
    );
    const select = screen.getByLabelText("Viewpoint 1");
    expect(select.id).toBe("patrol-viewpoint-0");
    expect(select.className).toBe("wide");
    expect(select.hasAttribute("aria-describedby")).toBe(false);
    const name = screen.getByLabelText("Name");
    expect(name.className).toBe("input wide");
    expect(description(name)).toEqual(["Shown in the camera list."]);
    // Each field names its own control.
    expect(screen.getByLabelText("Other name")).not.toBe(name);
    expect(screen.getByLabelText("Other name").id).not.toBe(name.id);
  });
});
