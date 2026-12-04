import type { ComponentChildren, createElement } from "preact";
import type { MoveDirection } from "../services/contracts";
import { downloadCameraSnapshot } from "../services/camera-snapshot";

const directions = ["left", "up", "down", "right"] as const;

// The player supplies its existing renderer so this optional chunk adds no
// dependency to the initial bundle's static module graph.
export function renderDirections(
  render: typeof createElement,
  busy: boolean,
  run: (label: string, action: () => Promise<void>) => Promise<void>,
  move: (direction: MoveDirection) => Promise<void>,
  viewpoints?: ComponentChildren,
) {
  return render("div", { class: "camera-movement", role: "group", "aria-label": "Pan and tilt" },
    directions.map((direction, index) => render("button", {
      key: direction,
      type: "button",
      class: "btn stage-ghost btn-icon",
      "aria-label": `Move camera ${direction}`,
      "aria-disabled": busy,
      onClick: () => void run("Camera movement", () => move(direction)),
    }, "←↑↓→"[index])), viewpoints);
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
