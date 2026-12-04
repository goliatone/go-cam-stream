import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { DeviceRecording, ManagementErrorCode } from "../services/contracts";
import { archiveDay, localInput, utcOffset, wallClockInstants } from "../services/archive-time";
import { DeviceRecordingsClient } from "../services/device-recordings-api";
import { managementCode, type ManagementClient } from "../services/management-api";

type Window = { from: string; to: string };
const fields = ["from", "to"] as const;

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

function timestamp(recording: DeviceRecording) {
  const date = new Date(recording.started_at);
  const local = date.toLocaleString([], { dateStyle: "medium", timeStyle: "medium" });
  return `${local} (${utcOffset(date.getTime())})`;
}

export default function DeviceRecordings({ camera, transport }: { camera: string; transport: ManagementClient }) {
  const client = useMemo(() => new DeviceRecordingsClient(transport), [transport]);
  const [initial] = useState(initialWindow);
  const [inputs, setInputs] = useState(initial.inputs);
  const [applied, setApplied] = useState(initial.window);
  const [occurrence, setOccurrence] = useState<Partial<Record<keyof Window, number>>>({});
  const [items, setItems] = useState<DeviceRecording[]>();
  const [next, setNext] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [filterError, setFilterError] = useState("");
  const [listError, setListError] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [playing, setPlaying] = useState<{ item: DeviceRecording; run: number }>();
  const playRun = useRef(0);
  const request = useRef<AbortController | undefined>(undefined);
  const options = { from: wallClockInstants(inputs.from), to: wallClockInstants(inputs.to) };

  function selectedInstant(field: keyof Window) {
    if (options[field].length === 1) return options[field][0];
    const preferred = occurrence[field] ?? Date.parse(applied[field]);
    return options[field].includes(preferred) ? preferred : undefined;
  }

  async function load(window: Window, cursor?: string) {
    request.current?.abort();
    const abort = new AbortController();
    request.current = abort;
    setBusy(true);
    setListError("");
    if (!cursor) {
      setApplied(window);
      setItems(undefined);
      setNext(undefined);
      setPlaying(undefined);
      setPreparing(false);
      setMediaError("");
    }
    try {
      const result = await client.list(camera, window, cursor, abort.signal);
      if (abort.signal.aborted) return;
      setItems(previous => cursor ? [...(previous ?? []), ...result.recordings] : [...result.recordings]);
      setNext(result.next_cursor);
    } catch (error) {
      if (abort.signal.aborted) return;
      const code = managementCode(error);
      if (code === "access_denied" || code === "not_found" || code === "storage_unavailable") {
        setItems(undefined);
        setNext(undefined);
        setPlaying(undefined);
        setPreparing(false);
      }
      if (cursor && code === "invalid_argument") {
        setNext(undefined);
        setListError("This recording list expired. Refresh recordings to continue.");
      } else {
        setListError(listMessage(code));
      }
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
    if (fields.some(field => !options[field].length)) {
      setFilterError("Enter times that exist in your local time zone.");
      return;
    }
    const from = selectedInstant("from"), to = selectedInstant("to");
    if (from === undefined || to === undefined) {
      setFilterError("Choose which occurrence to use for each repeated time.");
      return;
    }
    if (to <= from || to - from > archiveDay) {
      setFilterError("Choose an end time after the start, up to 24 hours apart.");
      return;
    }
    setFilterError("");
    void load({ from: new Date(from).toISOString(), to: new Date(to).toISOString() });
  }

  return <section class="drawer-section" aria-labelledby="device-recordings-title">
    <h3 id="device-recordings-title">On camera</h3>
    <form class="drawer-row archive-filter" onSubmit={applyFilter}>
      {fields.map(field => {
        const label = field === "from" ? "From" : "To";
        return <div key={field}>
          <label>{label}<input type="datetime-local" required value={inputs[field]} onInput={event => {
            const value = event.currentTarget.value;
            setInputs(current => ({ ...current, [field]: value }));
            setOccurrence(current => ({ ...current, [field]: undefined }));
          }} /></label>
          {options[field].length > 1 && <label>{label} occurrence
            <select value={selectedInstant(field)?.toString() ?? ""} onChange={event => {
              const value = event.currentTarget.value;
              setOccurrence(current => ({ ...current, [field]: value ? Number(value) : undefined }));
            }}>
              <option value="" disabled>Choose an occurrence</option>
              {options[field].map((instant, index) => <option key={instant} value={instant}>
                {index === 0 ? "Earlier" : "Later"} ({utcOffset(instant)})
              </option>)}
            </select>
          </label>}
        </div>;
      })}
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
