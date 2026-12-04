import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { RefreshIcon, SidebarIcon } from "../../components/icon";
import { Button } from "../../ui/button";
import { Callout } from "../../ui/callout";

// Below 1024 px the panel starts as icons, leaving the width to the video,
// until someone opens or collapses it; this device then keeps that choice.
const narrow = () =>
  typeof matchMedia === "function" && matchMedia("(max-width: 1023px)").matches;
const PANEL_KEY = "camstream.rail";

/** Whether the camera panel is open, and the toggle this device remembers. */
export function usePanel() {
  const [open, setOpen] = useState(() => {
    try {
      const saved = localStorage.getItem(PANEL_KEY);
      if (saved) return saved === "open";
    } catch {}
    return !narrow();
  });
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(PANEL_KEY, open ? "collapsed" : "open");
    } catch {}
  };
  return [open, toggle] as const;
}

/**
 * Live's camera panel: its toggle and heading, a warning while the list may be
 * out of date, and the cameras, beside the stage or after it on a phone.
 * Collapsed, it shows only each camera's thumbnail, with its name and status
 * in a tooltip.
 */
export function CameraPanel({
  open,
  onToggle,
  count,
  stale,
  refresh,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  /** How many cameras, once the list has loaded. */
  count: number | undefined;
  stale: boolean;
  refresh: () => Promise<unknown>;
  children: ComponentChildren;
}) {
  return (
    <nav id="camera-rail" class="rail" aria-labelledby="rail-title">
      <div class="rail-heading">
        <Button
          kind="ghost"
          icon={SidebarIcon}
          class="rail-toggle"
          aria-label="Camera list"
          aria-controls="camera-rail"
          aria-expanded={open}
          title={open ? "Hide camera names" : "Show camera names"}
          onClick={onToggle}
        />
        <h2 id="rail-title">Cameras</h2>
        {count !== undefined && <span class="count">{count}</span>}
      </div>
      {stale && <StaleNotice refresh={refresh} titled={!open} />}
      {children}
    </nav>
  );
}

// A failed refresh keeps the last list. The collapsed panel shows only the
// refresh icon, so its tooltip names the problem.
export function StaleNotice({
  refresh,
  titled = false,
}: {
  refresh: () => Promise<unknown>;
  titled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Callout
      tone="warning"
      class="rail-notice"
      action={
        <Button
          icon={RefreshIcon}
          title={titled ? "Camera list may be out of date. Refresh" : undefined}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void refresh()
              .catch(() => {})
              .finally(() => setBusy(false));
          }}
        >
          <span>{busy ? "Refreshing…" : "Refresh"}</span>
        </Button>
      }
    >
      <p role="status">Camera list may be out of date.</p>
    </Callout>
  );
}
