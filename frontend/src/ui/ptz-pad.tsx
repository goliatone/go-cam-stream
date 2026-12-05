import type { createElement } from "preact";
import type { MoveDirection } from "../services/contracts";

const directions = [["up", "↑"], ["left", "←"], ["right", "→"], ["down", "↓"]] as const;

// The optional Live controls supply their renderer to stay out of the first bundle.
export function renderDirections(render: typeof createElement, busy: boolean,
  run: (label: string, action: () => Promise<void>) => Promise<void>, move: (direction: MoveDirection) => Promise<void>) {
  return render("div", { class: "camera-movement", role: "group", "aria-label": "Pan and tilt" },
    directions.map(([direction, arrow]) => render("button", {
      key: direction, type: "button", class: `btn stage-ghost ptz-${direction}`,
      "aria-label": `Move camera ${direction}`, "aria-disabled": busy,
      onClick: () => { if (!busy) void run("Camera movement", () => move(direction)); },
    }, arrow)));
}
