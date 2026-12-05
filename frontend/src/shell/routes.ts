import type { ComponentType } from "preact";
import { Live } from "../screens/live/live";
import { Wall } from "../screens/live/wall";
import { lazyScreen } from "./lazy-screen";
import type { RouteName } from "./router";

/** A route's screen, and the tab title of a screen that does not set its own. */
export interface Screen {
  view: ComponentType;
  title?: string;
}

// Reading only `default` leaves the chunks without namespace objects. The
// camera page names its camera and tab in the title itself.
const AddCamera = lazyScreen(() => import("../screens/add-camera/add-camera").then((module) => module.default));
const CameraPage = lazyScreen(() => import("../screens/camera/camera-page").then((module) => module.default));

/** Every route in data/api/web_routes.json and its screen. */
export const screens: Record<RouteName, Screen> = {
  live: { view: Live },
  wall: { view: Wall, title: "All cameras" },
  cameras: { view: lazyScreen(() => import("../screens/cameras/cameras").then((module) => module.default), true), title: "Cameras" },
  camera: { view: CameraPage },
  camera_connection: { view: CameraPage },
  camera_pan_tilt: { view: CameraPage },
  camera_patrol: { view: CameraPage },
  add: { view: AddCamera },
  add_details: { view: AddCamera },
  add_check: { view: AddCamera },
  add_done: { view: AddCamera },
};
