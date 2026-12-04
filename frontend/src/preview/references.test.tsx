import { cleanup, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { FixtureApp } from "../stores/fixtures";
import { references } from "./references";
import { holdClock, sampleTime } from "./sample";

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
    ]);
    expect(references.filter(({ state }) => !state).map(({ spec }) => spec)).not.toContain("web-redesign-shell-routes");
  });

  it.each(built)("shows $id from the sample installation at its route", ({ route, state }) => {
    const reported: string[] = [];
    render(<FixtureApp route={route} {...state!({ at: performance.now(), report: (event) => reported.push(event) })} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(route === "/live/wall" ? "All cameras" : "Front door");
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
});
