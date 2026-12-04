import { useEffect, useRef, useState } from "preact/hooks";
import type { RecordingsProps } from "./clip-tools";
import type { Clip } from "../services/contracts";
import { managementCode } from "../services/management-api";
import { captureMessage } from "../hooks/use-clip-capture";
import { closeDialog, openDialog } from "../services/shortcuts";
import { CloseIcon } from "./icon";
import { useOptional } from "./lazy-management";

const loadArchive = () => import("./device-recordings");

export default function Recordings({ camera, client, saved, close }: RecordingsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canClip = camera.streams.some(item => item.can_replay_clips);
  const canArchive = !!camera.can_replay_device_recordings;
  const [source, setSource] = useState<"clips" | "archive">("clips");
  const archive = canArchive && (!canClip || source === "archive");
  const { Content, failed } = useOptional(loadArchive, archive);
  useEffect(() => {
    const node = dialog.current;
    const focus = document.activeElement;
    openDialog(node);
    return () => {
      closeDialog(node);
      if (focus?.isConnected && "focus" in focus) (focus as HTMLElement).focus();
    };
  }, []);
  useEffect(() => { if (!canArchive) setSource("clips"); }, [canArchive]);

  return <dialog ref={dialog} class="dialog management-dialog drawer" aria-labelledby="recordings-title"
    onCancel={event => { event.preventDefault(); close(); }} onDblClick={event => event.stopPropagation()}>
    <div class="dialog-inner">
      <div class="dialog-head">
        <h2 id="recordings-title">Recordings</h2>
        <button type="button" class="icon-button" aria-label="Close recordings" onClick={close}><CloseIcon /></button>
      </div>
      <p class="small">{camera.name}</p>
      {canClip && canArchive && <div class="drawer-row recording-sources" role="group" aria-label="Recording source">
        <button type="button" class="secondary-button" aria-pressed={!archive} onClick={() => setSource("clips")}>Camstream clips</button>
        <button type="button" class="secondary-button" aria-pressed={archive} onClick={() => setSource("archive")}>On camera</button>
      </div>}
      {archive ? Content ? <Content key={camera.id} camera={camera.id} transport={client.transport} /> :
        <p role="status">{failed ? "On-camera recordings couldn’t load. Close Recordings and try again." : "Loading the camera archive…"}</p> :
        canClip && <CamstreamClips key={camera.id} camera={camera} client={client} saved={saved} />}
    </div>
  </dialog>;
}

function CamstreamClips({ camera, client, saved }: Omit<RecordingsProps, "close">) {
  const request = useRef<AbortController | undefined>(undefined);
  const [clips, setClips] = useState<Clip[]>();
  const [error, setError] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [selected, setSelected] = useState<{ clip: Clip; url: string }>();
  const [busy, setBusy] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [listing, setListing] = useState(true);
  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function list() {
      try {
        const items = await client.list(camera.id);
        if (!active) return;
        setClips(items);
        setError("");
        setSelected(current => current && items.some(item => item.id === current.clip.id) ? current : undefined);
      } catch (reason) {
        if (!active) return;
        request.current?.abort();
        setBusy("");
        setClips(undefined);
        setSelected(undefined);
        setError(captureMessage(managementCode(reason), "replay"));
      } finally {
        if (active) {
          setListing(false);
          timer = setTimeout(list, 15000);
        }
      }
    }
    setListing(true);
    void list();
    return () => { active = false; clearTimeout(timer); };
  }, [camera.id, client, saved, refresh]);

  async function play(clip: Clip) {
    request.current?.abort();
    const abort = new AbortController();
    request.current = abort;
    setMediaError("");
    setSelected(undefined);
    setBusy(clip.id);
    try {
      const url = await client.media(clip, abort.signal);
      if (!abort.signal.aborted) setSelected({ clip, url });
    } catch (reason) {
      if (!abort.signal.aborted) setMediaError(captureMessage(managementCode(reason), "replay"));
    } finally { if (!abort.signal.aborted) setBusy(""); }
  }

  const allowed = (clip: Clip) => camera.streams.some(item => item.id === clip.stream_id && item.can_replay_clips);
  const visible = clips?.filter(allowed);
  const playing = selected && allowed(selected.clip) ? selected : undefined;
  const stream = (clip: Clip) => camera.streams.find(item => item.id === clip.stream_id)?.name ?? "Camera stream";
  const timestamp = (clip: Clip) => new Date(clip.started_at).toLocaleString([], { dateStyle: "medium", timeStyle: "medium" });

  return <section class="drawer-section" aria-labelledby="camstream-clips-title">
        <h3 id="camstream-clips-title">Camstream clips</h3>
        {listing && <p role="status">Loading clips…</p>}
        {error && <p class="management-error" role="alert">{error}</p>}
        {visible?.length === 0 && <p>No Camstream clips for this camera.</p>}
        {playing && <video key={playing.clip.id} src={playing.url} controls autoPlay muted playsInline
          aria-label={`Saved clip from ${timestamp(playing.clip)}`} style={{ width: "100%", background: "var(--stage)" }}
          onError={() => { setSelected(undefined); setMediaError("Playback stopped. The clip may have expired or your access may have changed."); }} />}
        {mediaError && <p class="management-error" role="alert">{mediaError}</p>}
        {!!visible?.length && <ul class="viewpoint-list">
          {visible.map(clip => <li key={clip.id}>
            <span><time dateTime={clip.started_at}>{timestamp(clip)}</time><br /><span class="small">{stream(clip)}</span></span>
            <button type="button" class="secondary-button" aria-label={`Play clip from ${timestamp(clip)}, ${stream(clip)}`}
              aria-current={playing?.clip.id === clip.id ? "true" : undefined} disabled={busy === clip.id} onClick={() => void play(clip)}>
              {busy === clip.id ? "Loading…" : playing?.clip.id === clip.id ? "Replay" : "Play"}
            </button>
          </li>)}
        </ul>}
        <div class="drawer-row"><button type="button" class="secondary-button" disabled={listing}
          onClick={() => setRefresh(count => count + 1)}>Refresh clips</button></div>
  </section>;
}
