import table from "../../../data/api/web_routes.json";
import { createStore } from "../stores/store";

/** The names in data/api/web_routes.json; routes.ts gives each a screen. */
export type RouteName = "live" | "wall" | "cameras" | "camera" | "camera_connection" | "camera_pan_tilt" | "camera_patrol"
  | "add" | "add_details" | "add_check" | "add_done";
/** Where the page is: its route, the camera the path names and the query. */
export interface Place {
  name: RouteName;
  camera?: string | undefined;
  search: string;
}

const routes = table.routes as readonly { name: RouteName; path: string }[];
// config.ValidID, the rule the server matches a {camera_id} segment with.
const ID = /^[A-Za-z0-9][\w-]{0,127}$/;

/**
 * The route an escaped path names, matched segment by segment as the server
 * matches it, so an encoded slash or a trailing slash names none.
 */
export function match(path: string): Omit<Place, "search"> | undefined {
  const given = path.split("/");
  for (const { name, path: shape } of routes) {
    let camera: string | undefined;
    const want = shape.split("/");
    if (
      want.length === given.length &&
      want.every((part, i) => part === given[i] || (part === "{camera_id}" && ID.test((camera = given[i]!))))
    )
      return { name, camera };
  }
}

/** The query of the last Live address, which the wall returns to. */
export let liveQuery = "";
function read({ pathname, search }: { pathname: string; search: string } = location): Place {
  const found = match(pathname) ?? { name: "live" };
  if (found.name === "live") liveQuery = search;
  return { ...found, search };
}
/** Where the page is. Screens follow it, and navigate changes it. */
export const place = createStore(read());

/**
 * Goes to an address on this origin, adding a history entry unless `replace`.
 * Browsers rate-limit history updates and may refuse one; the screen still
 * follows, and the address catches up with the next.
 */
export function navigate(to: string, replace = false) {
  try {
    const returnTo = new URL(to, location.href).pathname.startsWith("/add")
      ? location.pathname.startsWith("/add") ? history.state?.returnTo : location.pathname + location.search
      : undefined;
    history[replace ? "replaceState" : "pushState"]({ returnTo }, "", to);
  } catch {}
  place.set(read(new URL(to, location.href)));
}

/** A route's address, with the camera it shows. */
export const href = (name: RouteName, camera = "") =>
  routes.find((route) => route.name === name)!.path.replace("{camera_id}", encodeURIComponent(camera));

/** Reads the address; `/` and any address no route names open Live with the same query. */
export function openRoute() {
  if (location.pathname === "/" && !location.search && !location.hash) {
    place.set(read());
    return;
  }
  navigate(match(location.pathname) ? location.href : `/live${location.search}${location.hash}`, true);
}

// A plain left click on a link to an app route changes the screen without
// loading the page. Modified and middle clicks, links that open elsewhere or
// download, and links within the page keep the browser's behaviour.
function follow(event: MouseEvent) {
  const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href]");
  if (
    !link ||
    event.defaultPrevented ||
    event.button ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    link.target ||
    link.hasAttribute("download")
  )
    return;
  const url = new URL(link.href);
  if (url.origin !== location.origin || url.hash || !match(url.pathname)) return;
  event.preventDefault();
  const to = url.pathname + url.search;
  // A link to the address shown adds no history entry, as in the browser.
  navigate(to, to === location.pathname + location.search);
}

/** Follows back and forward and link clicks until the returned stop. */
export function listen() {
  const pop = () => place.set(read());
  addEventListener("popstate", pop);
  document.addEventListener("click", follow);
  return () => {
    removeEventListener("popstate", pop);
    document.removeEventListener("click", follow);
  };
}
