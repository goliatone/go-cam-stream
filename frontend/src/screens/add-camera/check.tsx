import { useEffect, useRef } from "preact/hooks";
import type { ManagementActions, ManagementMode, ManagementView } from "../../services/management-view";
import { ConnectionCheck } from "../../components/connection-check";
import { Button } from "../../ui/button";
import { columnsStyle, panelStyle } from "../../ui/page-layout";
import { stores } from "../../stores/store";
import { sourceNames } from "./source";
import { checkFix } from "./fixes";

export function Check({ view, actions, mode, username, onEdit, autoStart }: {
  view: ManagementView;
  actions: ManagementActions;
  mode: ManagementMode;
  username?: string | undefined;
  onEdit(): void;
  autoStart: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const latest = useRef(actions);
  latest.current = actions;
  const active = view.phase === "testing" || ["cleaning", "cleanup_failed"].includes(view.draft?.state ?? "");
  const blocked = !view.storageReady || view.busy || view.unresolved;
  const passed = view.draft?.state === "tested" && view.test?.stage === "passed" && view.test.cleanup === "confirmed" && view.error !== "test_expired";
  const fix = checkFix(mode, view.test);
  const check = () => { if (video.current) actions.test(video.current); };

  useEffect(() => {
    if (autoStart && !active && !blocked) check();
    return () => latest.current.cancelTest();
  }, []);

  const frame = view.draft && stores?.playback.previewFor(view.draft.candidate_id);
  return <div class="camera-body" style={columnsStyle}>
    <ConnectionCheck test={view.test} active={active} video={video} poster={frame?.kind === "frame" ? frame.url : undefined} />
    <div class="camera-body" style={panelStyle}>
    <p role="status" aria-live="polite">
      {view.phase === "saving" ? "Saving camera…"
        : active ? "Checking the connection…"
        : passed ? "Connection works. Ready to save." : ""}
    </p>
    {fix && <p>{fix}</p>}
    {view.draft && <section class="management-review" aria-label="Camera summary">
      <h2>{view.draft.name}</h2>
      <dl>
        <dt>Source</dt><dd>{sourceNames[mode]}</dd>
        <dt>Address</dt><dd>{view.draft.endpoint}</dd>
        <dt>Sign-in</dt><dd>{username || (view.draft.credentials_present ? "Username and password on file" : "Anonymous access")}</dd>
        <dt>Visible to</dt><dd>Only you</dd>
      </dl>
    </section>}
    <div class="dialog-actions">
      {active ? <>
        <Button disabled={view.unresolved} onClick={actions.cancelTest}>Stop check</Button>
        {view.test?.source_media_observed && <Button onClick={() => void video.current?.play().catch(() => {})}>Play preview</Button>}
      </> : <>
        <Button disabled={blocked} onClick={onEdit}>Edit details</Button>
        {passed ? <Button kind="primary" disabled={blocked} onClick={actions.save}>Save camera</Button>
          : <Button kind="primary" disabled={blocked} onClick={check}>{view.test ? "Check again" : "Check connection"}</Button>}
      </>}
    </div>
    </div>
  </div>;
}
