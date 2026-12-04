import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StartTalkRequest } from "./contracts";
import { ManagementFailure } from "./management-api";
import { TalkSessionController } from "./talk-session";

class Track extends EventTarget {
  readyState = "live";
  stop = vi.fn(() => { this.readyState = "ended"; });
}
class Peer extends EventTarget {
  static current: Peer;
  iceGatheringState = "complete";
  connectionState = "new";
  localDescription = { type: "offer", sdp: "offer" };
  addTransceiver = vi.fn(() => ({ setCodecPreferences: vi.fn() }));
  createOffer = vi.fn(async () => this.localDescription);
  setLocalDescription = vi.fn(async () => {});
  setRemoteDescription = vi.fn(async () => {
    this.connectionState = "connected";
    this.dispatchEvent(new Event("connectionstatechange"));
  });
  close = vi.fn(() => { this.connectionState = "closed"; });
  constructor() {
    super();
    Peer.current = this;
  }
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>(done => { resolve = done; }), resolve: (value: T) => resolve(value) };
}
function fixture() {
  const track = new Track();
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const mic = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: mic } });
  const session = {
    session_id: "session",
    answer: { type: "answer" as const, sdp: "answer" },
    expires_at: new Date(Date.now() + 5000).toISOString(),
    hard_expires_at: new Date(Date.now() + 30000).toISOString(),
  };
  const api = {
    start: vi.fn(async (_request: StartTalkRequest) => session),
    renew: vi.fn(async () => ({ expires_at: new Date(Date.now() + 5000).toISOString() })),
    stop: vi.fn(async () => {}),
  };
  const changed = vi.fn();
  return { controller: new TalkSessionController(api, "epoch", changed), mic, stream, track, session, api, changed };
}

describe("a bounded talk hold", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("RTCPeerConnection", Peer);
    vi.stubGlobal("RTCRtpSender", { getCapabilities: () => ({ codecs: [{ mimeType: "audio/PCMA", clockRate: 8000 }] }) });
    vi.stubGlobal("RTCRtpTransceiver", class { setCodecPreferences() {} });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("discards microphone permission that resolves after release before creating a peer", async () => {
    const { controller, api, mic, stream, track } = fixture();
    const permission = deferred<typeof stream>();
    mic.mockReturnValueOnce(permission.promise);
    expect(controller.begin()).toBe(true);
    expect(controller.begin()).toBe(false);
    controller.release();
    permission.resolve(stream);
    await vi.advanceTimersByTimeAsync(0);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(api.start).not.toHaveBeenCalled();
  });

  it("closes capture before cleaning up a late successful create", async () => {
    const { controller, api, session, track, changed } = fixture();
    const response = deferred<typeof session>();
    api.start.mockReturnValueOnce(response.promise);
    controller.begin();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.start).toHaveBeenCalledOnce();
    controller.release();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(Peer.current.close).toHaveBeenCalledOnce();
    response.resolve(session);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.stop).toHaveBeenCalledWith(session.session_id);
    expect(Peer.current.setRemoteDescription).not.toHaveBeenCalled();
    expect(changed).toHaveBeenLastCalledWith({ status: "idle" });
  });

  it("replays an uncertain create with the original offer and stops when microphone access ends", async () => {
    const { controller, api, track, changed } = fixture();
    api.start.mockRejectedValueOnce(new ManagementFailure());
    controller.begin();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.start).toHaveBeenCalledTimes(2);
    expect(api.start.mock.calls[1]?.[0]).toBe(api.start.mock.calls[0]?.[0]);
    expect(api.start.mock.calls[0]?.[0].operation_key).toMatch(/^[0-9a-f]{32}$/);
    expect(changed).toHaveBeenLastCalledWith({ status: "talking" });
    track.dispatchEvent(new Event("ended"));
    expect(Peer.current.close).toHaveBeenCalledOnce();
    expect(api.stop).toHaveBeenCalledWith("session");
  });

  it("keeps renewing while held but closes when a renewal misses its deadline", async () => {
    const { controller, api, track, changed } = fixture();
    api.renew.mockReturnValueOnce(new Promise(() => {}));
    controller.begin();
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.renew).toHaveBeenCalledOnce();
    expect(track.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(api.stop).toHaveBeenCalledWith("session");
    expect(changed).toHaveBeenLastCalledWith({ status: "idle", message: expect.stringContaining("timed out") });
  });

  it("stops at the hard limit even when keepalives succeed", async () => {
    const { controller, api, track } = fixture();
    controller.begin();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(api.renew).toHaveBeenCalledTimes(14);
    expect(track.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(api.stop).toHaveBeenCalledWith("session");
  });

  it("closes the microphone if the speaker is busy", async () => {
    const { controller, api, track, changed } = fixture();
    api.start.mockRejectedValueOnce(new ManagementFailure("camera_busy"));
    controller.begin();
    await vi.advanceTimersByTimeAsync(0);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(api.stop).not.toHaveBeenCalled();
    expect(changed).toHaveBeenLastCalledWith({ status: "idle", message: expect.stringContaining("speaker is busy") });
  });
});
