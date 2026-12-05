import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { CatalogRevision, ManagementErrorCode, ViewpointList } from "../services/contracts";
import { managementCode } from "../services/management-api";
import type { ViewpointClient } from "../services/viewpoint-api";

interface Inventory {
  list?: ViewpointList;
  error?: ManagementErrorCode;
  loading: boolean;
}

export function useViewpoints(client: ViewpointClient, camera: string, revision?: CatalogRevision) {
  const [inventory, setInventory] = useState<Inventory>({ loading: true });
  const generation = useRef(0);
  const refresh = useCallback(async (fresh = false) => {
    const turn = ++generation.current;
    setInventory(current => ({ ...(current.list ? { list: current.list } : {}), loading: true }));
    for (let attempt = 0; turn === generation.current; attempt++) {
      try {
        const list = await client.viewpoints(camera, fresh && attempt === 0);
        if (turn === generation.current) setInventory({ list, loading: false });
        return;
      } catch (reason) {
        if (turn !== generation.current) return;
        const code = managementCode(reason);
        // A camera can still be finishing a move when its next tab reads the
        // available positions. Give that short operation time to settle.
        if (attempt < 2 && (code === "conflict" || code === "camera_busy")) {
          await new Promise(resolve => setTimeout(resolve, 500));
          continue;
        }
        setInventory({ error: code, loading: false });
        return;
      }
    }
  }, [client, camera]);

  useEffect(() => {
    void refresh();
    return () => { generation.current++; };
  }, [refresh, revision?.runtime_epoch, revision?.generation]);

  return { ...inventory, refresh };
}

export function unavailableViewpoints(error: ManagementErrorCode | undefined) {
  return error === "unsupported_capability" || error === "access_denied" || error === "not_found";
}
