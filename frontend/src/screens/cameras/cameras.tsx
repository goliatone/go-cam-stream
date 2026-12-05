import { useState } from "preact/hooks";
import { PlusIcon } from "../../components/icon";
import type { CameraAttention, CameraAddedBy, CameraSourceKind } from "../../services/contracts";
import { linkFor } from "../../services/links";
import { patrolCanRun, patrolReasons } from "../../services/patrol-copy";
import type { CameraScreenProps } from "../../shell/lazy-screen";
import { href } from "../../shell/router";
import { statusFor } from "../../stores/status";
import { stores, useStore } from "../../stores/store";
import { useSummaries } from "../../stores/summaries";
import { Button, buttonClass } from "../../ui/button";
import { CameraThumb } from "../../ui/camera-thumb";
import { Field } from "../../ui/field";
import { SetupPill } from "../../ui/setup-pill";
import { StatusPill } from "../../ui/status-pill";

export const sourceLabels: Record<CameraSourceKind, string> = {
  rtsp: "Network camera", tapo_c260: "Tapo C260", camstream_mac: "Camstream Mac app", configuration: "Configuration file",
};
export const ownerLabels: Record<CameraAddedBy, string> = {
  requester: "You", other: "Another manager", configuration: "Configuration file",
};
export const attentionCopy: Record<CameraAttention, [reason: string, action: string, route: "camera" | "camera_connection" | "camera_pan_tilt" | "camera_patrol"]> = {
  authentication_failed: ["The camera rejected its sign-in.", "Fix connection", "camera_connection"],
  recovery_required: ["The stream needs to reconnect.", "Open camera", "camera"],
  source_unavailable: ["The camera is offline or could not be reached.", "Check connection", "camera_connection"],
  movement_needs_check: ["Pan and tilt need a new check.", "Check again", "camera_pan_tilt"],
  patrol_paused: ["Patrol paused.", "Review patrol", "camera_patrol"],
};

export default function Cameras({ notice }: CameraScreenProps) {
  const { catalog, loading } = useStore(stores.catalog);
  const { viewer } = useStore(stores.playback);
  const { onAddCamera, onReconnect } = useStore(stores.management);
  const [query, setQuery] = useState("");
  const summaries = useSummaries(catalog.revision);
  const indexed = new Map(summaries?.cameras.map(row => [row.camera_id, row]));
  const cameras = catalog.cameras.map((camera, index) => ({
    camera, index, ...statusFor(camera, viewer), details: indexed.get(camera.id),
  }));
  const filtered = cameras.filter(({ camera }) => camera.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const live = cameras.filter(({ badge }) => badge.label === "Live").length;
  const watchers = cameras.reduce((count, { details }) => count + (details?.viewers ?? 0), 0);
  const attention = cameras.filter(({ details }) => details?.attention?.length);

  return <main id="viewer" class="camera-page camera-body" tabIndex={-1}>
    <div class="page-head">
      <h1 class="view-title">Cameras</h1>
      {onAddCamera && <Button kind="primary" icon={PlusIcon} onClick={() => onAddCamera()}>Add camera</Button>}
    </div>
    {notice}
    {loading ? <p role="status">Loading cameras…</p> : <>
      <p aria-label="Camera totals">{cameras.length} cameras · {live} live{summaries && ` · ${watchers} watching`}</p>
      {attention.length > 0 && <section aria-labelledby="camera-attention" class="camera-body">
        <h2 id="camera-attention">Needs attention</h2>
        <div class="attention-list">
          {attention.flatMap(({ camera, badge, details }) => {
            const codes = details!.attention;
            const visible = [codes[0]!];
            if (codes[0] !== "patrol_paused" && codes.includes("patrol_paused")) visible.push("patrol_paused");
            return visible.map(code => {
              const copy = attentionCopy[code];
              if (!copy) return null;
              const [reason, action, route] = copy;
              const pause = code === "patrol_paused" && details?.patrol?.reason;
              const stream = camera.streams.find(profile => profile.can_reconnect && profile.recovery_required);
              return <article class="attention-card" key={camera.id + code}>
                <CameraThumb source={stores.playback.previewFor(camera.id)} size="row" />
                <h3>{camera.name}</h3>
                <StatusPill view={badge} />
                <p>{pause ? patrolReasons[pause] : reason}</p>
                {code === "recovery_required" && stream && onReconnect
                  ? <Button onClick={() => onReconnect({ camera_id: camera.id, stream_id: stream.id })}>Reconnect</Button>
                  : <a class={buttonClass()} href={href(route, camera.id)}>{action}</a>}
              </article>;
            });
          })}
        </div>
      </section>}
      <Field label="Search cameras"><input type="search" value={query} onInput={event => setQuery(event.currentTarget.value)} /></Field>
      {filtered.length ? <div class="camera-table" role="region" aria-label="Camera list" tabIndex={0}><table>
        <thead><tr><th scope="col">Camera</th><th scope="col">Status</th>{summaries && <th scope="col">Setup</th>}<th scope="col">Actions</th></tr></thead>
        <tbody>
        {filtered.map(({ camera, badge, shown, dim, index, details }) =>
          <tr key={camera.id}>
            <th scope="row">
              <a class={dim ? "camera-choice dim" : "camera-choice"} href={href("camera", camera.id)}>
                <CameraThumb source={stores.playback.previewFor(camera.id)} size="row" />
                <span class="camera-label">
                  <strong>{camera.name}</strong>
                  <span class="small">{camera.streams.map(stream => stream.name).join(", ") || "No supported streams"}</span>
                </span>
                {index < 9 && <kbd>{index + 1}</kbd>}
              </a>
            </th>
            <td>{shown && <StatusPill view={badge} />}</td>
            {summaries && <td>{details && <div class="camera-facts">
              <span>{sourceLabels[details.source]}</span>
              <span>Added by {ownerLabels[details.added_by]}</span>
              {details.movement && <SetupPill state={details.movement} />}
              {details.patrol && (details.patrol.active ? <SetupPill state="patrol_running" /> : !patrolCanRun(details.patrol.reason)
                ? <SetupPill state="patrol_paused" /> : <span>{details.patrol.enabled ? "Patrol scheduled" : "Patrol off"}</span>)}
              {details.viewpoints && <span>{details.viewpoints.saved}{details.viewpoints.limit === null ? "" : ` of ${details.viewpoints.limit}`} viewpoints</span>}
              {details.source === "configuration" && <span class="hint">Change the connection in the configuration file.</span>}
            </div>}</td>}
            <td>{camera.streams.length > 0 && <a class={buttonClass()} href={linkFor(camera)} aria-label={`Watch ${camera.name}`}>Watch</a>}</td>
          </tr>
        )}
        </tbody>
      </table></div> : <p role="status">No cameras match that search.</p>}
    </>}
  </main>;
}
