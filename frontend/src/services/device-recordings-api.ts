import type { DeviceRecording, DeviceRecordingList } from "./contracts";
import { ManagementClient, ManagementFailure } from "./management-api";
import { clipID } from "./clip-api";

type TimeWindow = { from: string; to: string };
export const archiveDay = 24 * 60 * 60 * 1000;

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const instant = (value: unknown) => typeof value === "string" ? Date.parse(value) : NaN;

export class DeviceRecordingsClient {
  constructor(readonly transport: ManagementClient) {}

  async list(camera: string, window: TimeWindow, offset: number, signal: AbortSignal): Promise<DeviceRecordingList> {
    const from = instant(window.from), to = instant(window.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > archiveDay ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > 5000) throw new ManagementFailure("invalid_argument");
    const query = new URLSearchParams(window);
    if (offset > 0) query.set("offset", String(offset));
    const value = await this.transport.deviceRecordings(camera, query, signal);
    if (!record(value) || !Array.isArray(value.recordings) || value.recordings.length > 50) throw new ManagementFailure();
    const next = value.next_offset;
    if (next !== undefined && (next !== offset + 50 || next > 5000 || value.recordings.length !== 50)) throw new ManagementFailure();
    const seen = new Set<string>();
    let previous = to;
    const items: DeviceRecording[] = value.recordings.map(item => {
      if (!record(item) || item.camera_id !== camera || item.origin !== "camera" || !clipID(item.id) || seen.has(item.id)) {
        throw new ManagementFailure();
      }
      const start = instant(item.started_at), end = instant(item.ended_at);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < from || start >= to || start > previous || end <= start) {
        throw new ManagementFailure();
      }
      previous = start;
      seen.add(item.id);
      return item as unknown as DeviceRecording;
    });
    return next === undefined ? { recordings: items } : { recordings: items, next_offset: next };
  }

  media(recording: DeviceRecording): string {
    return `/api/cameras/${encodeURIComponent(recording.camera_id)}/device-recordings/${encodeURIComponent(recording.id)}/media`;
  }
}
