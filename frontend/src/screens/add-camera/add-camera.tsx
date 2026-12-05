import { LazyShortcuts } from "../../components/lazy-management";
import { pageTitle, showPageState } from "../../services/page-meta";
import { useEffect, useRef, useState } from "preact/hooks";
import type { ManagementMode, ManagementView } from "../../services/management-view";
import { href, match, navigate, place, type RouteName } from "../../shell/router";
import { stores, useStore } from "../../stores/store";
import { managementMessage } from "../../services/management-copy";
import { Callout } from "../../ui/callout";
import { Button } from "../../ui/button";
import { Stepper } from "../../ui/stepper";
import appMark from "../../components/app-icon.svg?no-inline";
import { Check } from "./check";
import { Details } from "./details";
import { Done } from "./done";
import { Source } from "./source";
import "./add-camera.css";

const labels = ["Source", "Details", "Check", "Save"];
const routes: readonly RouteName[] = ["add", "add_details", "add_check", "add_done"];
const modeKey = "camstream.add-source";

function storedMode(): ManagementMode | undefined {
  try {
    const value = sessionStorage.getItem(modeKey);
    if (value === "manual" || value === "tapo-c260" || value === "import") return value;
  } catch {}
}

function rememberMode(mode?: ManagementMode) {
  try {
    if (mode) sessionStorage.setItem(modeKey, mode);
    else sessionStorage.removeItem(modeKey);
  } catch {}
}

export function addStep(route: RouteName, view: ManagementView, source?: ManagementMode) {
  const furthest = view.draft && !["incomplete", "expired", "canceled"].includes(view.draft.state) ? 2
    : view.draft || source ? 1 : 0;
  const requested = routes.indexOf(route);
  return requested > 0 ? Math.min(requested, furthest) : furthest;
}

const waiting: ManagementView = { phase: "editing", storageReady: false };

