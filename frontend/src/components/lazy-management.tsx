import { useEffect, useState } from "preact/hooks";
import { createElement, type ComponentType } from "preact";
import type { ManagementDialogProps } from "./camera-management";

export function useOptional<T>(load: () => Promise<{default: T}>, enabled = true) {
  const [Content, setContent] = useState<T>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled || Content) return;
    let active = true;
    setFailed(false);
    void load().then(module => { if (active) setContent(() => module.default); }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [enabled, Content, load]);
  return { Content, failed };
}

// One loader for optional dialogs; failed loads remain explicit and closable.
export function lazyDialog<P extends object>(load: () => Promise<{default: ComponentType<P>}>, close: (props: P) => void) {
  return function Deferred(props: P) {
    const { Content, failed } = useOptional(load);
    return Content ? createElement(Content, props) : <div class="dialog-pending" role="status">{failed ? "Could not load. Close and try again." : "Loading…"}<button type="button" class="secondary-button" onClick={() => close(props)}>Close</button></div>;
  };
}
export const LazyManagement = lazyDialog<ManagementDialogProps>(() => import("./camera-management"), props => props.actions.close());

export const LazyShortcuts = lazyDialog<{onClose():void}>(() => import("./viewer-shortcuts"), props => props.onClose());
