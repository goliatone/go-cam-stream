import { useTick } from "../components/status";

export function PatrolCountdown({ deadline }: { deadline: string | undefined }) {
  const left = deadline ? Math.max(0, Math.ceil((Date.parse(deadline) - Date.now()) / 1000)) : 0;
  useTick(left > 0);
  return deadline ? <span role="timer">{left} s left</span> : null;
}
