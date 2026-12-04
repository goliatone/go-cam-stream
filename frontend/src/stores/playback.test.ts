import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CameraList } from "../services/contracts";
import type { PlaybackSnapshot } from "../services/playback";
import { createCatalogStore } from "./catalog";
import { createPlaybackStore } from "./playback";

const control = vi.hoisted(() => ({
  changed: undefined as ((value: PlaybackSnapshot | undefined) => void) | undefined,
  select: vi.fn().mockResolvedValue(undefined),
  retry: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  dispose: vi.fn().mockResolvedValue(undefined),
  observe: vi.fn(),
}));
vi.mock("../services/playback", () => ({
  PlaybackController: class {
    constructor(_api: unknown, changed: typeof control.changed) {
      control.changed = changed;
    }
    select = control.select;
    retry = control.retry;
    stop = control.stop;
    dispose = control.dispose;
    observe = control.observe;
  },
}));

const cameras: CameraList = {
  cameras: [
    {
      id: "porch",
      name: "Porch",
      availability: "idle",
      can_move: true,
      streams: [
        { id: "default", name: "Default", capabilities: { video: true, audio: true } },
        { id: "compact", name: "Compact", capabilities: { video: true, audio: false } },
      ],
    },
    {
      id: "garage",
      name: "Garage",
      availability: "idle",
      streams: [{ id: "default", name: "Default", capabilities: { video: true, audio: false } }],
    },
  ],
};
const porch = { camera_id: "porch", stream_id: "default" };
function setup() {
  const api = {
    list: vi.fn(async () => cameras),
    status: vi.fn(),
    create: vi.fn(),
    close: vi.fn(),
    move: vi.fn(async () => {}),
  };
  const catalog = createCatalogStore(api);
  return { api, catalog, playback: createPlaybackStore(api, catalog) };
}
beforeEach(() => vi.clearAllMocks());
afterEach(() => history.replaceState(null, "", "/"));

describe("playback store", () => {
  it("reads the view the page address asks for", () => {
    history.replaceState(null, "", "/?camera=garage&stream=default");
    expect(setup().playback.initialSelection).toEqual({ camera_id: "garage", stream_id: "default" });
  });

  it("plays a stream with its capabilities and keeps the address on it", async () => {
    const { catalog, playback } = setup();
    await catalog.refresh();
    playback.select({ camera_id: "porch", stream_id: "compact" });
    expect(control.select).toHaveBeenLastCalledWith(
      { camera_id: "porch", stream_id: "compact" },
      { video: true, audio: false },
    );
    expect(location.search).toBe("?camera=porch&stream=compact");
    // The grid plays nothing and leaves the address alone.
    playback.select(undefined);
    expect(control.select).toHaveBeenLastCalledWith(undefined, undefined);
    expect(location.search).toBe("?camera=porch&stream=compact");
  });

  it("publishes the session with its status and actions", async () => {
    const { catalog, playback } = setup();
    await catalog.refresh();
    const seen = vi.fn();
    playback.subscribe(seen);
    control.changed!({
      selection: porch,
      state: "playing",
      media: null,
      status: { stream_id: "default", state: "playing", viewers: 2, observed_at: null },
      statusAt: 10,
    });
    expect(seen).toHaveBeenCalled();
    const viewer = playback.get().viewer!;
    expect(viewer).toMatchObject({
      selection: porch,
      status: { viewers: 2 },
      statusAt: 10,
      presentation: { state: "playing", needsPlay: false, paused: false, reloadRequired: false },
    });
    await viewer.presentation.actions!.onStop!();
    expect(control.stop).toHaveBeenCalledOnce();
    viewer.presentation.actions!.onRetry!();
    expect(control.retry).toHaveBeenCalledOnce();
    // No session, nothing to show.
    control.changed!(undefined);
    expect(playback.get().viewer).toBeUndefined();
  });

  it("offers pan and tilt only while a camera that can move plays", async () => {
    const { api, catalog, playback } = setup();
    await catalog.refresh();
    control.changed!({ selection: porch, state: "connecting", media: null });
    expect(playback.get().viewer!.presentation.actions!.onMove).toBeUndefined();
    control.changed!({ selection: porch, state: "playing", media: null });
    await playback.get().viewer!.presentation.actions!.onMove!("left");
    expect(api.move).toHaveBeenCalledWith("porch", "left");
    const garage = { camera_id: "garage", stream_id: "default" };
    control.changed!({ selection: garage, state: "playing", media: null });
    expect(playback.get().viewer!.presentation.actions!.onMove).toBeUndefined();
  });

  it("loads the camera list again once when playback is refused for lost access", async () => {
    const { api, catalog } = setup();
    await catalog.refresh();
    const denied: PlaybackSnapshot = {
      selection: porch,
      state: "failed",
      media: null,
      error: { code: "access_denied", message: "", retryable: false },
    };
    control.changed!(denied);
    expect(api.list).toHaveBeenCalledTimes(2);
    control.changed!({ ...denied });
    expect(api.list).toHaveBeenCalledTimes(2);
  });

  it("ends the session when stopped and publishes nothing after", async () => {
    const { catalog, playback } = setup();
    await catalog.refresh();
    const stop = playback.start();
    expect(control.observe).toHaveBeenCalledWith(true);
    stop();
    expect(control.dispose).toHaveBeenCalledOnce();
    control.changed!({ selection: porch, state: "playing", media: null });
    expect(playback.get().viewer).toBeUndefined();
  });

  it("plays the selection again after its source was reset", async () => {
    const { playback } = setup();
    await playback.recovered();
    expect(control.stop).toHaveBeenCalledOnce();
    expect(control.retry).toHaveBeenCalledOnce();
    expect(control.stop.mock.invocationCallOrder[0]).toBeLessThan(control.retry.mock.invocationCallOrder[0]!);
  });
});
