import { useEffect, useState } from "preact/hooks";
import type { CameraSummaryList, CatalogRevision } from "../services/contracts";
import { AVAILABILITY_MS } from "./catalog";
import { stores, useStore } from "./store";

export function useSummaries(revision?: CatalogRevision) {
  const { canAdd, readSummaries, cameraSummaries } = useStore(stores.management);
  const [list, setList] = useState<CameraSummaryList>();
  useEffect(() => {
    if (!canAdd || !readSummaries) return;
    let active = true;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      clearTimeout(timer);
      request?.abort();
      if (document.visibilityState === "hidden") return;
      const current = new AbortController();
      request = current;
      try {
        const result = await readSummaries(current.signal);
        if (active && !current.signal.aborted) setList(result);
      } catch {
        if (active && !current.signal.aborted) setList(undefined);
      } finally {
        if (active && !current.signal.aborted) timer = setTimeout(load, AVAILABILITY_MS);
      }
    };
    void load();
    document.addEventListener("visibilitychange", load);
    return () => {
      active = false;
      request?.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [canAdd, readSummaries, revision?.runtime_epoch, revision?.generation]);
  if (!canAdd) return undefined;
  const actual = cameraSummaries ?? list;
  if (revision && (actual?.catalog_revision.runtime_epoch !== revision.runtime_epoch ||
    actual.catalog_revision.generation !== revision.generation)) return undefined;

  return actual;
}
