import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { CameraAbout, CameraStatus } from "../../components/camera-tabs";
import type { CameraSettings, CameraSummary, ManagedCameraSummary } from "../../services/contracts";
import { href } from "../../shell/router";
import { patrolCanRun, patrolReasons } from "../../services/patrol-copy";
import { stores } from "../../stores/store";
import { Button, buttonClass } from "../../ui/button";
import { SetupPill } from "../../ui/setup-pill";
import { columnsStyle, panelStyle } from "../../ui/page-layout";

export function Overview({ camera, label, settings, summary, viewers, onReconnect, onStop, children }: {
  camera?: CameraSummary | undefined;
  label: string;
  settings?: CameraSettings | undefined;
  summary?: ManagedCameraSummary | undefined;
  viewers?: number | undefined;
  onReconnect?: (() => void) | undefined;
  onStop?: (() => void) | undefined;
  children?: ComponentChildren;
}) {
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState("");
  const count = viewers ?? summary?.viewers;
  const patrol = summary?.patrol;
  return <div class="camera-body" style={columnsStyle}>
    <CameraStatus health label={label} address={settings?.dial_address}>
      <div class="drawer-row">
        <Button disabled={checking} onClick={async () => {
          setChecking(true);
          try { await stores.catalog.refresh(); setNotice("Camera status refreshed."); }
          catch { setNotice("Couldn’t refresh the camera status."); }
          finally { setChecking(false); }
        }}>Check again</Button>
        {onReconnect && <Button onClick={onReconnect}>Reconnect</Button>}
        {(camera?.availability === "offline" || camera?.availability === "failed") && camera.can_update_credentials &&
          <a class={buttonClass()} href={href("camera_connection", camera.id)}>Check connection</a>}
      </div>
      <p role="status">{checking ? "Checking the camera…" : notice}</p>
    </CameraStatus>
    {settings && <section class="drawer-section" style={panelStyle} aria-labelledby="connection-summary">
      <h2 id="connection-summary">Connection</h2>
      {settings.configured_in_yaml ? <p>Change the connection in the server configuration file.</p> : <dl class="drawer-facts">
        <div><dt>Address</dt><dd>{settings.endpoint}</dd></div>
        <div><dt>Sign-in</dt><dd>{settings.authentication === "anonymous" ? "Anonymous" : "Username and password"}</dd></div>
        {settings.username && <div><dt>Username</dt><dd>{settings.username}</dd></div>}
      </dl>}
    </section>}
    {camera && <CameraAbout camera={camera} panel />}
    {count !== undefined && <section class="drawer-section" style={panelStyle} aria-labelledby="viewing-summary">
      <h2 id="viewing-summary">Who is watching</h2>
      <p>{count === 1 ? "1 person is" : `${count} people are`} watching.</p>
      {count > 0 && onStop && <Button onClick={onStop}>Stop playback for everyone</Button>}
    </section>}
    {camera && summary?.movement && <section class="drawer-section" style={panelStyle} aria-labelledby="movement-summary">
      <h2 id="movement-summary">Pan &amp; tilt</h2>
      <div class="drawer-row">
        <SetupPill state={summary.movement} />
        <span>{camera.can_move ? "Movement controls available" : "Movement controls unavailable"}</span>
        {summary.viewpoints && <span>{summary.viewpoints.saved} saved viewpoints</span>}
        {(camera.can_move || camera.can_configure_movement) && <a class={buttonClass()} href={href("camera_pan_tilt", camera.id)}>Open Pan &amp; tilt</a>}
      </div>
    </section>}
    {camera && patrol && <section class="drawer-section" style={panelStyle} aria-labelledby="patrol-summary">
      <h2 id="patrol-summary">Patrol</h2>
      <div class="drawer-row">
        {patrol.active ? <SetupPill state="patrol_running" /> : !patrolCanRun(patrol.reason)
          ? <SetupPill state="patrol_paused" /> : <p>{patrol.enabled ? "Daily schedule enabled" : "Patrol off"}</p>}
        <a class={buttonClass()} href={href("camera_patrol", camera.id)}>Open Patrol</a>
      </div>
      {patrol.next_run && <p>Next run {new Date(patrol.next_run).toLocaleString()}</p>}
      {patrol.reason && <p>{patrolReasons[patrol.reason]}</p>}
    </section>}
    {children}
  </div>;
}
