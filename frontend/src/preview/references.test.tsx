import { cleanup, render, screen } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FixtureApp } from "../stores/fixtures";
import { references } from "./references";
import { holdClock, sampleLive, sampleTime } from "./sample";

afterEach(cleanup);
const built = references.filter((reference) => reference.state);

describe("proposal references", () => {
  it("lists each screen once, with a state for this phase's", () => {
    expect(new Set(references.map(({ id }) => id)).size).toBe(references.length);
    expect(built.map(({ id }) => id)).toEqual([
      "04a-live-playing",
      "04b-live-reconnecting",
      "04c-live-unavailable",
      "05b-wall-comfortable",
      "06-phone",
      "07a-add-source-first-run",
      "07b-add-source-adding-another",
      "08a-add-details-network-camera",
      "08b-add-details-tapo-c260",
      "08c-add-details-mac-app",
      "09a-add-check-checking",
      "09b-add-check-passed",
      "09c-add-check-failed",
      "10-add-done",
      "11-cameras",
      "12a-camera-overview-all-good",
      "12b-camera-overview-camera-unreachable",
      "13a-camera-connection-editing",
      "13b-camera-connection-checking",
      "13c-camera-connection-check-failed",
      "13d-camera-connection-server-config",
      "14a-camera-pan-tilt-verified",
      "14b-camera-pan-tilt-not-set-up",
      "15a-camera-patrol-scheduled",
      "15b-camera-patrol-running",
      "15c-camera-patrol-paused",
    ]);
    expect(references.filter(({ state }) => !state).map(({ spec }) => spec)).not.toContain("web-redesign-shell-routes");
  });

  it.each(built)("shows $id from the sample installation at its route", async ({ route, state }) => {
    const reported: string[] = [];
    render(<FixtureApp route={route} {...state!({ at: performance.now(), report: (event) => reported.push(event) })} />);
    const heading = await screen.findByRole("heading", { level: 1 });
    if (route.startsWith("/add")) {
      expect(heading.textContent).toBe(route.startsWith("/add/done") ? "Camera saved" : "Add camera");
      if (route === "/add") expect(screen.getByRole("radio", { name: /Network camera/ })).toBeTruthy();
      else if (route === "/add/details") expect(screen.getByRole("heading", { name: "What the check tests" })).toBeTruthy();
      else if (route === "/add/check") expect(screen.getByRole("region", { name: "Connection check" })).toBeTruthy();
      else expect(screen.getByRole("link", { name: "Watch now" })).toBeTruthy();
      return;
    }
    if (route.startsWith("/cameras/")) {
      expect(heading.textContent).toBe(route.includes("back-garden") ? "Back garden" : "Front door");
      const name = route.endsWith("/patrol") ? "Patrol" : route.endsWith("/connection") ? "Connection" : route.endsWith("/pan-tilt") ? "Live preview" : "Who is watching";
      await screen.findByRole("heading", { name });
      return;
    }
    expect(heading.textContent).toBe(route === "/cameras" ? "Cameras" : route === "/live/wall" ? "All cameras" : "Front door");
    for (const name of ["Front door", "Driveway", "Living room", "Back garden", "Garage", "MacBook camera"])
      expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    // Showing the state asks for nothing the sample would have to ignore.
    expect(reported).toEqual([]);
  });

  it("holds the page's clocks until released", () => {
    const { at, release } = holdClock();
    try {
      expect(Date.now()).toBe(sampleTime);
      expect(new Date().getTime()).toBe(sampleTime);
      expect(new Date(0).getTime()).toBe(0);
      expect(performance.now()).toBe(at);
    } finally {
      release();
    }
    expect(Date.now()).not.toBe(sampleTime);
  });

  it("sends one short move when the operator activates a pad button", async () => {
    const report = vi.fn();
    const user = userEvent.setup();
    render(<FixtureApp {...sampleLive({ at: performance.now(), report }, "playing")} route="/live?camera=front-door" />);
    const up = await screen.findByRole("button", { name: "Move camera up" });
    up.focus();
    await user.keyboard("{Enter}");
    expect(report).toHaveBeenCalledExactlyOnceWith("Move up callback; preview only");
  });
});
