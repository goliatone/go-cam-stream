import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { ManagementClient } from "../services/management-api";
import { SpeakerClient } from "../services/speaker-api";
import { TalkSessionController, type TalkState } from "../services/talk-session";
import { Button } from "../ui/button";

interface Props { camera: string; epoch: string; live: boolean }
type Press = { pointer: number } | { key: string };

export default function TalkControl({ camera, epoch, live }: Props) {
  const [state, setState] = useState<TalkState>({ status: "idle" });
  const controller = useMemo(() => new TalkSessionController(new SpeakerClient(camera, new ManagementClient()), epoch, setState), [camera, epoch]);
  const press = useRef<Press | undefined>(undefined);
  const release = () => {
    press.current = undefined;
    controller.release();
  };

  useLayoutEffect(() => {
    const pointerUp = (event: PointerEvent) => {
      const active = press.current;
      if (active && "pointer" in active && active.pointer === event.pointerId) release();
    };
    const keyUp = (event: KeyboardEvent) => {
      const active = press.current;
      if (active && "key" in active && active.key === event.key) {
        event.preventDefault();
        release();
      }
    };
    const visibility = () => { if (document.visibilityState !== "visible") release(); };
    window.addEventListener("pointerup", pointerUp);
    window.addEventListener("pointercancel", pointerUp);
    window.addEventListener("keyup", keyUp);
    window.addEventListener("blur", release);
    window.addEventListener("pagehide", release);
    window.addEventListener("offline", release);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", pointerUp);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("blur", release);
      window.removeEventListener("pagehide", release);
      window.removeEventListener("offline", release);
      document.removeEventListener("visibilitychange", visibility);
      release();
    };
  }, [controller]);

  useLayoutEffect(() => { if (!live) release(); }, [controller, live]);
  const talking = state.status === "talking";
  return <div class="player-talk">
    <Button kind={talking ? "primary" : "secondary"} aria-label="Hold to talk" aria-pressed={talking}
      disabled={!live} style={{ touchAction: "none", userSelect: "none" }} onBlur={release}
      onContextMenu={event => event.preventDefault()}
      onPointerDown={event => {
        if (!live || event.button !== 0 || !event.isPrimary || press.current) return;
        if (!controller.begin()) return;
        press.current = { pointer: event.pointerId };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners still end the hold. */ }
      }}
      onLostPointerCapture={event => {
        const active = press.current;
        if (active && "pointer" in active && active.pointer === event.pointerId) release();
      }}
      onKeyDown={event => {
        if (event.key !== " " && event.key !== "Enter") return;
        event.preventDefault();
        if (live && !event.repeat && !press.current && controller.begin()) press.current = { key: event.key };
      }}>{talking ? "Talking" : state.status === "starting" ? "Connecting…" : "Hold to talk"}</Button>
    <span role="status">{state.message ?? (talking ? "Release to stop." : "")}</span>
  </div>;
}
