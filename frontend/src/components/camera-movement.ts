import type { createElement } from "preact";
import type { MoveDirection } from "../services/contracts";

const directions = ["left", "up", "down", "right"] as const;

// The player supplies its existing renderer so this optional chunk adds no
// dependency to the initial bundle's static module graph.
export function renderDirections(
  render: typeof createElement,
  busy: boolean,
  run: (label: string, action: () => Promise<void>) => Promise<void>,
  move: (direction: MoveDirection) => Promise<void>,
) {
  return render("div", { class: "camera-movement", role: "group", "aria-label": "Pan and tilt" },
    directions.map((direction, index) => render("button", {
      key: direction,
      type: "button",
      class: "control-button",
      "aria-label": `Move camera ${direction}`,
      "aria-disabled": busy,
      onClick: () => void run("Camera movement", () => move(direction)),
    }, "←↑↓→"[index])));
}
