import { act, cleanup, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ManagementActions, ManagementView } from "../../components/camera-management";
import { cameraTabs } from "../../components/camera-tabs";
import { describeView } from "../../components/status";
import type { CameraSettings, CameraSummary } from "../../services/contracts";
import { navigate } from "../../shell/router";
import { FixtureApp as App, type FixtureProps } from "../../stores/fixtures";
import type { ViewerInput } from "../../stores/playback";
// The page and its sections load on first use; loaded here, they show within
// a test's wait.
import "./camera-page";
import "../../components/camera-sections";

afterEach(cleanup);

const stream = { id: "default", name: "Default", capabilities: { video: true, audio: true } };
// A camera this manager added, one that moves, and one that does neither.
const porch: CameraSummary = {
  id: "porch",
  name: "Porch",
  availability: "playing",
  can_update_credentials: true,
  can_remove: true,
  streams: [stream],
};
const garden: CameraSummary = {
  id: "garden",
  name: "Garden",
  availability: "idle",
  can_move: true,
  can_configure_movement: true,
  streams: [stream],
};
const hall: CameraSummary = { id: "hall", name: "Hall", availability: "offline", streams: [stream] };
const cameras = [porch, garden, hall];
const view: ManagementView = { phase: "editing", storageReady: true };
const settings: CameraSettings = {
  camera_id: "porch",
  name: "Porch",
  endpoint: "rtsp://porch.local/live",
  dial_address: "192.0.2.5:554",
  authentication: "credentials",
  catalog_revision: { runtime_epoch: "epoch", generation: 1 },
};
const actions = (): ManagementActions => ({
  submit: vi.fn(),
  importFiles: vi.fn(),
  test: vi.fn(),
  cancelTest: vi.fn(),
  save: vi.fn(),
  recover: vi.fn(),
  cancel: vi.fn(),
  close: vi.fn(),
  watch: vi.fn(),
  reset: vi.fn(),
});
/**
 * What the management host gives a page: settings it can open for any
 * camera, and those of `camera` once open.
 */
const manage = (camera: CameraSummary): Partial<FixtureProps> => ({
  openCamera: () => () => () => {},
  cameraPage: {
    id: camera.id,
    sections: {
      view: { ...view, credentialTarget: { id: camera.id, name: camera.name } },
      actions: actions(),
      settings: { camera },
    },
  },
});
const heading = () => screen.getByRole("heading", { level: 1 });
const tabs = () =>
  within(screen.getByRole("navigation", { name: "Camera" }))
    .getAllByRole("link")
    .map((tab) => `${tab.textContent} ${tab.getAttribute("href")}${tab.getAttribute("aria-current") ? " (current)" : ""}`);
const facts = () => [...document.querySelectorAll(".drawer-facts div")].map((fact) => fact.textContent);

