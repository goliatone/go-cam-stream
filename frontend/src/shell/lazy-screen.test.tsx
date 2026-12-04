import { act, cleanup, render, screen } from "@testing-library/preact";
import type { ComponentType } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CameraSummary } from "../services/contracts";
import { useFixtureStores, type FixtureProps } from "../stores/fixtures";
import { lazyScreen, type CameraScreenProps } from "./lazy-screen";

afterEach(cleanup);

const camera: CameraSummary = {
  id: "porch",
  name: "Porch",
  availability: "idle",
  streams: [{ id: "default", name: "Default", capabilities: { video: true, audio: false } }],
};
/** A lazy screen over fixture stores, at the address `route` gives. */
function Page({ Screen, ...props }: FixtureProps & { Screen: ComponentType }) {
  useFixtureStores(props);
  return <Screen />;
}
const Loaded = ({ notice }: CameraScreenProps) => (
  <main>
    <h1>Loaded</h1>
    {notice}
  </main>
);

describe("lazy screens", () => {
  it("hold a placeholder while loading, and show at once on later visits", async () => {
    let finish!: (view: ComponentType<CameraScreenProps>) => void;
    const load = vi.fn(() => new Promise<ComponentType<CameraScreenProps>>((resolve) => (finish = resolve)));
    const Screen = lazyScreen(load);
    render(<Page Screen={Screen} catalog={{ cameras: [camera] }} route="/cameras/porch" />);
    expect(screen.getByRole("main").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    await act(async () => finish(Loaded));
    expect(screen.getByRole("heading", { name: "Loaded" })).toBeTruthy();
    cleanup();
    // A stale list's notice reaches the screen.
    render(<Page Screen={Screen} catalog={{ cameras: [camera] }} catalogStale route="/cameras/porch" />);
    expect(screen.getByRole("heading", { name: "Loaded" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Camera list may be out of date.");
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(load).toHaveBeenCalledOnce();
  });

  it("offer to load the page again when the screen fails to load", async () => {
    const Screen = lazyScreen(() => Promise.reject(new Error("offline")));
    render(<Page Screen={Screen} catalog={{ cameras: [camera] }} route="/cameras/porch?from=wall" />);
    const retry = await screen.findByRole("link", { name: "Try again" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Couldn’t load this page");
    // A link the router leaves to the browser, which loads the address afresh.
    expect(retry.getAttribute("href")).toBe("/cameras/porch?from=wall");
    expect(retry.getAttribute("target")).toBe("_self");
  });

  it("show the camera list's failure instead of the screen, and with empty its first step", async () => {
    const Screen = lazyScreen(async () => Loaded);
    const List = lazyScreen(async () => Loaded, true);
    const { rerender } = render(
      <Page
        Screen={Screen}
        catalog={{ cameras: [] }}
        error={{ code: "backend_unavailable", message: "never render this", retryable: true }}
        route="/cameras/porch"
      />,
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Loaded" })).toBeNull();
    // An empty list is for the screen to say, unless it asks the shell.
    rerender(<Page Screen={Screen} catalog={{ cameras: [] }} route="/cameras/porch" />);
    expect(await screen.findByRole("heading", { name: "Loaded" })).toBeTruthy();
    cleanup();
    render(<Page Screen={List} catalog={{ cameras: [] }} route="/cameras" onAddCamera={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Cameras");
    expect(screen.getByRole("button", { name: "Add Camera" })).toBeTruthy();
  });
});
