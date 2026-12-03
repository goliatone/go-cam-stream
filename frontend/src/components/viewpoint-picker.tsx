import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CatalogRevision } from "../services/contracts";
import { useViewpoints, unavailableViewpoints } from "../hooks/use-viewpoints";
import { managementCode, type ManagementClient } from "../services/management-api";
import { managementMessage } from "../services/management-copy";
import { operationKey } from "../services/management-storage";
import { viewpointsFor } from "../services/viewpoint-api";

export interface ViewpointPickerProps {
  camera: string;
  client: ManagementClient;
  revision: CatalogRevision | undefined;
  busy: boolean;
  run(label: string, action: () => Promise<void>): Promise<void>;
  say(message: string): void;
  onOpen(open: boolean): void;
}

export default function ViewpointPicker({ camera, client: transport, revision, busy, run, say, onOpen }: ViewpointPickerProps) {
  const client = viewpointsFor(transport);
  const { list, loading, error, refresh } = useViewpoints(client, camera, revision);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [failure, setFailure] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const restoreFocus = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; onOpen(false); };
  }, [onOpen]);
  useLayoutEffect(() => {
    if (open && !loading && document.activeElement === trigger.current) select.current?.focus();
    if (!open && restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [open, loading]);
  const unavailable = unavailableViewpoints(error);
  useEffect(() => {
    if (unavailable && open) {
      setOpen(false);
      onOpen(false);
    }
  }, [unavailable, open, onOpen]);

  if (unavailable || !open && !list && !error) return null;
  const choice = list?.viewpoints.find(item => item.id === selected);
  const close = () => {
    restoreFocus.current = true;
    setOpen(false);
    onOpen(false);
  };
  const recall = () => {
    if (!list || !choice || busy || loading) return;
    setFailure("");
    void run("Viewpoint recall", async () => {
      try {
        const reached = await client.recallViewpoint(camera, choice.id, {
          operation_key: operationKey(),
          runtime_epoch: list.catalog_revision.runtime_epoch,
          catalog_revision: list.catalog_revision,
        });
        if (!active.current) return;
        say(`Recalled ${reached.name}.`);
        close();
      } catch (reason) {
        if (!active.current) return;
        const code = managementCode(reason);
        const message = code === "cleanup_incomplete"
          ? "Camstream couldn’t confirm that the camera stopped. Check pan and tilt in Settings."
          : code === "server_unavailable"
            ? "Camstream couldn’t confirm the recall. Check the live view before recalling again."
            : code === "conflict"
              ? "The camera is busy or needs a movement check. Check the live view before trying again."
              : code === "not_found" ? "This viewpoint is no longer available." : managementMessage(code);
        setFailure(message);
        if (code === "access_denied" || code === "unsupported_capability") {
          say(message);
          close();
        }
        void refresh();
      }
    });
  };

  return <div class="viewpoint-picker" onKeyDown={event => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    <button ref={trigger} class="control-button viewpoint-trigger" type="button" aria-expanded={open}
      aria-controls={open ? "player-viewpoints" : undefined} onClick={() => {
        if (open) return close();
        setOpen(true);
        onOpen(true);
        setFailure("");
        void refresh();
      }}>Viewpoints</button>
    {open && <div class="callout viewpoint-options" id="player-viewpoints">
      {loading && <p role="status">Loading viewpoints…</p>}
      {(failure || error) && <>
        <p role="alert">{failure || (error && managementMessage(error))}</p>
        <button type="button" class="secondary-button" disabled={loading}
          onClick={() => { setFailure(""); void refresh(); }}>Check viewpoints</button>
      </>}
      {!failure && list && (list.viewpoints.length ? <form onSubmit={event => { event.preventDefault(); recall(); }}>
        <label>Saved viewpoint
          <select ref={select} value={choice?.id ?? ""} onChange={event => setSelected(event.currentTarget.value)}>
            <option value="" disabled>Choose a viewpoint</option>
            {list.viewpoints.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <button type="submit" class="primary-button" disabled={!choice || busy || loading}>Recall viewpoint</button>
      </form> : !loading && <p>No saved viewpoints.</p>)}
    </div>}
  </div>;
}
