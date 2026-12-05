import { createElement } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { CameraSummary, CatalogRevision } from "../../services/contracts";
import type { ManagementClient } from "../../services/management-api";
import { useOperation } from "../../services/operations";
import { stores, useStore } from "../../stores/store";
import { Button } from "../../ui/button";
import { renderDirections } from "../../ui/ptz-pad";
import ViewpointPicker from "../../components/viewpoint-picker";

export default function MovementPreview({ camera, client, revision }: {
  camera: CameraSummary;
  client: ManagementClient;
  revision?: CatalogRevision | undefined;
}) {
  const stream = camera.streams.find(item => item.capabilities.video);
  const { playback } = stores;
  const { viewer } = useStore(playback);
  const presentation = viewer?.selection.camera_id === camera.id ? viewer.presentation : undefined;
  const operation = useOperation(camera.id);
  const [busy, setBusy] = useState(false);
  const [note, say] = useState("");
  useEffect(() => {
    if (!stream) return;
    playback.select({ camera_id: camera.id, stream_id: stream.id });
    return () => {
      if (playback.get().viewer?.selection.camera_id === camera.id) playback.select(undefined);
    };
  }, [camera.id, stream?.id]);

  if (!stream) return null;
  const move = camera.can_move && presentation?.actions?.onMove;
  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(true);
    say("");
    try { await work(); }
    catch { say(`${label} could not be completed.`); }
    finally { setBusy(false); }
  };
  return <section class="drawer-section">
    <h2>Live preview</h2>
    <div class="video-stage movement-stage">
      <video {...(presentation?.videoRef ? { ref: presentation.videoRef } : {})} aria-label={`${camera.name} movement preview`} muted playsInline />
      {move && renderDirections(createElement, busy || operation !== "idle", run, move)}
    </div>
    {!presentation?.error && presentation?.state !== "playing" && <p role="status">Connecting to the camera…</p>}
    {presentation?.error && <div class="drawer-row">
      <p role="alert">The live preview could not start.</p>
      {presentation.actions?.onRetry && <Button onClick={presentation.actions.onRetry}>Retry preview</Button>}
    </div>}
    {camera.can_move && <ViewpointPicker camera={camera.id} client={client} revision={revision} busy={busy} run={run} say={say} />}
    {note && <p role="status">{note}</p>}
  </section>;
}
