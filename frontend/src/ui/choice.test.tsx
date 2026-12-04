import { cleanup, render, screen } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { useState } from "preact/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checkbox, Segmented } from "./choice";

afterEach(cleanup);

describe("checkbox", () => {
  it("stays a native checkbox in both looks, which Space toggles", async () => {
    const user = userEvent.setup();
    const changed = vi.fn();
    render(
      <>
        <Checkbox label="Reverse left and right" onChange={changed} />
        <Checkbox look="switch" label="Requires sign-in" defaultChecked aria-describedby="note" />
        <Checkbox label="Run daily" disabled />
        <p id="note">The camera asks for a username and password.</p>
      </>,
    );
    const check = screen.getByRole("checkbox", { name: "Reverse left and right" });
    expect(check.parentElement?.className).toBe("check");
    await user.click(check);
    expect((check as HTMLInputElement).checked).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);

    // The switch look is announced as a switch.
    const toggle = screen.getByRole("switch", { name: "Requires sign-in" }) as HTMLInputElement;
    expect(toggle.parentElement?.className).toBe("switch");
    expect(toggle.getAttribute("aria-describedby")).toBe("note");
    expect(toggle.checked).toBe(true);
    toggle.focus();
    await user.keyboard(" ");
    expect(toggle.checked).toBe(false);

    const off = screen.getByRole("checkbox", { name: "Run daily" }) as HTMLInputElement;
    await user.click(off);
    expect(off.checked).toBe(false);
  });
});

describe("segmented control", () => {
  const MODES = [
    ["rtsp", "RTSP address"],
    ["onvif", "ONVIF camera"],
    ["mac", "Camstream Mac app"],
  ] as const;
  type Mode = (typeof MODES)[number][0];

  function Modes({ chosen, disabled }: { chosen: (mode: Mode) => void; disabled?: boolean }) {
    const [mode, setMode] = useState<Mode | undefined>("rtsp");
    return (
      <Segmented
        label="Camera type"
        name="mode"
        options={MODES}
        value={mode}
        disabled={disabled}
        onChange={(next) => {
          setMode(next);
          chosen(next);
        }}
      />
    );
  }

  it("names its group, and moves the choice by click and by the arrow keys", async () => {
    const user = userEvent.setup();
    const chosen = vi.fn();
    render(<Modes chosen={chosen} />);
    expect(screen.getByRole("radiogroup", { name: "Camera type" }).className).toBe("segmented");
    const radio = (name: string) => screen.getByRole("radio", { name }) as HTMLInputElement;
    expect(radio("RTSP address").checked).toBe(true);

    await user.click(radio("ONVIF camera"));
    expect(radio("ONVIF camera").checked).toBe(true);
    expect(chosen).toHaveBeenLastCalledWith("onvif");

    await user.keyboard("{ArrowRight}");
    expect(radio("Camstream Mac app").checked).toBe(true);
    expect(document.activeElement).toBe(radio("Camstream Mac app"));
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(radio("RTSP address").checked).toBe(true);
    expect(chosen.mock.calls.map(([mode]) => mode)).toEqual(["onvif", "mac", "onvif", "rtsp"]);
  });

  it("holds its choice while disabled", async () => {
    const user = userEvent.setup();
    const chosen = vi.fn();
    render(<Modes chosen={chosen} disabled />);
    await user.click(screen.getByRole("radio", { name: "ONVIF camera" }));
    expect((screen.getByRole("radio", { name: "RTSP address" }) as HTMLInputElement).checked).toBe(true);
    expect(chosen).not.toHaveBeenCalled();
  });
});
