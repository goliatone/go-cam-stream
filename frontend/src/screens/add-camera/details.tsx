import { useState } from "preact/hooks";
import type { ManagementMode } from "../../services/management-view";
import type { DraftInput, DraftReview } from "../../services/contracts";
import { draftWarnings } from "../../services/management-copy";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/choice";
import { Field } from "../../ui/field";
import { columnsStyle, panelStyle } from "../../ui/page-layout";
import { sourceNames } from "./source";

const localAddress = /^rtsps?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i;
const networkAddress = /^rtsps?:\/\/[^\s/@]+(\/\S*)?$/i;

function tapoEndpoint(host: string, quality: string) {
  const address = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  try {
    const url = new URL(`rtsp://${address}/${quality}`);
    if (host && !/[\s/@?#\\%]/.test(host) && url.hostname && !url.port && url.pathname === `/${quality}`)
      return url.href;
  } catch {}
}

function decoded(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

export function Details({ mode, draft, disabled, onCheck, onImport, onBack }: {
  mode: ManagementMode;
  draft?: DraftReview | undefined;
  disabled: boolean;
  onCheck(input: DraftInput): void;
  onImport(yaml: File, env?: File): void;
  onBack(): void;
}) {
  const tapo = mode === "tapo-c260";
  const importing = mode === "import" && !draft;
  const [endpoint, setEndpoint] = useState(draft?.endpoint ?? "");
  const [signIn, setSignIn] = useState(tapo || mode === "import" || draft?.authentication === "credentials");
  const [pasted, setPasted] = useState<{ username: string; password: string }>();
  const [files, setFiles] = useState<{ yaml?: File; env?: File }>({});
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);

  function address(value: string) {
    setError("");
    try {
      const url = new URL(value.trim());
      if (["rtsp:", "rtsps:"].includes(url.protocol) && (url.username || url.password)) {
        setPasted({ username: decoded(url.username), password: decoded(url.password) });
        setSignIn(true);
        url.username = "";
        url.password = "";
        setEndpoint(url.href);
        return;
      }
    } catch {}
    setEndpoint(value);
  }

  function take(chosen: FileList | null) {
    const next = { ...files };
    for (const file of Array.from(chosen ?? [])) {
      if (/\.ya?ml$/i.test(file.name) && file.size <= 32768) next.yaml = file;
      else if (/\.env$/i.test(file.name) && file.size <= 8192) next.env = file;
      else {
        setError("Choose an exported .yaml up to 32 KB or .env up to 8 KB.");
        return;
      }
    }
    setFiles(next);
    setError("");
  }

  const importForm = importing ? <>
    <Field label="Exported connection files" hint="Choose the .yaml file and, if available, the private .env file.">
      <input type="file" multiple accept=".yaml,.yml,.env" onChange={event => take(event.currentTarget.files)} />
    </Field>
    <div class={over ? "drop-zone over" : "drop-zone"}
      onDragOver={event => { event.preventDefault(); if (!disabled) setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={event => { event.preventDefault(); setOver(false); if (!disabled) take(event.dataTransfer?.files ?? null); }}>
      {[files.yaml?.name, files.env?.name].filter(Boolean).join(", ") || "Drop the exported files here"}
    </div>
    <p class="hint">{draftWarnings.imported_grants_ignored}</p>
    <details class="disclosure"><summary>Where do I find these?</summary><p>In the Mac app, choose Connection Details → Export Connection Files → Show Files in Finder. Keep the camera running for the check.</p></details>
  </> : null;

  return <div class="camera-body" style={columnsStyle}><form class="camera-body" style={panelStyle} onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (importing) {
      if (!files.yaml) { setError("Add the exported .yaml file."); return; }
      onImport(files.yaml, files.env);
      setFiles({});
      return;
    }
    const quality = data.get("quality") === "stream2" ? "stream2" : "stream1";
    const target = tapo ? tapoEndpoint(String(data.get("host") ?? "").trim(), quality) : endpoint.trim();
    if (!target || !networkAddress.test(target)) {
      setError(tapo ? "Enter the camera’s IP address or hostname." : "Enter an RTSP address such as rtsp://host:port/path.");
      return;
    }
    const username = String(data.get("username") ?? "");
    const password = String(data.get("password") ?? "");
    if (signIn && Boolean(username) !== Boolean(password)) {
      setError("Enter both sign-in fields, or leave both blank to keep the saved sign-in.");
      return;
    }
    onCheck({
      name: String(data.get("name") ?? draft?.name ?? ""),
      endpoint: target,
      authentication: signIn ? "credentials" : "anonymous",
      ...(signIn && username && password ? { credentials: { username, password } } : {}),
    });
  }}>
    <div class="page-head"><h2>{sourceNames[mode]}</h2><Button kind="ghost" disabled={disabled} onClick={onBack}>Change source</Button></div>
    <fieldset disabled={disabled}>
      {importForm ?? <>
        <Field label="Camera name"><input name="name" required maxLength={120} defaultValue={draft?.name ?? ""} readOnly={mode === "import"} /></Field>
        {tapo ? <>
          <Field label="Camera IP address or hostname" mono>
            <input name="host" required maxLength={253} defaultValue={draft ? new URL(draft.endpoint).hostname : ""} autoComplete="off" spellcheck={false} />
          </Field>
          <Field label="Stream quality">
            <select name="quality">
              <option value="stream1">High quality</option>
              <option value="stream2" selected={draft?.endpoint.endsWith("/stream2")}>Standard quality</option>
            </select>
          </Field>
        </> : <Field label="RTSP address" mono hint={localAddress.test(endpoint) ? draftWarnings.server_relative_localhost : "Enter an address the Camstream server can reach."}>
          <input name="endpoint" required maxLength={2048} value={endpoint} autoComplete="off" spellcheck={false} onInput={event => address(event.currentTarget.value)} />
        </Field>}
        {mode === "manual" && <Checkbox look="switch" label="Requires sign-in" checked={signIn}
          onChange={event => { setPasted(undefined); setSignIn(event.currentTarget.checked); }} />}
        {signIn && <div key={pasted ? "pasted" : "entered"} class="camera-body">
          <Field label={tapo ? "Camera Account username" : "Username"}>
            <input name="username" required={!draft?.credentials_present} maxLength={1024} autoComplete="off" defaultValue={pasted?.username} />
          </Field>
          <Field label={tapo ? "Camera Account password" : "Password"} hint={draft?.credentials_present ? "Leave both fields blank to keep the saved sign-in." : undefined}>
            <input name="password" type="password" required={!draft?.credentials_present} maxLength={4096} autoComplete="new-password" defaultValue={pasted?.password} />
          </Field>
        </div>}
      </>}
      {error && <p class="hint error" role="alert">{error}</p>}
      <Button kind="primary" type="submit">{importing ? "Read connection files" : "Check connection"}</Button>
    </fieldset>
  </form><aside class="camera-body" style={panelStyle}>
      <h3>What the check tests</h3>
      <ul><li>Reaching the camera</li><li>Receiving video</li><li>Playing in this browser</li></ul>
      {tapo && <p>In the Tapo app, open Device Settings → Advanced Settings → Camera Account. Use that local account for this camera.</p>}
  </aside></div>;
}
