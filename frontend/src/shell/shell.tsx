import { useEffect, useRef, useState } from "preact/hooks";
import { LazyShortcuts } from "../components/lazy-management";
import type { CameraSummary } from "../services/contracts";
import { linkFor, parseLink, resolveSelection, withView } from "../services/links";
import { pageTitle, showPageState } from "../services/page-meta";
import { useShortcuts } from "../services/shortcuts";
import { stores, useStore } from "../stores/store";
import { Rail } from "./rail";
import { liveQuery, listen, navigate, place } from "./router";
import { screens } from "./routes";

/**
 * The page: the rail or bottom tabs, the screen the address names, and what
 * every screen shares, including on Live and the wall the
 * camera shortcuts. A new screen starts at the top with its heading focused.
 */
export function Shell() {
  const at = useStore(place);
  const { catalog, loading, error } = useStore(stores.catalog);
  const { onAddCamera, watchSelection, canAdd } = useStore(stores.management);
  const [help, setHelp] = useState(false);
  const outlet = useRef<HTMLDivElement>(null);
  const entry = screens[at.name];
  const keys = at.name === "live" || at.name === "wall";
  const cameras = error || loading ? [] : catalog.cameras;
  // The camera on Live, or the one the wall returns to.
  const last = resolveSelection(cameras, parseLink(liveQuery));

  useEffect(listen, []);
  useEffect(() => {
    if (location.pathname === "/" && !loading && canAdd !== undefined)
      navigate(canAdd && !error && !cameras.length ? "/add" : "/live", true);
  }, [loading, canAdd, error, cameras.length]);
  // A camera asked for elsewhere, such as one just added, opens on Live.
  useEffect(() => {
    if (watchSelection)
      navigate(`/live?${new URLSearchParams({ camera: watchSelection.camera_id, stream: watchSelection.stream_id })}`);
  }, [watchSelection]);
  useEffect(() => {
    if (entry.title) showPageState(pageTitle(entry.title), null);
  }, [entry]);
  // Another screen, or another camera's page, is a new screen. A camera page's
  // tabs are one screen, so focus stays on the tab chosen.
  const shown = useRef({ view: entry.view, camera: at.camera });
  const moved = useRef(false);
  if (shown.current.view !== entry.view || shown.current.camera !== at.camera) {
    shown.current = { view: entry.view, camera: at.camera };
    moved.current = true;
  }
  useEffect(() => {
    const root = outlet.current;
    if (!moved.current || !root) return;
    document.documentElement.scrollTop = 0;
    const focus = () => {
      const heading = root.querySelector("h1");
      if (heading) {
        moved.current = false;
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
      return heading;
    };
    if (focus()) return;
    // A screen that loads on its first visit shows its heading once loaded.
    const wait = new MutationObserver(() => focus() && wait.disconnect());
    wait.observe(root, { childList: true, subtree: true });
    return () => wait.disconnect();
  });

  // Opens a camera on Live; the one on Live, or last played, keeps its stream.
  function open(item: CameraSummary | undefined) {
    if (!item?.streams.length || (at.name === "live" && item.id === last?.camera_id)) return;
    // The player goes with its camera; focus in it stays in the viewer.
    const root = document.querySelector<HTMLElement>("[data-player-root]");
    const keep = root?.contains(document.activeElement);
    navigate(withView(location.href, item.id === last?.camera_id ? `/live${liveQuery}` : linkFor(item)));
    if (keep) root!.focus({ preventScroll: true });
  }
  // 1–9 open a camera, [ and ] the previous or next that can play, G switches
  // between Live and the wall, and ? lists the keys. The player owns its own.
  useShortcuts((key) => {
    if (!keys) return false;
    if (key === "?") setHelp(true);
    else if (key === "g" && (at.name === "wall" || cameras.length > 1))
      navigate(at.name === "wall" ? `/live${liveQuery}` : "/live/wall");
    else if (key === "[" || key === "]") {
      const playable = cameras.filter((item) => item.streams.length);
      const step = key === "]" ? 1 : -1;
      const index = playable.findIndex((item) => item.id === last?.camera_id);
      const from = index < 0 ? (step > 0 ? -1 : 0) : index;
      open(playable[(from + step + playable.length) % playable.length]);
    } else if (/^[1-9]$/.test(key)) open(cameras[Number(key) - 1]);
    else return false;
    return true;
  });

  return (
    <div class="shell">
      <a class="skip-link" href="#viewer">
        Skip to content
      </a>
      <Rail at={at} onAdd={onAddCamera && (() => onAddCamera())} onHelp={keys ? () => setHelp(true) : undefined} />
      <div class="screen" ref={outlet}>
        <entry.view />
      </div>
      {help && (
        <LazyShortcuts
          onClose={() => {
            setHelp(false);
            // The button that opened the list may have gone with the player.
            if (document.activeElement === document.body)
              document.getElementById("viewer")?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}
