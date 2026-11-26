import { KASA_PORT, readKasaAddress, splitKasaAddress } from "../services/kasa-address";

export function KasaAddressFields({ endpoint, disabled, onChange }: {
  endpoint?: string | undefined;
  disabled?: boolean;
  onChange?: (endpoint: string) => void;
}) {
  const saved = endpoint ? splitKasaAddress(endpoint) : undefined;
  const update = (event: { currentTarget: HTMLInputElement }) => {
    if (!onChange || !event.currentTarget.form) return;
    const { host, port } = readKasaAddress(new FormData(event.currentTarget.form));
    onChange(host ? `${host.includes(":") ? "[" + host + "]" : host}:${port}` : "");
  };
  return <>
    <label>Camera host <input name="host" required disabled={disabled} maxLength={253} placeholder="192.168.1.50"
      defaultValue={saved?.host} autoComplete="off" spellcheck={false} onInput={update} /></label>
    <details class="disclosure" open={saved && saved.port !== KASA_PORT || undefined}>
      <summary>Advanced</summary>
      <label>Port <input name="port" type="number" min={1} max={65535} defaultValue={saved?.port === KASA_PORT ? undefined : saved?.port}
        disabled={disabled} placeholder={String(KASA_PORT)} onInput={update} /></label>
    </details>
  </>;
}
