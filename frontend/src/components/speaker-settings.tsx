import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { SpeakerDraft, SpeakerSettings } from "../services/contracts";
import { managementCode, type ManagementClient } from "../services/management-api";
import { managementMessage } from "../services/management-copy";
import { SpeakerClient } from "../services/speaker-api";
import { Button } from "../ui/button";
import { Callout } from "../ui/callout";

export interface SpeakerSettingsProps {
  camera: string;
  client: ManagementClient;
  disabled: boolean;
  onSaved(): Promise<void>;
}

const labels = {
  unconfigured: "Speaker setup is unavailable for this camera.",
  needs_check: "The speaker needs verification.",
  verified: "The speaker is verified and enabled.",
  unsupported: "This camera does not support talkback.",
  temporarily_unavailable: "The speaker is temporarily unavailable.",
};

function message(error: unknown) {
  const code = managementCode(error);
  switch (code) {
    case "camera_busy": return "The speaker is in use. Wait until talkback ends and try the check again.";
    case "conflict":
    case "catalog_revision_conflict":
    case "draft_revision_conflict":
    case "draft_expired":
    case "draft_lost":
    case "test_expired": return "The speaker setup changed or expired. Check the speaker again.";
    case "deadline_exceeded": return "The speaker check timed out. Try again.";
    case "authentication_failed": return "The camera rejected its speaker sign-in. Ask the server administrator to check it.";
    default: return managementMessage(code);
  }
}

export default function SpeakerSettingsPanel({ camera, client, disabled, onSaved }: SpeakerSettingsProps) {
  const api = useMemo(() => new SpeakerClient(camera, client), [camera, client]);
  const [settings, setSettings] = useState<SpeakerSettings>();
  const [draft, setDraft] = useState<SpeakerDraft>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<"read" | "check" | "tone" | "save" | "disable">();
  // Each operation may finish after closing the drawer or canceling its draft.
  const generation = useRef(0);
  const active = useRef(false);
  const current = useRef<SpeakerDraft | undefined>(undefined);
  const running = useRef(false);
  const saved = useRef(onSaved);
  saved.current = onSaved;

  function cancelDraft() {
    const item = current.current;
    current.current = undefined;
    if (item) void api.cancel(item).catch(() => {});
  }

  async function read() {
    const token = ++generation.current;
    running.current = true;
    setBusy("read");
    try {
      const value = await api.settings();
      if (generation.current === token) setSettings(value);
    } catch (reason) {
      if (generation.current === token) setError(message(reason));
    } finally {
      if (generation.current === token) {
        running.current = false;
        setBusy(undefined);
      }
    }
  }

  useLayoutEffect(() => {
    active.current = true;
    void read();
    return () => {
      active.current = false;
      ++generation.current;
      cancelDraft();
    };
  }, [api]);

  function cancel() {
    ++generation.current;
    cancelDraft();
    setDraft(undefined);
    setBusy(undefined);
    setError(undefined);
    running.current = false;
  }

  async function run(action: "check" | "tone" | "save" | "disable") {
    if (disabled || running.current || !settings) return;
    const token = ++generation.current;
    running.current = true;
    setBusy(action);
    setError(undefined);
    const accept = (item: SpeakerDraft) => {
      if (token !== generation.current) {
        void api.cancel(item).catch(() => {});
        return false;
      }
      current.current = item;
      setDraft(item);
      return true;
    };

    try {
      if (action === "check") {
        const item = await api.create(settings);
        if (accept(item)) accept(await api.check(item, "check"));
      } else if (action === "tone" && current.current) {
        accept(await api.check(current.current, "verify"));
      } else if (action === "disable" || (action === "save" && current.current?.tested)) {
        const value = action === "disable" ? await api.disable(settings) : await api.save(current.current!);
        if (token === generation.current) {
          current.current = undefined;
          setDraft(undefined);
          setSettings(value);
        }
        await saved.current().catch(() => {});
      }
    } catch (reason) {
      if (!active.current || token !== generation.current) return;
      const code = managementCode(reason);
      setError(message(reason));
      if (action === "check" || ["conflict", "catalog_revision_conflict", "draft_revision_conflict", "draft_lost", "draft_expired", "test_expired"].includes(code)) {
        cancelDraft();
        setDraft(undefined);
        // Keep the old controls disabled until the current revision is known.
        setSettings(undefined);
        await read();
        if (active.current) await saved.current().catch(() => {});
      } else if (action === "save" || action === "disable") {
        // Read durable state after a lost reply before allowing another change.
        const value = await api.settings().catch(() => undefined);
        if (token === generation.current) {
          setSettings(value);
          if (!value || value.revision !== settings.revision) {
            cancelDraft();
            setDraft(undefined);
          }
        }
        if (value && value.revision !== settings.revision) await saved.current().catch(() => {});
      }
    } finally {
      if (token === generation.current) {
        running.current = false;
        setBusy(undefined);
      }
    }
  }

  const available = settings?.state === "needs_check" || settings?.state === "verified";
  return <section class="drawer-section" aria-labelledby="settings-speaker">
    <h3 id="settings-speaker">Speaker</h3>
    {settings && <p role="status">{labels[settings.state]}</p>}
    {busy && <p role="status">{{ read: "Loading speaker settings…", check: "Checking the speaker…", tone: "Playing a short tone…", save: "Saving speaker settings…", disable: "Disabling the speaker…" }[busy]}</p>}
    {error && <Callout tone="warning" role="alert">{error}</Callout>}
    {!settings && !busy && <Button disabled={disabled} onClick={() => { setError(undefined); void read(); }}>Reload speaker settings</Button>}
    {available && <div class="drawer-row">
      {!draft && <>
        <Button disabled={disabled || !!busy} onClick={() => void run("check")}>{settings.enabled ? "Verify replacement setup" : "Check speaker"}</Button>
        {settings.enabled && <Button kind="danger" disabled={disabled || !!busy} onClick={() => void run("disable")}>Disable speaker</Button>}
      </>}
      {draft?.checked && !draft.tested && <Button kind="primary" disabled={disabled || !!busy} onClick={() => void run("tone")}>Play test tone</Button>}
      {draft?.tested && <Button kind="primary" disabled={disabled || !!busy} onClick={() => void run("save")}>
        {settings.enabled ? "I heard it. Save replacement" : "I heard it. Enable speaker"}
      </Button>}
      {(draft || busy === "check") && busy !== "save" && <Button onClick={cancel}>Cancel speaker setup</Button>}
    </div>}
  </section>;
}
