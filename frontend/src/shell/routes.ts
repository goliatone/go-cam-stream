import type { ComponentType } from "preact";
import { Live } from "../screens/live/live";
import { Wall } from "../screens/live/wall";
import { Placeholder } from "../screens/placeholder";
import type { RouteName } from "./router";

/** A route's screen, and the tab title of a screen that does not set its own. */
export interface Screen {
  view: ComponentType;
  title?: string;
}

/** Every route in data/api/web_routes.json and its screen. */
export const screens: Record<RouteName, Screen> = {
  live: { view: Live },
  wall: { view: Wall, title: "All cameras" },
  // Until the Cameras list and the camera page arrive.
  cameras: { view: Placeholder, title: "Cameras" },
  camera: { view: Placeholder, title: "Cameras" },
  camera_connection: { view: Placeholder, title: "Cameras" },
  camera_pan_tilt: { view: Placeholder, title: "Cameras" },
};
