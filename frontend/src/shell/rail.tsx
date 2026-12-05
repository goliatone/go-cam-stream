import appIcon from "../components/app-icon.svg?no-inline";
import { CamerasIcon, FocusIcon, KeyboardIcon, PlusIcon } from "../components/icon";
import { href, liveQuery, type Place } from "./router";
import "./rail.css";

/**
 * The app's areas, Live and Cameras, with Add camera for those who can manage
 * cameras: a rail from 768 px up and bottom tabs below it, one list of links
 * either way. The current area is marked. Live returns to the camera last
 * played, or opens the camera whose page is shown.
 */
export function Rail({
  at,
  onAdd,
  onHelp,
}: {
  at: Place;
  onAdd?: (() => void) | undefined;
  /** Lists the keyboard shortcuts, where they work. */
  onHelp?: (() => void) | undefined;
}) {
  const adding = at.name.startsWith("add");
  const live = at.name === "live" || at.name === "wall";
  return (
    <nav class="nav" aria-label="Main">
      <img class="nav-mark" src={appIcon} alt="" width={40} height={40} />
      <a
        href={`/live${at.camera ? `?camera=${encodeURIComponent(at.camera)}` : liveQuery}`}
        aria-current={live ? "page" : undefined}
      >
        <FocusIcon />
        Live
      </a>
      <a href={href("cameras")} aria-current={live || adding ? undefined : "page"}>
        <CamerasIcon />
        Cameras
      </a>
      {onAdd && (
        <button type="button" class="nav-add" aria-label="Add camera" aria-current={adding ? "page" : undefined} onClick={onAdd}>
          <PlusIcon />
          Add
        </button>
      )}
      {onHelp && (
        <button
          type="button"
          class="nav-help"
          aria-label="Keyboard shortcuts"
          aria-keyshortcuts="?"
          aria-haspopup="dialog"
          title="Keyboard shortcuts (?)"
          onClick={onHelp}
        >
          <KeyboardIcon />
        </button>
      )}
    </nav>
  );
}
