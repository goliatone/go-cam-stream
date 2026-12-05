import type { createElement } from "preact";
import { downloadCameraSnapshot } from "../services/camera-snapshot";
import { operationInProgress } from "../services/operations";
import { ManagementFailure } from "../services/management-api";

export { renderDirections } from "../ui/ptz-pad";

export function moveWhenIdle(camera: string | undefined, move: () => Promise<void>) {
  if (camera && operationInProgress(camera)) throw new ManagementFailure("operation_in_progress");
  return move();
}

export function snapshot(
  render: typeof createElement,
  section: { current: HTMLElement | null },
  say: (message: string) => void,
) {
  const getVideo = () => section.current?.querySelector("video");
  return render("button", {
    type: "button",
    class: "btn stage-ghost btn-icon",
    "aria-label": "Take snapshot",
    title: "Take snapshot",
    onClick: async () => {
      const saved = await downloadCameraSnapshot(getVideo);
      if (section.current) say(saved ? "Snapshot downloaded." : "Snapshot unavailable. Wait for live video.");
    },
  }, render("svg", { viewBox: "0 0 24 24", width: 20, height: 20, fill: "none", stroke: "currentColor",
    "stroke-width": 2, "aria-hidden": true },
    render("path", { d: "M4 7h4l2-2h4l2 2h4v12H4z" }),
    render("circle", { cx: 12, cy: 13, r: 3 })));
}
