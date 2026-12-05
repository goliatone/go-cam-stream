import { useState } from "preact/hooks";
import type { CatalogRevision, Mutation, Viewpoint } from "../services/contracts";
import { useViewpoints, unavailableViewpoints } from "../hooks/use-viewpoints";
import { ManagementFailure, managementCode, type ManagementClient } from "../services/management-api";
import { managementMessage } from "../services/management-copy";
import { cameraMutation, runOperation, unknownOperation, useOperation } from "../services/operations";
import { viewpointsFor } from "../services/viewpoint-api";
import { Button } from "../ui/button";
import { ViewpointChips } from "../ui/viewpoint-chips";

export interface ViewpointPickerProps {
  camera: string;
  client: ManagementClient;
  revision: CatalogRevision | undefined;
  busy: boolean;
  run(label: string, action: () => Promise<void>): Promise<void>;
  say(message: string): void;
}

interface Recall {
  current?: string;
  pending?: { item: Viewpoint; operation: Mutation };
}
const recalls = new WeakMap<ManagementClient, Map<string, Recall>>();

function recallState(client: ManagementClient, camera: string) {
  let cameras = recalls.get(client);
  if (!cameras) recalls.set(client, cameras = new Map());
  let state = cameras.get(camera);
  if (!state) cameras.set(camera, state = {});
  return state;
}

export default function ViewpointPicker({ camera, client: transport, revision, busy, run, say }: ViewpointPickerProps) {
  const client = viewpointsFor(transport);
  const { list, loading, error, refresh } = useViewpoints(client, camera, revision);
  const operation = useOperation(camera);
  const state = recallState(transport, camera);
  const [failure, setFailure] = useState("");
  const [, update] = useState(0);

  if (unavailableViewpoints(error) || !list && !error && !state.pending) return null;
  const recall = (item: Viewpoint, original?: Mutation) => {
    if (busy || !original && (!list || loading || operation !== "idle")) return;
    const token = original ?? cameraMutation(list!.catalog_revision.runtime_epoch);
    state.pending = { item, operation: token };
    setFailure("");
    void run(original ? "Checking your last change…" : "Viewpoint recall", async () => {
      let unresolved = false;
      let refused = false;
      try {
        const reached = await runOperation(camera, token, async () => {
          if (!original && list) return client.recallViewpoint(camera, item.id, { ...token, catalog_revision: list.catalog_revision });
          const receipt = await transport.operation(token.operation_key, token.runtime_epoch, camera, "viewpoint_recall");
          if (receipt.state === "succeeded") return item;
          if (receipt.state === "not_committed") {
            refused = true;
            throw new ManagementFailure(receipt.error?.code ?? "conflict");
          }
          if (receipt.state === "expired" || receipt.state === "not_found" || receipt.runtime_epoch !== token.runtime_epoch)
            throw new ManagementFailure("receipt_expired");
          throw new ManagementFailure("save_outcome_unknown");
        }, reason => unresolved = !refused && unknownOperation(reason));
        state.current = reached.id;
        say(`Recalled ${reached.name}.`);
      } catch (reason) {
        const code = managementCode(reason);
        setFailure(unresolved ? "Checking your last change…" : code === "cleanup_incomplete"
          ? "Camstream couldn’t confirm that the camera stopped. Check pan and tilt before trying again."
          : managementMessage(code));
        if (!unresolved) void refresh(true);
      } finally {
        if (!unresolved) delete state.pending;
        update(value => value + 1);
      }
    });
  };

  return <div class="viewpoint-controls">
    {!!list?.viewpoints.length && <ViewpointChips items={list.viewpoints} selected={state.current}
      disabled={busy || loading || operation !== "idle"} recall={recall} />}
    {failure || error ? <p role="alert">{failure || managementMessage(error!)}</p> : null}
    {state.pending && operation === "unknown" && <Button disabled={busy} onClick={() => {
      const pending = state.pending;
      if (pending) recall(pending.item, pending.operation);
    }}>Check again</Button>}
    {error && !state.pending && <Button disabled={loading} onClick={() => void refresh(true)}>Check viewpoints</Button>}
  </div>;
}
