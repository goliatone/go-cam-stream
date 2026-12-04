import type { CameraList, CatalogRevision, ErrorBody } from "../services/contracts";
import { safeError, type ViewerAPI } from "../services/api";
import { createStore, type Store } from "./store";

/** Camera rows show the server's availability, refreshed this often while visible. */
export const AVAILABILITY_MS = 4000;

export interface CatalogState {
  catalog: CameraList;
  loading: boolean;
  error?: ErrorBody | undefined;
  /** A refresh failed: the list is kept, with every camera's status unknown. */
  stale: boolean;
}
export interface CatalogStore extends Store<CatalogState> {
  /** Asks for the list again; it rejects when the list stays stale or older than `minimum`. */
  refresh(minimum?: CatalogRevision): Promise<CatalogRevision | undefined>;
  /** Shows loading and asks for the list again, as Try again does. */
  reload(): void;
  /** Loads the list and keeps it current while the page is visible; returns the stop. */
  start(): () => void;
}

const older = (next: CatalogRevision | undefined, than: CatalogRevision | undefined) =>
  next && than && next.runtime_epoch === than.runtime_epoch && next.generation < than.generation;

/** The cameras this person may watch, from the server. */
export function createCatalogStore(api: Pick<ViewerAPI, "list">): CatalogStore {
  const store = createStore<CatalogState>({ catalog: { cameras: [] }, loading: true, stale: false });
  const update = (patch: Partial<CatalogState>) => store.set({ ...store.get(), ...patch });
  let sequence = 0;
  let abort: AbortController | undefined;
  let alive = true;
  async function refresh(minimum?: CatalogRevision) {
    const request = ++sequence;
    abort?.abort();
    abort = new AbortController();
    try {
      const result = await api.list(abort.signal);
      if (alive && request === sequence) {
        // A list older than the one shown, or than a save's, is not shown.
        if (older(result.revision, store.get().catalog.revision) || older(result.revision, minimum)) throw Error();
        update({ catalog: result, stale: false });
      }
      const { revision } = store.get().catalog;
      if (minimum && (!revision || older(revision, minimum))) throw Error();
      return revision;
    } catch (reason) {
      if (alive && request === sequence) {
        const { catalog } = store.get();
        if (safeError(reason).code === "access_denied")
          update({ catalog: { cameras: [] }, error: safeError(reason) });
        else
          update({
            catalog: { ...catalog, cameras: catalog.cameras.map((camera) => ({ ...camera, availability: "unknown" as const })) },
            stale: true,
          });
      }
      throw reason;
    }
  }
  function reload() {
    update({ loading: true, error: undefined });
    const request = sequence + 1;
    void refresh()
      .catch((reason) => {
        if (alive && request === sequence && !abort?.signal.aborted)
          update({ catalog: { cameras: [] }, error: safeError(reason, "server_unavailable") });
      })
      .finally(() => {
        if (alive) update({ loading: false });
      });
  }
  function start() {
    reload();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      clearTimeout(timer);
      if (!alive || document.visibilityState === "hidden") {
        abort?.abort();
        ++sequence;
        return;
      }
      void refresh()
        .catch(() => {})
        .finally(() => {
          if (alive) timer = setTimeout(poll, AVAILABILITY_MS);
        });
    };
    timer = setTimeout(poll, AVAILABILITY_MS);
    // A page restored from the back-forward cache asks for its scope again.
    const pageshow = (event: PageTransitionEvent) => {
      if (event.persisted) reload();
    };
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("pageshow", pageshow);
    return () => {
      alive = false;
      clearTimeout(timer);
      abort?.abort();
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("pageshow", pageshow);
    };
  }
  return { ...store, refresh, reload, start };
}
