import { cleanup, render, screen, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CameraSummary } from "../../services/contracts";
import { FixtureApp as App } from "../../stores/fixtures";
// The list loads on first use; loaded here, it shows within a test's wait.
import "./cameras";

afterEach(cleanup);

const stream = { id: "default", name: "Default", capabilities: { video: true, audio: false } };
const cameras: CameraSummary[] = [
  { id: "porch", name: "Porch", availability: "playing", streams: [stream] },
  { id: "garden", name: "Garden", availability: "failed", streams: [stream] },
  { id: "hall", name: "Hall", availability: "idle", streams: [stream] },
  { id: "doorbell", name: "Doorbell", availability: "idle", streams: [] },
];
const main = () => within(screen.getByRole("main"));
const rows = () =>
  main()
    .getAllByRole("link")
    .map((row) => `${row.querySelector("strong")!.textContent}: ${row.querySelector(".camera-label")!.textContent!.slice(row.querySelector("strong")!.textContent!.length) || "-"} ${row.getAttribute("href")}`);

describe("Cameras", () => {
  it("lists every camera with its status, each linking to its page", async () => {
    render(<App catalog={{ cameras }} route="/cameras" />);
    await screen.findByRole("list");
    // Each row says what Live and the camera panel say; a failed camera is
    // dimmed, an idle one shows no pill.
    expect(rows()).toEqual([
      "Porch: Live /cameras/porch",
      "Garden: Unavailable /cameras/garden",
      "Hall: - /cameras/hall",
      "Doorbell: No supported streams /cameras/doorbell",
    ]);
    expect(main().getByRole("link", { name: /Garden/ }).classList.contains("dim")).toBe(true);
    // Add camera is for those who can manage cameras.
    expect(main().queryByRole("button", { name: "Add camera" })).toBeNull();
  });

  it("offers Add camera to managers, and their first step for an empty list", async () => {
    const user = userEvent.setup();
    const onAddCamera = vi.fn();
    const { rerender } = render(<App catalog={{ cameras }} route="/cameras" onAddCamera={onAddCamera} />);
    await user.click(await main().findByRole("button", { name: "Add camera" }));
    expect(onAddCamera).toHaveBeenCalledOnce();
    rerender(<App catalog={{ cameras: [] }} route="/cameras" onAddCamera={onAddCamera} />);
    expect(main().getByRole("heading", { level: 1 }).textContent).toBe("Cameras");
    expect(main().getByRole("status").textContent).toContain("Add your first camera");
    await user.click(main().getByRole("button", { name: "Add Camera" }));
    expect(onAddCamera).toHaveBeenCalledTimes(2);
    rerender(<App catalog={{ cameras: [] }} route="/cameras" />);
    expect(main().getByText("Ask your Camstream administrator for camera access.")).toBeTruthy();
  });

  it("shows skeleton rows while the list loads, and the list's failure", async () => {
    const { rerender } = render(<App catalog={{ cameras: [] }} loading route="/cameras" />);
    expect((await main().findByRole("status")).getAttribute("aria-busy")).toBe("true");
    expect(document.querySelectorAll(".row-skeleton")).toHaveLength(3);
    rerender(
      <App
        catalog={{ cameras: [] }}
        error={{ code: "backend_unavailable", message: "never render this", retryable: true }}
        route="/cameras"
      />,
    );
    expect(main().getByRole("alert")).toBeTruthy();
    expect(main().getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("never render this")).toBeNull();
  });
});
