import { useEffect, useMemo, useState } from "preact/hooks";
import type { CameraSummary, StreamSummary } from "../services/contracts";
import { ClipClient } from "../services/clip-api";
import { useClipCapture } from "../hooks/use-clip-capture";
import { lazyDialog } from "./lazy-management";

interface Props {
  camera: CameraSummary;
  stream: StreamSummary;
  epoch: string | undefined;
  live: boolean;
}

export interface RecordingsProps {
  camera: CameraSummary;
  client: ClipClient;
  saved: string | undefined;
  close(): void;
}

const Recordings = lazyDialog<RecordingsProps>(() => import("./recordings"), props => props.close());

export default function ClipTools({ camera, stream, epoch, live }: Props) {
  const client = useMemo(() => new ClipClient(), []);
  const [open, setOpen] = useState(false);
  const view = useClipCapture(client, { camera_id: camera.id, stream_id: stream.id }, epoch, !!stream.can_capture_clips, live);
  const canReplay = camera.can_replay_device_recordings || camera.streams.some(profile => profile.can_replay_clips);
  useEffect(() => { if (!canReplay) setOpen(false); }, [canReplay]);
  const active = view.current?.state === "recording";
  const settling = !!view.intent?.id && !active;
  const canStart = !!epoch && live && !view.busy && !settling;
  const check = view.intent && !view.intent.id && !view.busy;
  const text = view.busy === "start" ? "Starting recording…" : view.busy === "stop" ? "Stopping recording…" :
    active ? "Recording · 60-second limit" : view.current?.state === "stopping" ? "Finishing clip…" :
    settling ? "Checking recording…" : view.notice;

  if (!stream.can_capture_clips && !canReplay) return null;

  return <>
    <div class="drawer-row" style={{ marginTop: 8, alignItems: "center" }}>
      {stream.can_capture_clips && <>
        <button type="button" class={active ? "danger-button" : "secondary-button"}
          disabled={active ? !!view.busy : !canStart}
          title={!active && !live ? "Wait for live video before starting a clip" : undefined}
          onClick={() => void view.act(active ? "stop" : "start")}>
          {active ? "Stop recording" : check ? "Retry recording request" : "Record clip"}
        </button>
        {text && <span class="small" role="status">{text}</span>}
      </>}
      {canReplay && <button type="button" class="secondary-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>Recordings</button>}
    </div>
    {stream.can_capture_clips && view.error && <p class="management-error" role="alert">{view.error}</p>}
    {canReplay && open && <Recordings camera={camera} client={client} saved={view.current?.clip_id} close={() => setOpen(false)} />}
  </>;
}