describe("camera page", () => {
  it("shows only what the camera list says to those who cannot change the camera", async () => {
    render(<App catalog={{ cameras }} route="/cameras/porch/connection" />);
    await screen.findByRole("heading", { level: 1, name: "Porch" });
    // No tabs and no controls; a tab's address shows Overview.
    expect(screen.queryByRole("navigation", { name: "Camera" })).toBeNull();
    expect(within(screen.getByRole("main")).queryAllByRole("button")).toEqual([]);
    expect(screen.queryByLabelText("Address")).toBeNull();
    expect(facts()).toEqual(["StatusLive", "StreamDefault", "MediaVideo + audio"]);
    expect(within(screen.getByRole("main")).getByRole("link", { name: "Watch" }).getAttribute("href")).toBe(
      "/live?camera=porch",
    );
    await waitFor(() => expect(document.title).toBe("Porch · Overview · camstream"));
  });

  it("gives each camera the tabs its sections need", async () => {
    // Without the management view, Overview alone.
    expect(cameraTabs(porch)).toEqual(["camera"]);
    // Connection is for a camera this manager added, and Pan & tilt joins it
    // once its settings are read.
    expect(cameraTabs(porch, view)).toEqual(["camera", "camera_connection"]);
    expect(cameraTabs(porch, { ...view, settings })).toEqual(["camera", "camera_connection", "camera_pan_tilt"]);
    // A camera that moves, such as a startup camera, has Pan & tilt.
    expect(cameraTabs(garden, view)).toEqual(["camera", "camera_pan_tilt"]);
    expect(cameraTabs(hall, view)).toEqual(["camera"]);

    render(<App catalog={{ cameras }} route="/cameras/porch/connection" {...manage(porch)} />);
    await screen.findByRole("navigation", { name: "Camera" });
    expect(tabs()).toEqual(["Overview /cameras/porch", "Connection /cameras/porch/connection (current)"]);
    await waitFor(() => expect(document.title).toBe("Porch · Connection · camstream"));
    expect(await screen.findByLabelText("Address")).toBeTruthy();
    cleanup();
    // An address for a tab the camera does not have shows Overview.
    render(<App catalog={{ cameras }} route="/cameras/garden/connection" {...manage(garden)} />);
    await screen.findByRole("navigation", { name: "Camera" });
    expect(tabs()).toEqual(["Overview /cameras/garden (current)", "Pan & tilt /cameras/garden/pan-tilt"]);
    expect(await screen.findByRole("region", { name: "Status" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Garden · Overview · camstream"));
    cleanup();
    // One tab needs no tab list.
    render(<App catalog={{ cameras }} route="/cameras/hall" {...manage(hall)} />);
    await screen.findByRole("region", { name: "Status" });
    expect(screen.queryByRole("navigation", { name: "Camera" })).toBeNull();
  });

  it("shows one status for the camera, in its header and in its sections", async () => {
    // A session this page plays outranks the list, wherever the status shows.
    const viewer = {
      selection: { camera_id: "garden", stream_id: "default" },
      presentation: { state: "connecting", actions: {} },
    } as unknown as ViewerInput;
    render(<App catalog={{ cameras }} route="/cameras/garden" viewer={viewer} {...manage(garden)} />);
    await screen.findByRole("region", { name: "Status" });
    const { label } = describeView({ state: "connecting" });
    expect(document.querySelector(".page-head")!.textContent).toContain(label);
    expect(facts()[0]).toBe(`Status${label}`);
  });

  it("says a camera is not available, whether it never existed, is hidden or was removed", async () => {
    const { rerender } = render(<App catalog={{ cameras: [] }} loading route="/cameras/never-made" />);
    // The list decides, so its first load names no camera yet.
    await waitFor(() => expect(document.title).toBe("Cameras · camstream"));
    rerender(<App catalog={{ cameras }} route="/cameras/never-made" />);
    await screen.findByRole("heading", { level: 1, name: "Camera not available" });
    expect(screen.getByText("It may have been removed, or it isn’t shared with you.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Cameras" }).getAttribute("href")).toBe("/cameras");
    // The view never repeats the address's ID.
    expect(screen.getByRole("main").textContent).not.toContain("never-made");
    await waitFor(() => expect(document.title).toBe("Camera not available · camstream"));
    // A camera that leaves the list while its page is open says the same, and
    // takes focus.
    act(() => navigate("/cameras/porch"));
    await waitFor(() => expect(heading().textContent).toBe("Porch"));
    rerender(<App catalog={{ cameras: [garden, hall] }} route="/cameras/never-made" />);
    expect(heading().textContent).toBe("Camera not available");
    expect(document.activeElement).toBe(heading());
  });

  it("keeps focus on a tab that is chosen and moves it to the heading of another camera", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<App catalog={{ cameras }} route="/cameras/porch" {...manage(porch)} />);
    const connection = await screen.findByRole("link", { name: "Connection" });
    await user.click(connection);
    expect(location.pathname).toBe("/cameras/porch/connection");
    expect(connection.getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(connection);
    // Every tab stays mounted, so what was typed on one outlasts a change of tab.
    await user.type(screen.getByLabelText("Username"), "admin");
    await user.click(screen.getByRole("link", { name: "Overview" }));
    await user.click(screen.getByRole("link", { name: "Connection" }));
    expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("admin");
    act(() => navigate("/cameras/garden"));
    rerender(<App catalog={{ cameras }} route="/cameras/porch" {...manage(garden)} />);
    await waitFor(() => expect(heading().textContent).toBe("Garden"));
    expect(document.activeElement).toBe(heading());
  });
});
