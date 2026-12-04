import { afterEach, describe, expect, it, vi } from "vitest";
import type { CameraList, CatalogRevision } from "../services/contracts";
import { PlaybackError } from "../services/api";
import { AVAILABILITY_MS, createCatalogStore } from "./catalog";
import samples from "../../../data/api/examples.json";

const rev = (generation: number): CatalogRevision => ({ runtime_epoch: "epoch", generation });
const list = (generation: number): CameraList => ({ ...(samples.catalog as CameraList), revision: rev(generation) });
const settle = () => vi.advanceTimersByTimeAsync(0);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("catalog store", () => {
  it("loads the list once started", async () => {
    const api = { list: vi.fn(async () => list(1)) };
    const store = createCatalogStore(api);
    expect(store.get()).toEqual({ catalog: { cameras: [] }, loading: true, stale: false });
    const stop = store.start();
    await vi.waitFor(() => expect(store.get().loading).toBe(false));
    expect(store.get()).toEqual({ catalog: list(1), loading: false, error: undefined, stale: false });
    stop();
  });

  it("never shows a list older than the one on screen or than a save's", async () => {
    const api = { list: vi.fn(async () => list(2)) };
    const store = createCatalogStore(api);
    await expect(store.refresh()).resolves.toEqual(rev(2));
    // An older reply is refused and the list kept.
    api.list.mockResolvedValueOnce(list(1));
    await expect(store.refresh()).rejects.toThrow();
    expect(store.get().catalog.revision).toEqual(rev(2));
    // A save waits for a list at least as new as its own revision.
    await expect(store.refresh(rev(3))).rejects.toThrow();
    api.list.mockResolvedValueOnce(list(3));
    await expect(store.refresh(rev(3))).resolves.toEqual(rev(3));
  });

  it("keeps the list after a failed refresh, every camera's status unknown, until one succeeds", async () => {
    const api = { list: vi.fn(async () => list(1)) };
    const store = createCatalogStore(api);
    await store.refresh();
    api.list.mockRejectedValueOnce(new PlaybackError("server_unavailable"));
    await expect(store.refresh()).rejects.toThrow();
    const { catalog, stale, error } = store.get();
    expect(stale).toBe(true);
    expect(error).toBeUndefined();
    expect(catalog.cameras.map((camera) => [camera.id, camera.availability])).toEqual([
      ["room1", "unknown"],
      ["room2", "unknown"],
    ]);
    await store.refresh();
    expect(store.get()).toMatchObject({ catalog: list(1), stale: false });
  });

  it("empties the list when access is denied", async () => {
    const api = { list: vi.fn(async () => list(1)) };
    const store = createCatalogStore(api);
    await store.refresh();
    api.list.mockRejectedValueOnce(new PlaybackError("access_denied", false));
    await expect(store.refresh()).rejects.toThrow();
    expect(store.get()).toMatchObject({ catalog: { cameras: [] }, error: { code: "access_denied" } });
  });

  it("says the server is unavailable when Try again fails, and loads on the next", async () => {
    const api = { list: vi.fn(async (): Promise<CameraList> => { throw new TypeError("network"); }) };
    const store = createCatalogStore(api);
    store.reload();
    await vi.waitFor(() => expect(store.get().loading).toBe(false));
    expect(store.get()).toMatchObject({ catalog: { cameras: [] }, error: { code: "server_unavailable", retryable: true } });
    api.list.mockResolvedValueOnce(list(1));
    store.reload();
    expect(store.get()).toMatchObject({ loading: true, error: undefined });
    await vi.waitFor(() => expect(store.get().loading).toBe(false));
    expect(store.get()).toMatchObject({ catalog: list(1), error: undefined });
  });

  it("ignores a reply that a newer request overtook", async () => {
    let first!: (value: CameraList) => void;
    const api = {
      list: vi
        .fn<(signal?: AbortSignal) => Promise<CameraList>>()
        .mockImplementationOnce(() => new Promise((resolve) => (first = resolve)))
        .mockResolvedValueOnce(list(2)),
    };
    const store = createCatalogStore(api);
    const late = store.refresh();
    expect(api.list.mock.calls[0]![0]!.aborted).toBe(false);
    await store.refresh();
    // The newer request aborts the older one.
    expect(api.list.mock.calls[0]![0]!.aborted).toBe(true);
    first(list(1));
    await late;
    expect(store.get().catalog.revision).toEqual(rev(2));
  });

  it("polls while the page is visible, pauses while hidden and stops with the store", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const api = { list: vi.fn(async () => list(1)) };
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const store = createCatalogStore(api);
    const stop = store.start();
    await settle();
    expect(api.list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(AVAILABILITY_MS);
    expect(api.list).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(AVAILABILITY_MS);
    expect(api.list).toHaveBeenCalledTimes(3);
    // Hidden pages ask for nothing until shown again, which asks at once.
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(AVAILABILITY_MS * 3);
    expect(api.list).toHaveBeenCalledTimes(3);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(api.list).toHaveBeenCalledTimes(4);
    stop();
    await vi.advanceTimersByTimeAsync(AVAILABILITY_MS * 3);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(api.list).toHaveBeenCalledTimes(4);
  });

  it("loads again when the page returns from the back-forward cache", async () => {
    const api = { list: vi.fn(async () => list(1)) };
    const store = createCatalogStore(api);
    const stop = store.start();
    await vi.waitFor(() => expect(store.get().loading).toBe(false));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(api.list).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(store.get().loading).toBe(true);
    expect(api.list).toHaveBeenCalledTimes(2);
    stop();
  });
});
