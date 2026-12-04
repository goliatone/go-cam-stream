import type { StartTalkRequest } from "./contracts";
import { gather } from "./playback";
import { managementCode } from "./management-api";
import { operationKey } from "./management-storage";
import type { SpeakerClient } from "./speaker-api";

export type TalkState = { status: "idle" | "starting" | "talking"; message?: string };
const setupMS = 18_000;
const renewMS = 2_000;
const hardMS = 30_000;

interface Hold {
  abort: AbortController;
  stream?: MediaStream;
  peer?: RTCPeerConnection;
  session?: string;
  setup?: ReturnType<typeof setTimeout>;
  lease?: ReturnType<typeof setTimeout>;
  renew?: ReturnType<typeof setTimeout>;
  hard?: number;
}

function startFailure(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") return "Allow microphone access to talk.";
    if (["NotFoundError", "NotReadableError", "AbortError"].includes(error.name)) return "The browser couldn’t open your microphone.";
  }
  switch (managementCode(error)) {
    case "access_denied": return "You no longer have permission to talk on this camera.";
    case "camera_busy":
    case "cleanup_incomplete": return "The camera speaker is busy. Try again in a moment.";
    case "conflict":
    case "catalog_revision_conflict": return "The camera changed. Refresh the page before talking.";
    default: return "Talkback couldn’t connect. Try again.";
  }
}

/** Owns one press and its resources. The live player owns a separate peer. */
export class TalkSessionController {
  #hold: Hold | undefined;
  constructor(
    readonly api: Pick<SpeakerClient, "start" | "renew" | "stop">,
    readonly epoch: string,
    readonly changed: (state: TalkState) => void,
  ) {}

  begin(): boolean {
    if (this.#hold) return false;
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined" ||
        typeof RTCRtpSender === "undefined" || typeof crypto.getRandomValues !== "function") {
      this.changed({ status: "idle", message: "Talkback requires microphone access in a supported browser over a secure connection." });
      return false;
    }
    const codecs = RTCRtpSender.getCapabilities?.("audio")?.codecs.filter(codec =>
      codec.mimeType.toLowerCase() === "audio/pcma" && codec.clockRate === 8000 && (codec.channels ?? 1) === 1);
    if (!codecs?.length || typeof RTCRtpTransceiver === "undefined" || !RTCRtpTransceiver.prototype.setCodecPreferences) {
      this.changed({ status: "idle", message: "This browser doesn’t support the camera’s talkback audio." });
      return false;
    }

    const hold: Hold = { abort: new AbortController() };
    this.#hold = hold;
    this.changed({ status: "starting" });
    hold.setup = setTimeout(() => this.#end(hold, "Talkback took too long to connect."), setupMS);
    void this.#start(hold, codecs).catch(error => this.#end(hold, startFailure(error)));
    return true;
  }

  release() {
    if (this.#hold) this.#end(this.#hold);
  }

  #end(hold: Hold, message?: string) {
    if (this.#hold !== hold) return;
    this.#hold = undefined;
    clearTimeout(hold.setup);
    clearTimeout(hold.lease);
    clearTimeout(hold.renew);
    hold.abort.abort();
    hold.stream?.getTracks().forEach(track => track.stop());
    hold.peer?.close();
    if (hold.session) this.#stop(hold.session);
    this.changed(message ? { status: "idle", message } : { status: "idle" });
  }

  #stop(session: string) {
    // An unsuccessful delete still leaves the local capture stopped. A single
    // retry covers a lost response or a refreshed CSRF token within the lease.
    void this.api.stop(session).catch(() => this.api.stop(session)).catch(() => {});
  }

  async #start(hold: Hold, codecs: RTCRtpCodec[]) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    if (this.#hold !== hold) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    hold.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState !== "live") throw new DOMException("", "NotReadableError");
    track.addEventListener("ended", () => this.#end(hold, "Microphone access ended."), { once: true, signal: hold.abort.signal });

    const peer = hold.peer = new RTCPeerConnection();
    const transceiver = peer.addTransceiver(track, { direction: "sendonly" });
    transceiver.setCodecPreferences(codecs);
    peer.addEventListener("connectionstatechange", () => {
      if (this.#hold !== hold) return;
      if (peer.connectionState === "connected" && hold.session) {
        clearTimeout(hold.setup);
        this.changed({ status: "talking" });
        this.#scheduleRenewal(hold);
      }
      if (["disconnected", "failed", "closed"].includes(peer.connectionState)) {
        this.#end(hold, "The speaker connection ended.");
      }
    }, { signal: hold.abort.signal });

    await peer.setLocalDescription(await peer.createOffer());
    await gather(peer, hold.abort.signal);
    if (this.#hold !== hold || !peer.localDescription?.sdp) return;
    const request: StartTalkRequest = {
      runtime_epoch: this.epoch, operation_key: operationKey(), offer: { type: "offer", sdp: peer.localDescription.sdp },
    };
    const started = performance.now();
    // Keep reading the create response after release so a session created
    // concurrently with that release can be deleted as soon as its ID arrives.
    const session = await this.api.start(request).catch(error => {
      if (this.#hold !== hold || managementCode(error) !== "server_unavailable") throw error;
      return this.api.start(request);
    });
    if (this.#hold !== hold) {
      this.#stop(session.session_id);
      return;
    }
    hold.session = session.session_id;
    hold.hard = Math.min(started + hardMS, performance.now() + Date.parse(session.hard_expires_at) - Date.now());
    this.#armLease(hold, session.expires_at);
    if (this.#hold === hold) await peer.setRemoteDescription(session.answer);
  }

  #armLease(hold: Hold, expires: string) {
    clearTimeout(hold.lease);
    const remaining = Math.min(Date.parse(expires) - Date.now(), (hold.hard ?? 0) - performance.now());
    const expire = () => this.#end(hold, "Talkback timed out. Release and hold again to talk.");
    if (remaining <= 0) expire();
    else hold.lease = setTimeout(expire, remaining);
  }

  #scheduleRenewal(hold: Hold) {
    clearTimeout(hold.renew);
    hold.renew = setTimeout(async () => {
      if (this.#hold !== hold || !hold.session) return;
      try {
        const lease = await this.api.renew(hold.session, hold.abort.signal);
        if (this.#hold === hold) {
          this.#armLease(hold, lease.expires_at);
          if (this.#hold === hold) this.#scheduleRenewal(hold);
        }
      } catch {
        this.#end(hold, "The speaker session ended. Release and hold again to talk.");
      }
    }, renewMS);
  }
}
