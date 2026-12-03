import type { Clip, ClipCapture, StartClipRequest, StreamRef } from "./contracts";
import { errorCopy } from "./copy";
import { ManagementClient, ManagementFailure } from "./management-api";
import { managementCopy } from "./management-copy";

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
export const clipID = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
const streamID = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value);
const owns = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);
function invalid(): never { throw new ManagementFailure(); }

function capture(value: unknown, ref: StreamRef, id?: string): ClipCapture {
  if (!record(value) || !clipID(value.id) || (id !== undefined && value.id !== id) ||
      value.camera_id !== ref.camera_id || value.stream_id !== ref.stream_id ||
      (value.state !== "recording" && value.state !== "stopping" && value.state !== "saved" && value.state !== "failed") ||
      !date(value.started_at) || !date(value.deadline) || Date.parse(value.deadline) <= Date.parse(value.started_at)) return invalid();
  const code = value.error_code;
  if (value.state === "saved" ? !clipID(value.clip_id) : value.clip_id !== undefined) return invalid();
  if (value.state === "failed"
    ? typeof code !== "string" || !(owns(errorCopy, code) || owns(managementCopy, code) || code === "operation_conflict")
    : code !== undefined) return invalid();
  return value as unknown as ClipCapture;
}

function clip(value: unknown, camera: string): Clip {
  if (!record(value) || value.origin !== "camstream" || value.camera_id !== camera ||
      !clipID(value.id) || !streamID(value.stream_id) || !date(value.started_at) || !date(value.expires_at) ||
      Date.parse(value.expires_at) <= Date.parse(value.started_at) ||
      typeof value.bytes !== "number" || !Number.isSafeInteger(value.bytes) ||
      value.bytes <= 0 || value.bytes > 64 * 1024 * 1024) return invalid();
  return value as unknown as Clip;
}

export class ClipClient {
  constructor(readonly transport = new ManagementClient()) {}

  async start(ref: StreamRef, request: StartClipRequest) {
    return capture(await this.transport.requestControl(ref.camera_id,
      `/streams/${encodeURIComponent(ref.stream_id)}/clip-captures`, "POST", request), ref);
  }

  async status(ref: StreamRef, id: string) {
    return capture(await this.transport.requestControl(ref.camera_id, `/clip-captures/${encodeURIComponent(id)}`), ref, id);
  }

  async stop(ref: StreamRef, id: string) {
    return capture(await this.transport.requestControl(ref.camera_id, `/clip-captures/${encodeURIComponent(id)}/stop`, "POST"), ref, id);
  }

  async list(camera: string) {
    const value = await this.transport.requestControl(camera, "/clips");
    if (!record(value) || !Array.isArray(value.clips) || value.clips.length > 256) return invalid();
    const clips = value.clips.map(item => clip(item, camera));
    if (new Set(clips.map(item => item.id)).size !== clips.length) return invalid();
    return clips.sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  }

  async media(item: Clip, signal: AbortSignal) {
    const path = `/api/cameras/${encodeURIComponent(item.camera_id)}/clips/${encodeURIComponent(item.id)}/media`;
    const timeout = new AbortController();
    const cancel = () => timeout.abort();
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 10000);
    try {
      const result = await this.transport.fetcher(path, {
        method: "HEAD", cache: "no-store", credentials: "same-origin", redirect: "error", signal: timeout.signal,
      });
      if (result.status === 403 || result.status === 404) throw new ManagementFailure("access_denied");
      if (!result.ok || result.headers.get("Content-Type") !== "video/mp4") return invalid();
      return path;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }
}