export default function AddCamera() {
  const at = useStore(place);
  const { catalog, loading } = useStore(stores.catalog);
  const [help, setHelp] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const { canAdd, addCamera } = useStore(stores.management);
  const { view = waiting, actions } = addCamera ?? {};
  const [source, setSource] = useState(storedMode);
  const selectedSource = source ?? addCamera?.mode;
  const pending = useRef<string | null>(null);
  const autoCheck = useRef(false);
  const [username, setUsername] = useState<string>();
  const draftKey = view.draft ? `${view.draft.id}:${view.draft.revision}` : "";
  const recovering = view.phase === "recovering" || Boolean(view.unresolved && !view.busy);
  const mode = view.setupPreset ?? selectedSource ?? (view.draft?.warnings.includes("imported_grants_ignored") ? "import" : "manual");
  const [choice, setChoice] = useState(mode);
  const cameraID = new URLSearchParams(at.search).get("camera");
  const saved = view.saved?.camera_id;
  const doneID = at.name === "add_done" ? cameraID : saved;
  const doneCamera = catalog.cameras.find(camera => camera.id === doneID);
  const done = Boolean(doneCamera || doneID && (doneID === saved || loading));
  const step = canAdd && done ? 3 : addStep(at.name, view, selectedSource);
  const target = routes[step]!;
  const firstRun = canAdd && (catalog.cameras.length === 0 || step === 3 && catalog.cameras.length === 1 && Boolean(doneCamera));

  useEffect(() => {
    showPageState(pageTitle(step === 3 ? "Camera saved" : `Add camera · ${labels[step]}`), null);
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    if (canAdd && actions && !recovering && at.name !== target)
      navigate(href(target) + (step === 3 && doneID ? `?camera=${encodeURIComponent(doneID)}` : ""), true);
  }, [canAdd, Boolean(actions), recovering, at.name, target, step, doneID]);

  useEffect(() => {
    if (step !== 1 || pending.current === null || view.busy || view.unresolved) return;
    if (view.draft?.state === "ready" && draftKey !== pending.current && !view.error) {
      pending.current = null;
      autoCheck.current = true;
      navigate(href("add_check"));
    } else if (view.error) pending.current = null;
  }, [step, view, draftKey]);

  useEffect(() => {
    if (step === 2) autoCheck.current = false;
  }, [step]);

  async function changeSource() {
    if (view.draft) {
      if (!window.confirm("Change the source and discard the draft?")) return;
      if (await actions?.cancel() === false) return;
      actions?.reset?.();
    }
    pending.current = null;
    setUsername(undefined);
    rememberMode();
    setSource(undefined);
    navigate(href("add"), true);
  }

  async function cancel() {
    if (!window.confirm("Cancel adding this camera and discard its draft?")) return;
    if (await actions?.cancel() === false) return;
    rememberMode();
    const saved = history.state?.returnTo;
    const destination = typeof saved === "string" && /^\/(?!\/)/.test(saved)
      ? match(saved.split("?")[0]!) : undefined;
    navigate(destination && !destination.name.startsWith("add") ? saved : "/live", true);
  }

  function another() {
    actions?.reset?.();
    pending.current = null;
    setSource(undefined);
    setChoice("manual");
    setUsername(undefined);
    rememberMode();
    navigate(href("add"), true);
  }

  return <main id="viewer" class="camera-page camera-body add-camera" tabIndex={-1} data-first-run={firstRun || undefined}>
    {firstRun && <div class="page-head"><img src={appMark} width={32} height={32} alt="" /> <strong>Camstream</strong></div>}
    <div class="page-head">
      <h1 class="view-title" ref={heading} tabIndex={-1}>{step === 3 ? "Camera saved" : "Add camera"}</h1>
      {canAdd && step !== 3 && <Button kind="ghost" onClick={() => void cancel()} disabled={view.busy || view.unresolved}>Cancel</Button>}
    </div>
    {canAdd === false ? <p>Adding cameras needs a camera manager. <a href="/live">Back to Live</a></p>
      : !actions ? <p role="status">{canAdd ? "Finish the open camera change before adding a camera." : "Checking camera management access…"}</p>
      : <>
        {view.error && <Callout tone="danger" role="alert">{managementMessage(view.error)}</Callout>}
        <Stepper label="Add camera steps" steps={labels.map((label, index) => ({ label, state: index < step ? "done" : index === step ? "current" : "todo" }))} />
        {!view.storageReady && !view.error && <Callout tone="danger" role="alert">{managementMessage("recovery_storage_unavailable")}</Callout>}
        {recovering ? <section aria-label="Recover camera change">
          <p role="status">{view.checkingSave ? "Checking whether your camera was saved…" : "Checking your last change…"}</p>
          {!view.busy && <div class="dialog-actions">
            <Button onClick={actions.recover}>Check again</Button>
            {view.canRetrySave && <Button onClick={actions.retrySave}>Try saving again</Button>}
            {view.canAbandon && <Button kind="danger" onClick={actions.abandon}>Discard changes</Button>}
          </div>}
        </section> : <>
        {view.duplicateCamera && actions.openSettings &&
          <Button onClick={() => actions.openSettings?.(view.duplicateCamera!)}>Open camera settings</Button>}
        {step === 0 && <Source mode={choice} onSelect={setChoice} disabled={!view.storageReady}
          onContinue={() => {
            setSource(choice);
            rememberMode(choice);
            navigate(href("add_details"));
          }} />}
        {step === 1 && <Details key={`${mode}:${view.draft?.revision ?? 0}`} mode={mode} draft={view.draft}
          disabled={Boolean(view.busy || view.unresolved || !view.storageReady)}
          onBack={() => void changeSource()}
          onImport={actions.importFiles}
          onCheck={input => {
            pending.current = draftKey;
            if (input.credentials) setUsername(input.credentials.username);
            else if (input.authentication === "anonymous") setUsername(undefined);
            actions.submit(input, mode === "tapo-c260" ? mode : undefined);
          }} />}
        {step === 2 && <Check view={view} actions={actions} mode={mode} username={username}
          autoStart={autoCheck.current} onEdit={() => navigate(href("add_details"))} />}
        {step === 3 && (doneCamera ? <Done camera={doneCamera} tapo={mode === "tapo-c260"}
          creatorOnly={doneCamera.id === saved} onAnother={another} onShortcuts={() => setHelp(true)} />
          : <p role="status">The camera was saved. Waiting for the camera list…</p>)}
        </>}
      </>}
    {help && <LazyShortcuts onClose={() => setHelp(false)} />}
  </main>;
}
