import { describe, expect, it } from "vitest";
import type { CameraSummary, State } from "../services/contracts";
import { stateLabels } from "../services/copy";
import type { ViewerInput } from "./playback";
import { sessionView, statusFor } from "./status";

const camera = (id: string, availability: CameraSummary["availability"]): CameraSummary => ({
  id,
  name: id,
  availability,
  streams: [{ id: "default", name: "Default", capabilities: { video: true, audio: false } }],
});
const session = (state: State, extra: Partial<ViewerInput["presentation"]> = {}): ViewerInput => ({
  selection: { camera_id: "porch", stream_id: "default" },
  presentation: { state, ...extra },
});

describe("statusFor", () => {
  it("shows this page's session for the camera it plays", () => {
    // The catalog still says idle; this page already plays it.
    const status = statusFor(camera("porch", "idle"), session("playing"));
    expect(status).toEqual({ badge: { label: stateLabels.playing, tone: "live" }, shown: true, dim: false });
  });

  it("shows the catalog's availability for every other camera", () => {
    const viewer = session("playing");
    expect(statusFor(camera("garage", "failed"), viewer)).toMatchObject({
      badge: { label: stateLabels.failed, tone: "danger" },
      shown: true,
      dim: true,
    });
    // An idle camera needs no pill.
    expect(statusFor(camera("garage", "idle"), viewer).shown).toBe(false);
    expect(statusFor(camera("garage", "playing"), undefined)).toMatchObject({
      badge: { label: stateLabels.playing },
      shown: true,
    });
  });

  it("hides the pill while this page's session has no state yet", () => {
    expect(statusFor(camera("porch", "failed"), session("unknown"))).toMatchObject({ shown: false, dim: false });
  });

  it("is the same on every screen that reads it", () => {
    const viewer = session("reconnecting");
    expect(statusFor(camera("porch", "playing"), viewer)).toEqual(statusFor(camera("porch", "idle"), viewer));
  });
});

describe("sessionView", () => {
  it("counts down to the next try only while a lost connection waits for it", () => {
    expect(sessionView({ state: "reconnecting", retryAt: 5000 }).retryAt).toBeUndefined();
    const failed = sessionView({
      state: "failed",
      error: { code: "media_connection_failed", message: "", retryable: true },
      retryAt: 5000,
    });
    expect(failed.retryAt).toBe(5000);
  });
});
