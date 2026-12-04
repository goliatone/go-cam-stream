import { afterEach, describe, expect, it, vi } from "vitest";
import table from "../../../data/api/web_routes.json";
import { href, listen, liveQuery, match, navigate, openRoute, place } from "./router";
import { screens } from "./routes";

afterEach(() => navigate("/live", true));

describe("route table", () => {
  it("gives every route in the table a screen, and no other", () => {
    expect(Object.keys(screens).sort()).toEqual(table.routes.map(({ name }) => name).sort());
  });
});

describe("match", () => {
  it("names each route with the camera its path holds", () => {
    expect(match("/live")).toEqual({ name: "live", camera: undefined });
    expect(match("/live/wall")).toEqual({ name: "wall", camera: undefined });
    expect(match("/cameras")).toEqual({ name: "cameras", camera: undefined });
    expect(match("/cameras/front-door")).toEqual({ name: "camera", camera: "front-door" });
    expect(match("/cameras/Front_door2/connection")).toEqual({ name: "camera_connection", camera: "Front_door2" });
    expect(match("/cameras/front-door/pan-tilt")).toEqual({ name: "camera_pan_tilt", camera: "front-door" });
  });

  it("matches the camera ID as the server does, segment by segment", () => {
    expect(match(`/cameras/${"a".repeat(128)}`)?.camera).toHaveLength(128);
    for (const path of [
      "/",
      "/live/",
      "/cameras/",
      "/cameras/front-door/",
      "/cameras/a/b",
      "/cameras/a%2Fb",
      "/cameras/..",
      "/cameras/-door",
      "/cameras/front%20door",
      `/cameras/${"a".repeat(129)}`,
      "/cameras/front-door/settings",
      "/api/cameras",
      "/s/share",
      "/index.html",
    ])
      expect(match(path), path).toBeUndefined();
  });
});

describe("addresses", () => {
  it("builds a route's address with its camera", () => {
    expect(href("live")).toBe("/live");
    expect(href("wall")).toBe("/live/wall");
    expect(href("camera", "front-door")).toBe("/cameras/front-door");
    expect(href("camera_pan_tilt", "a b")).toBe("/cameras/a%20b/pan-tilt");
    for (const { name, path } of table.routes)
      expect(match(href(name as never, "porch"))?.name, path).toBe(name);
  });

  it("adds a history entry for each change, or replaces the entry", () => {
    const entries = history.length;
    navigate("/live/wall");
    expect(place.get()).toEqual({ name: "wall", camera: undefined, search: "" });
    expect(history.length).toBe(entries + 1);
    navigate("/cameras/porch?tab=1", true);
    expect(location.pathname + location.search).toBe("/cameras/porch?tab=1");
    expect(place.get()).toEqual({ name: "camera", camera: "porch", search: "?tab=1" });
    expect(history.length).toBe(entries + 1);
  });

  it("remembers the last Live query for the wall's way back", () => {
    navigate("/live?camera=porch&stream=sub");
    navigate("/live/wall");
    expect(liveQuery).toBe("?camera=porch&stream=sub");
    navigate("/cameras");
    expect(liveQuery).toBe("?camera=porch&stream=sub");
  });

  it("follows the requested address when the browser refuses to update it", () => {
    vi.spyOn(history, "pushState").mockImplementation(() => {
      throw new DOMException("Too many calls", "SecurityError");
    });
    navigate("/live/wall");
    expect(place.get().name).toBe("wall");
  });

  it("opens Live for / and any path without a route, keeping the query and hash", () => {
    const entries = history.length;
    history.replaceState(null, "", "/?camera=porch&stream=sub#viewer");
    openRoute();
    expect(location.pathname + location.search + location.hash).toBe("/live?camera=porch&stream=sub#viewer");
    expect(place.get()).toEqual({ name: "live", camera: undefined, search: "?camera=porch&stream=sub" });
    history.replaceState(null, "", "/unknown/path?camera=porch");
    openRoute();
    expect(location.pathname + location.search).toBe("/live?camera=porch");
    // A route's own address stays.
    history.replaceState(null, "", "/cameras/porch/connection");
    openRoute();
    expect(location.pathname).toBe("/cameras/porch/connection");
    expect(place.get().name).toBe("camera_connection");
    expect(history.length).toBe(entries);
  });
});

describe("listen", () => {
  function link(attributes: Record<string, string>) {
    const anchor = document.createElement("a");
    for (const [name, value] of Object.entries(attributes)) anchor.setAttribute(name, value);
    anchor.append(document.createElement("span"));
    document.body.append(anchor);
    return anchor;
  }
  // Whether the router took the click, preventing the browser's navigation.
  // The browser's own navigation never runs here.
  function taken(target: Element, init: MouseEventInit = {}) {
    let prevented = false;
    const seen = (event: Event) => {
      prevented = event.defaultPrevented;
      event.preventDefault();
    };
    document.addEventListener("click", seen);
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }));
    document.removeEventListener("click", seen);
    return prevented;
  }

  it("changes the screen for a plain click on a link to an app route", () => {
    const stop = listen();
    try {
      const entries = history.length;
      const wall = link({ href: "/live/wall" });
      // A click on the link's content is the link's click.
      expect(taken(wall.firstElementChild!)).toBe(true);
      expect(place.get().name).toBe("wall");
      expect(history.length).toBe(entries + 1);
      // The address shown adds no entry.
      expect(taken(wall)).toBe(true);
      expect(history.length).toBe(entries + 1);
      expect(taken(link({ href: `${location.origin}/cameras/porch` }))).toBe(true);
      expect(place.get()).toMatchObject({ name: "camera", camera: "porch" });
    } finally {
      stop();
      document.body.replaceChildren();
    }
  });

  it("leaves every other click to the browser", () => {
    const stop = listen();
    try {
      const live = link({ href: "/live/wall" });
      for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])
        expect(taken(live, init), JSON.stringify(init)).toBe(false);
      for (const attributes of [
        { href: "/live/wall", target: "_blank" },
        { href: "/live/wall", download: "" },
        { href: "https://example.com/live/wall" },
        { href: "/api/cameras" },
        { href: "/live/" },
        { href: "#viewer" },
        { href: "/live#viewer" },
      ])
        expect(taken(link(attributes)), JSON.stringify(attributes)).toBe(false);
      // A click a component handled stays its own.
      const handled = link({ href: "/live/wall" });
      handled.addEventListener("click", (event) => event.preventDefault());
      expect(taken(handled)).toBe(true);
      expect(place.get().name).toBe("live");
    } finally {
      stop();
      document.body.replaceChildren();
    }
  });

  it("follows back and forward until stopped", async () => {
    const stop = listen();
    navigate("/live/wall");
    navigate("/cameras");
    history.back();
    await vi.waitFor(() => expect(place.get().name).toBe("wall"));
    history.forward();
    await vi.waitFor(() => expect(place.get().name).toBe("cameras"));
    stop();
    history.back();
    await vi.waitFor(() => expect(location.pathname).toBe("/live/wall"));
    expect(place.get().name).toBe("cameras");
  });
});
