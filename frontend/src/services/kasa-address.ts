export const KASA_PORT = 19443;

const unbracket = (host: string) => host.replace(/^\[|\]$/g, "");

export function splitKasaAddress(endpoint: string) {
  const at = endpoint.lastIndexOf(":");
  return {host: unbracket(endpoint.slice(0, at)), port: Number(endpoint.slice(at + 1))};
}

export function readKasaAddress(data: FormData) {
  return {host: unbracket(String(data.get("host") ?? "").trim()), port: Number(data.get("port")) || KASA_PORT};
}
