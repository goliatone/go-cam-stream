import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { DeviceRecording, ManagementErrorCode } from "../services/contracts";
import { archiveDay, DeviceRecordingsClient } from "../services/device-recordings-api";
import { managementCode, type ManagementClient } from "../services/management-api";

type Window = { from: string; to: string };

function localInput(time: number) {
  const offset = new Date(time).getTimezoneOffset() * 60000;
  return new Date(time - offset).toISOString().slice(0, 16);
}

function initialWindow() {
  const end = (Math.floor(Date.now() / 60000) + 1) * 60000;
  const start = end - archiveDay;
  return {
    inputs: { from: localInput(start), to: localInput(end) },
    window: { from: new Date(start).toISOString(), to: new Date(end).toISOString() },
  };
}

function listMessage(code: ManagementErrorCode) {
  switch (code) {
    case "storage_unavailable": return "The camera’s recording storage is unavailable.";
    case "not_found":
    case "access_denied": return "You no longer have access to this camera’s recordings.";
    case "capacity_exceeded": return "The camera archive is busy or the time range has too many recordings. Try a shorter range.";
    case "camera_busy": return "The camera is busy. Try again in a moment.";
    default: return "Couldn’t load recordings from the camera. Try again.";
  }
}

const timestamp = (recording: DeviceRecording) => new Date(recording.started_at)
  .toLocaleString([], { dateStyle: "medium", timeStyle: "medium" });

export default function DeviceRecordings({ camera, transport }: { camera: string; transport: ManagementClient }) {
  const client = useMemo(() => new DeviceRecordingsClient(transport), [transport]);
  const [initial] = useState(initialWindow);
  const [inputs, setInputs] = useState(initial.inputs);
  const [applied, setApplied] = useState(initial.window);
  const [items, setItems] = useState<DeviceRecording[]>();
  const [next, setNext] = useState<number>();
  const [busy, setBusy] = useState(true);
  const [filterError, setFilterError] = useState("");
  const [listError, setListError] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [playing, setPlaying] = useState<{ item: DeviceRecording; run: number }>();
  const playRun = useRef(0);
  const request = useRef<AbortController | undefined>(undefined);

  async function load(window: Window, offset = 0) {
    request.current?.abort();
    const abort = new AbortController();
    request.current = abort;
    setBusy(true);
    setListError("");
    if (!offset) {
      setApplied(window);
      setItems(undefined);
      setNext(undefined);
      setPlaying(undefined);
      setPreparing(false);
      setMediaError("");
    }
    try {
      const result = await client.list(camera, window, offset, abort.signal);
      if (abort.signal.aborted) return;
      setItems(previous => offset ? [...(previous ?? []), ...result.recordings] : [...result.recordings]);
      setNext(result.next_offset);
    } catch (error) {
      if (abort.signal.aborted) return;
      const code = managementCode(error);
      if (code === "access_denied" || code === "not_found" || code === "storage_unavailable") {
        setItems(undefined);
        setNext(undefined);
        setPlaying(undefined);
        setPreparing(false);
      }
      setListError(listMessage(code));
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    void load(initial.window);
    return () => request.current?.abort();
  }, [camera, client]);

  function applyFilter(event: SubmitEvent) {
    event.preventDefault();
    const from = new Date(inputs.from), to = new Date(inputs.to);
    const span = to.getTime() - from.getTime();
    if (!inputs.from || !inputs.to || !Number.isFinite(span) || span <= 0 || span > archiveDay) {
      setFilterError("Choose an end time after the start, up to 24 hours apart.");
      return;
    }
    setFilterError("");
    void load({ from: from.toISOString(), to: to.toISOString() });
  }

  return <section class="drawer-section" aria-labelledby="device-recordings-title">
    <h3 id="device-recordings-title">On camera</h3>
    <form class="drawer-row archive-filter" onSubmit={applyFilter}>
      <label>From<input type="datetime-local" required value={inputs.from}
        onInput={event => setInputs({ ...inputs, from: event.currentTarget.value })} /></label>
      <label>To<input type="datetime-local" required value={inputs.to}
        onInput={event => setInputs({ ...inputs, to: event.currentTarget.value })} /></label>
      <button type="submit" class="secondary-button">Apply time range</button>
    </form>
    <p class="small">Times use your local time zone.</p>
    {filterError && <p role="alert" class="management-error">{filterError}</p>}
    {busy && <p role="status">Loading camera recordings…</p>}
    {listError && <p role="alert" class="management-error">{listError}</p>}
    {items?.length === 0 && <p>No recordings on the camera for this time range.</p>}
    {preparing && <p role="status">Preparing camera playback…</p>}
    {playing && <video key={playing.run} src={client.media(playing.item)} controls autoPlay muted playsInline
      aria-label={`Camera recording from ${timestamp(playing.item)}`} style={{ width: "100%", background: "var(--stage)" }}
      onLoadedMetadata={() => setPreparing(false)}
      onError={() => {
        setPlaying(undefined);
        setPreparing(false);
        setMediaError("This recording couldn’t play. Refresh the list if it expired or your access changed.");
      }} />}
    {mediaError && <p role="alert" class="management-error">{mediaError}</p>}
    {!!items?.length && <ul class="viewpoint-list">
      {items.map(item => <li key={item.id}>
        <span><time dateTime={item.started_at}>{timestamp(item)}</time><br /><span class="small">{Math.ceil((Date.parse(item.ended_at) - Date.parse(item.started_at)) / 1000)} sec</span></span>
        <button type="button" class="secondary-button" disabled={busy} aria-label={`Play camera recording from ${timestamp(item)}`}
          aria-current={playing?.item.id === item.id ? "true" : undefined} onClick={() => {
            setMediaError("");
            setPreparing(true);
            setPlaying({ item, run: ++playRun.current });
          }}>{playing?.item.id === item.id ? "Replay" : "Play"}</button>
      </li>)}
    </ul>}
    <div class="drawer-row">
      <button type="button" class="secondary-button" disabled={busy} onClick={() => void load(applied)}>Refresh recordings</button>
      {next !== undefined && <button type="button" class="secondary-button" disabled={busy || preparing}
        onClick={() => void load(applied, next)}>Load more recordings</button>}
    </div>
  </section>;
}
