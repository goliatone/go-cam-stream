import { useEffect, useRef, useState } from "preact/hooks";
import type { ClipCapture, ManagementErrorCode, StartClipRequest, StreamRef } from "../services/contracts";
import { clipID, type ClipClient } from "../services/clip-api";
import { managementCode } from "../services/management-api";
import { operationKey } from "../services/management-storage";

const MAX_SECONDS = 60;
// Keep pending Starts within the server's one-hour operation receipt lifetime.
const RECOVERY_MS = 55 * 60 * 1000;
const ambiguous = new Set<ManagementErrorCode>(["server_unavailable", "internal", "deadline_exceeded", "operation_in_progress"]);
const lost = (code: ManagementErrorCode) => code === "access_denied" || code === "not_found" || code === "draft_lost";

interface Intent {
  request: StartClipRequest;
  at: number;
  id?: string;
}

function restore(key: string | undefined, epoch: string | undefined): Intent | undefined {
  if (!key) return;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw || raw.length > 512) return;
    const value = JSON.parse(raw) as Partial<Intent> | null;
    const age = Date.now() - (value?.at ?? 0);
    if (!value?.request || !clipID(value.request.operation_key) || value.request.runtime_epoch !== epoch ||
        value.request.seconds !== MAX_SECONDS || typeof value.at !== "number" || !Number.isFinite(age) || age < 0 || age >= RECOVERY_MS ||
        (value.id !== undefined && !clipID(value.id))) return;
    return value as Intent;
  } catch { return; }
}

function write(key: string | undefined, value: Intent | undefined) {
  if (!key) return;
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch { /* The mounted controls still track the server capture. */ }
}

export function captureMessage(code: ManagementErrorCode, action: "capture" | "replay") {
  switch (code) {
    case "access_denied":
    case "not_found": return action === "capture" ? "Clip capture is no longer available for this stream." : "This recording is unavailable or your access has changed.";
    case "stream_unavailable": return "The live source wasn’t available to finish the clip.";
    case "camera_busy":
    case "conflict": return "A clip or another camera operation is already in progress.";
    case "capacity_exceeded": return "Clip capacity is full. Wait for a capture to finish or for clips to expire.";
    case "storage_unavailable": return "Camstream clip storage is unavailable. Try again later.";
    case "unsupported_capability": return "This stream does not provide a supported format for clips.";
    case "draft_lost": return "Camstream restarted. Start a new recording when live video is ready.";
    case "canceled": return "The recording was interrupted.";
    case "cleanup_incomplete": return "Camstream could not confirm recording cleanup. Check the stream before recording again.";
    default: return action === "capture" ? "Couldn’t update the recording. Try again." : "Couldn’t load the recording. Try again.";
  }
}

export function useClipCapture(client: ClipClient, ref: StreamRef, epoch: string | undefined, permitted: boolean, live: boolean) {
  const key = epoch ? `camstream.clip.v1.${epoch}.${ref.camera_id}.${ref.stream_id}` : undefined;
  const [intent, setIntent] = useState(() => restore(key, epoch));
  const [current, setCurrent] = useState<ClipCapture>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"start" | "stop">();
  const running = useRef(false);
  const available = useRef(permitted);
  available.current = permitted;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const remember = (value: Intent | undefined) => { write(key, value); setIntent(value); };
  const apply = (result: ClipCapture, original: Intent) => {
    if (result.state === "saved" || result.state === "failed") remember(undefined);
    else if (!original.id) remember({ ...original, id: result.id });
    setCurrent(result);
    setNotice(result.state === "saved" ? "Clip saved." : "");
    setError(result.state === "failed" ? captureMessage(result.error_code ?? "internal", "capture") : "");
  };

  useEffect(() => {
    if (!permitted) {
      setCurrent(undefined);
      setNotice("");
      setError("");
      return;
    }
    if (!intent?.id || busy) return;
    const id = intent.id, original = intent;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await client.status(ref, id);
        if (!active || running.current) return;
        apply(result, original);
        if (result.state === "saved" || result.state === "failed") return;
      } catch (reason) {
        if (!active || running.current) return;
        const code = managementCode(reason);
        if (lost(code)) {
          remember(undefined);
          setCurrent(undefined);
          setError(captureMessage(code, "capture"));
          return;
        }
        setError("Checking the recording. Camstream will try again.");
      }
      if (Date.now() - original.at >= RECOVERY_MS) {
        remember(undefined);
        setCurrent(undefined);
        setError("This capture status has expired. Check Recordings for the saved clip.");
        return;
      }
      timer = setTimeout(poll, 1000);
    }
    timer = setTimeout(poll, 1000);
    return () => { active = false; clearTimeout(timer); };
  }, [intent?.id, busy, permitted]);

  async function act(action: "start" | "stop") {
    if (!permitted || !epoch || running.current) return;
    if (action === "start" && (!live || intent?.id) || action === "stop" && !intent?.id) return;
    running.current = true;
    setBusy(action);
    setError("");
    setNotice("");
    let original = intent;
    try {
      if (original && Date.now() - original.at >= RECOVERY_MS) {
        remember(undefined);
        setCurrent(undefined);
        setError("This capture status has expired. Check Recordings before starting again.");
        return;
      }
      original ??= { at: Date.now(), request: { seconds: MAX_SECONDS, operation_key: operationKey(), runtime_epoch: epoch } };
      if (!intent) {
        remember(original);
        setCurrent(undefined);
      }
      const result = action === "start" ? await client.start(ref, original.request) : await client.stop(ref, original.id!);
      if (mounted.current && available.current) apply(result, original);
      else write(key, result.state === "recording" || result.state === "stopping" ? { ...original, id: result.id } : undefined);
    } catch (reason) {
      const code = managementCode(reason);
      const forget = action === "start" && !ambiguous.has(code) || lost(code);
      if (forget) write(key, undefined);
      if (!mounted.current || !available.current) return;
      if (forget) {
        setIntent(undefined);
        setCurrent(undefined);
      }
      setError(ambiguous.has(code) && original ? (action === "start"
        ? "Camstream couldn’t confirm the start. Check the same recording request."
        : "Camstream couldn’t confirm Stop. Checking the recording status.") : captureMessage(code, "capture"));
    } finally {
      running.current = false;
      if (mounted.current) setBusy(undefined);
    }
  }

  return { intent, current, busy, error, notice, act };
}
