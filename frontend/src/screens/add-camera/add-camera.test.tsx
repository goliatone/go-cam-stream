import { cleanup, render, screen, waitFor } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { sampleAdd } from "../../preview/sample";
import { FixtureApp } from "../../stores/fixtures";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const fixture = () => sampleAdd({ at: 0, report: () => {} }, true);

it("selects a source by keyboard and resumes Details through /add", async () => {
  const user = userEvent.setup();
  const first = render(<FixtureApp {...fixture()} route="/add/check" />);
  const network = await screen.findByRole("radio", { name: /Network camera/ });
  await waitFor(() => expect(location.pathname).toBe("/add"));
  network.focus();
  await user.keyboard("{ArrowDown}");
  expect((screen.getByRole("radio", { name: /Tapo/ }) as HTMLInputElement).checked).toBe(true);
  await user.click(screen.getByRole("button", { name: "Continue" }));
  expect(location.pathname).toBe("/add/details");
  first.unmount();
  render(<FixtureApp {...fixture()} route="/add" />);
  await waitFor(() => expect(location.pathname).toBe("/add/details"));
});

it("opens /add from an empty installation for a manager", async () => {
  render(<FixtureApp {...fixture()} route="/" />);
  await screen.findByRole("radio", { name: /Network camera/ });
  expect(location.pathname).toBe("/add");
});

it("opens Live from the root for a viewer and denies a deep link", async () => {
  const first = render(<FixtureApp catalog={{ cameras: [] }} route="/" />);
  expect(location.pathname).toBe("/live");
  first.unmount();
  render(<FixtureApp catalog={{ cameras: [] }} route="/add/details" />);
  await screen.findByText(/Adding cameras needs a camera manager/);
  expect(screen.queryByRole("radio")).toBeNull();
});

it("keeps a pending save recoverable before presenting any other action", async () => {
  const { addCamera, ...rest } = fixture();
  if (!addCamera) throw Error("Missing management fixture");
  const recover = vi.fn();
  render(<FixtureApp {...rest} route="/add/check" addCamera={{
    view: { phase: "recovering", storageReady: true, unresolved: true, checkingSave: true },
    actions: { ...addCamera.actions, recover },
  }} />);
  await userEvent.click(await screen.findByRole("button", { name: "Check again" }));
  expect(recover).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Save camera" })).toBeNull();
  expect(location.pathname).toBe("/add/check");
});

it("shows Done after save with camera-specific next steps and no dialog", async () => {
  const { sampleDone } = await import("../../preview/sample");
  const props = sampleDone({ at: 0, report: () => {} });
  render(<FixtureApp {...props} route="/add/check" />);
  const watch = await screen.findByRole("link", { name: "Watch now" });
  expect(watch.getAttribute("href")).toBe("/live?camera=front-door");
  expect(screen.getByRole("link", { name: "Open camera page" }).getAttribute("href")).toBe("/cameras/front-door");
  expect(screen.getByRole("link", { name: "Set up pan & tilt" }).getAttribute("href")).toBe("/cameras/front-door/pan-tilt");
  await waitFor(() => expect(location.pathname + location.search).toBe("/add/done?camera=front-door"));
  expect(screen.queryByRole("dialog")).toBeNull();
});
