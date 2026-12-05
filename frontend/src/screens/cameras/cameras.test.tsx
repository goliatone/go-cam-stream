import { cleanup, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { sampleCameras } from "../../preview/sample";
import { FixtureApp } from "../../stores/fixtures";

afterEach(cleanup);
const sample = () => sampleCameras({ at: 0, report: () => {} });

it("joins manager summaries to the visible catalog and links the relevant fixes", async () => {
  render(<FixtureApp {...sample()} route="/cameras" />);
  const attention = await screen.findByRole("region", { name: "Needs attention" });
  expect(within(attention).getByRole("link", { name: "Fix connection" }).getAttribute("href")).toBe("/cameras/garage/connection");
  expect(within(attention).getByRole("link", { name: "Check again" }).getAttribute("href")).toBe("/cameras/front-door/pan-tilt");
  expect(screen.getByText("6 of 8 viewpoints")).toBeTruthy();
  expect(screen.getByText("Change the connection in the configuration file.")).toBeTruthy();
});

it("searches by camera name and skips manager data and requests for a viewer", async () => {
  const readSummaries = vi.fn();
  render(<FixtureApp {...sample()} canAdd={false} onAddCamera={undefined} readSummaries={readSummaries} route="/cameras" />);
  const field = await screen.findByRole("searchbox", { name: "Search cameras" });
  await userEvent.type(field, "gArAgE");
  await waitFor(() => expect(screen.queryByRole("link", { name: /Front door/ })).toBeNull());
  expect(screen.getByRole("link", { name: "Watch Garage" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  expect(readSummaries).not.toHaveBeenCalled();
});
