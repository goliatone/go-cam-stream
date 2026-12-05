import { cleanup, render, screen } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { sampleCheck } from "../../preview/sample";
import { Check } from "./check";

afterEach(cleanup);

function show(stage: Parameters<typeof sampleCheck>[1]) {
  const fixture = sampleCheck({ at: 0, report: () => {} }, stage).addCamera!;
  const actions = { ...fixture.actions, save: vi.fn(), test: vi.fn() };
  const onEdit = vi.fn();
  render(<Check {...fixture} actions={actions} mode="tapo-c260" onEdit={onEdit} autoStart={false} />);
  return { actions, onEdit };
}

it("shows the three checks and permits stopping an active check", () => {
  show("source_media");
  for (const name of ["Reaching the camera", "Receiving video", "Playing in this browser"])
    expect(screen.getByText(name)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Stop check" })).toBeTruthy();
});

it("shows C260 account instructions after a rejected sign-in", async () => {
  const { actions, onEdit } = show("failed");
  expect(screen.getByText(/Confirm the local username and password/)).toBeTruthy();
  expect(screen.getAllByText("authentication_failed").length).toBeGreaterThan(0);
  await userEvent.click(screen.getByRole("button", { name: "Edit details" }));
  await userEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(onEdit).toHaveBeenCalledOnce();
  expect(actions.test).toHaveBeenCalledWith(expect.any(HTMLVideoElement));
});

it("only offers save after the check and cleanup pass", async () => {
  const { actions } = show("passed");
  expect(screen.getByText("Only you")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Save camera" }));
  expect(actions.save).toHaveBeenCalledOnce();
});
