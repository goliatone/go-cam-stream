import type { SpeakerDraft, SpeakerSettings, StartTalkRequest, TalkLease, TalkSession } from "./contracts";
import { ManagementClient, ManagementFailure } from "./management-api";

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const revision = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
const id = (value: unknown) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

function settings(value: unknown): SpeakerSettings {
  if (!object(value) || !revision(value.revision) || typeof value.enabled !== "boolean" ||
      !["unconfigured", "needs_check", "verified", "unsupported", "temporarily_unavailable"].includes(String(value.state)) ||
      !object(value.catalog_revision) || typeof value.catalog_revision.runtime_epoch !== "string" ||
      !revision(value.catalog_revision.generation)) throw new ManagementFailure();
  return value as unknown as SpeakerSettings;
}

function draft(value: unknown): SpeakerDraft {
  if (!object(value) || !id(value.id) || !revision(value.revision) || !date(value.expires_at) ||
      typeof value.checked !== "boolean" || typeof value.tested !== "boolean") throw new ManagementFailure();
  return value as unknown as SpeakerDraft;
}

export class SpeakerClient {
  constructor(readonly camera: string, readonly client: ManagementClient) {}

  async settings(signal?: AbortSignal) {
    return settings(await this.client.requestControl(this.camera, "/settings/speaker", "GET", undefined, signal));
  }

  async create(current: SpeakerSettings) {
    return draft(await this.client.requestControl(this.camera, "/settings/speaker/drafts", "POST", {
      catalog_revision: current.catalog_revision,
    }));
  }

  async check(current: SpeakerDraft, action: "check" | "verify") {
    return draft(await this.client.requestControl(this.camera, `/settings/speaker/drafts/${encodeURIComponent(current.id)}/${action}`,
      "POST", { expected_revision: current.revision, ...(action === "verify" ? { confirmed: true } : {}) }));
  }

  async save(current: SpeakerDraft) {
    return settings(await this.client.requestControl(this.camera, `/settings/speaker/drafts/${encodeURIComponent(current.id)}/save`,
      "POST", { expected_revision: current.revision, confirmed: true }));
  }

  async disable(current: SpeakerSettings) {
    return settings(await this.client.requestControl(this.camera, "/settings/speaker/disable", "POST", {
      catalog_revision: current.catalog_revision, expected_revision: current.revision,
    }));
  }

  async cancel(current: SpeakerDraft) {
    await this.client.requestControl(this.camera, `/settings/speaker/drafts/${encodeURIComponent(current.id)}`,
      "DELETE", { expected_revision: current.revision }, undefined, true);
  }

  async start(request: StartTalkRequest): Promise<TalkSession> {
    const value = await this.client.requestControl(this.camera, "/talk-sessions", "POST", request);
    if (!object(value) || !id(value.session_id)) throw new ManagementFailure();
    if (!object(value.answer) || value.answer.type !== "answer" || typeof value.answer.sdp !== "string" ||
        !date(value.expires_at) || !date(value.hard_expires_at)) {
      void this.stop(value.session_id as string).catch(() => {});
      throw new ManagementFailure();
    }
    return value as unknown as TalkSession;
  }

  async renew(session: string, signal: AbortSignal): Promise<TalkLease> {
    const value = await this.client.requestControl(this.camera, `/talk-sessions/${encodeURIComponent(session)}/keepalive`, "POST", undefined, signal);
    if (!object(value) || !date(value.expires_at)) throw new ManagementFailure();
    return value as unknown as TalkLease;
  }

  async stop(session: string) {
    await this.client.requestControl(this.camera, `/talk-sessions/${encodeURIComponent(session)}`, "DELETE", undefined, undefined, true);
  }
}
