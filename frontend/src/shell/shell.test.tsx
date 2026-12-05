import { cleanup, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import samples from "../../../data/api/examples.json";
import type { CameraList } from "../services/contracts";
import { FixtureApp as App } from "../stores/fixtures";

afterEach(() => {
  cleanup();
  localStorage.clear();
});
const catalog: CameraList = {
  cameras: [
    { ...samples.catalog.cameras[0]!, availability: "idle" },
    { ...samples.catalog.cameras[1]!, availability: "playing" },
  ],
};
const room1 = { camera_id: "room1", stream_id: "default" };
const room2 = { camera_id: "room2", stream_id: "default" };
const nav = () => screen.getByRole("navigation", { name: "Main" });
const area = (name: string) => within(nav()).getByRole("link", { name });
const list = () => within(document.querySelector<HTMLElement>("#camera-rail")!);
const views = () => within(screen.getByRole("navigation", { name: "View" }));
const heading = () => screen.getByRole("heading", { level: 1 });
const at = () => location.pathname + location.search;
const icon = () => document.querySelector('link[rel~="icon"]')!.getAttribute("href")!;

describe("rail", () => {
  it("marks the current area and offers Add camera to managers", async () => {
    const user = userEvent.setup();
    const onAddCamera = vi.fn();
    const page = render(<App catalog={catalog} />);
    expect(area("Live").getAttribute("aria-current")).toBe("page");
    expect(area("Cameras").getAttribute("aria-current")).toBeNull();
    expect(area("Cameras").getAttribute("href")).toBe("/cameras");
    expect(within(nav()).queryByRole("button", { name: "Add camera" })).toBeNull();
    await user.click(area("Cameras"));
    expect(location.pathname).toBe("/cameras");
    expect(area("Live").getAttribute("aria-current")).toBeNull();
    expect(area("Cameras").getAttribute("aria-current")).toBe("page");
    // Live returns to the camera that played.
    expect(area("Live").getAttribute("href")).toBe("/live?camera=room1");
    // Add camera opens the Add Camera flow, wherever it is chosen.
    page.rerender(<App catalog={catalog} onAddCamera={onAddCamera} />);
    await user.click(within(nav()).getByRole("button", { name: "Add camera" }));
    expect(onAddCamera).toHaveBeenCalledOnce();
  });

  it("opens the camera of a camera page on Live", () => {
    render(<App catalog={catalog} route="/cameras/room2/connection" />);
    expect(area("Live").getAttribute("href")).toBe("/live?camera=room2");
    expect(area("Cameras").getAttribute("aria-current")).toBe("page");
  });
});

describe("screens", () => {
  it("names the tab and focuses the heading of each new screen", async () => {
    const user = userEvent.setup();
    render(<App catalog={catalog} />);
    expect(document.title).toBe("Room 1 · camstream");
    // The first screen leaves focus where the browser put it.
    expect(document.activeElement).toBe(document.body);
    await user.click(area("Cameras"));
    const camerasHeading = await screen.findByRole("heading", { name: "Cameras", level: 1 });
    expect(document.title).toBe("Cameras · camstream");
    expect(icon()).toContain("favicon-idle");
    await waitFor(() => expect(document.activeElement).toBe(camerasHeading));
    await user.click(area("Live"));
    expect(document.title).toBe("Room 1 · camstream");
    expect(document.activeElement).toBe(heading());
    expect(heading().textContent).toBe("Room 1");
    await user.click(views().getByRole("link", { name: "Wall" }));
    expect(document.title).toBe("All cameras · camstream");
    expect(document.activeElement).toBe(heading());
    expect(heading().textContent).toBe("All cameras");
  });

  it("keeps focus on a camera chosen on Live", async () => {
    const user = userEvent.setup();
    render(<App catalog={catalog} />);
    const row = list().getByRole("link", { name: /Room 2/ });
    await user.click(row);
    expect(at()).toBe("/live?camera=room2");
    expect(heading().textContent).toBe("Room 2");
    expect(document.activeElement).toBe(row);
  });

  it("retraces screens and the cameras chosen on Live with back and forward", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<App catalog={catalog} onSelect={onSelect} />);
    await user.click(list().getByRole("link", { name: /Room 2/ }));
    await user.click(views().getByRole("link", { name: "Wall" }));
    await user.click(area("Cameras"));
    expect(at()).toBe("/cameras");
    history.back();
    await waitFor(() => expect(at()).toBe("/live/wall"));
    expect(heading().textContent).toBe("All cameras");
    history.back();
    await waitFor(() => expect(at()).toBe("/live?camera=room2"));
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(room2));
    history.back();
    await waitFor(() => expect(at()).toBe("/live?camera=room1"));
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(room1));
    history.forward();
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(room2));
    expect(heading().textContent).toBe("Room 2");
  });

  it("takes the camera keys only on Live and the wall", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<App catalog={catalog} onSelect={onSelect} route="/cameras" />);
    await user.keyboard("2g?");
    expect(at()).toBe("/cameras");
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
    expect(within(nav()).queryByRole("button", { name: "Keyboard shortcuts" })).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(area("Live"));
    await user.keyboard("2");
    expect(at()).toBe("/live?camera=room2");
    // The rail's shortcuts button lists them where they work.
    await user.click(within(nav()).getByRole("button", { name: "Keyboard shortcuts" }));
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
  });

  it("draws only absolute links and pictures, so deep addresses resolve them", () => {
    const previewFor = () => ({ kind: "frame" as const, url: "data:image/jpeg;base64,eA==", at: 0 });
    for (const route of ["/live", "/live/wall", "/cameras", "/cameras/room1/connection"]) {
      const page = render(<App catalog={catalog} route={route} previewFor={previewFor} onAddCamera={vi.fn()} />);
      for (const [element, attribute] of [["a", "href"], ["img", "src"], ["use", "href"], ["link", "href"]] as const)
        for (const node of document.querySelectorAll(element)) {
          const value = node.getAttribute(attribute);
          if (value !== null) expect(value, `${route} ${element}`).toMatch(/^(?:\/|#|data:)/);
        }
      page.unmount();
    }
  });
});
