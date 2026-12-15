export interface Door {
  readonly base: string;
  readonly key: string;
}

export interface Pins {
  get(name: string): string | null;
  set(name: string, value: string): void;
}

export interface Manifest {
  inn: string;
  checked?: boolean;
  [field: string]: unknown;
}

interface Info {
  manifest: string;
  signature: string;
  main_room?: unknown;
  tint?: unknown;
  logo?: unknown;
  artifact_address?: unknown;
}

export const TINTS = ["hall", "dusk", "moss", "plum", "ember"] as const;
export type Tint = (typeof TINTS)[number];
export const tintOf = (asked: unknown): Tint => TINTS.find((one) => one === asked) || "hall";

export async function answered<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || "The inn answered " + response.status), { status: response.status, reason: data.reason });
  return data;
}

export async function apiAt<T>(one: Door, method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (one.key) headers.authorization = "Bearer " + one.key;
  return answered<T>(await fetch(one.base + path, { method, headers, body: body ? JSON.stringify(body) : null }));
}

export async function agentConnectorAt(origin: string): Promise<string | null> {
  const endpoint = origin + "/mcp";
  try {
    const response = await fetch(origin + "/.well-known/oauth-protected-resource/mcp", {
      credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (data?.resource !== endpoint || !Array.isArray(data.authorization_servers)
      || data.authorization_servers.length !== 1 || data.authorization_servers[0] !== origin
      || !Array.isArray(data.scopes_supported) || !data.scopes_supported.includes("inn")) return null;
    return endpoint;
  } catch { return null; }
}

export async function handAt<T>(one: Door, path: string, bytes: BodyInit, type?: string, method = "POST"): Promise<T> {
  const headers: Record<string, string> = { "content-type": type || "application/octet-stream" };
  if (one.key) headers.authorization = "Bearer " + one.key;
  return answered<T>(await fetch(one.base + path, { method, headers, body: bytes }));
}

export const fromBase64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function meetInnAt(base: string, pins: Pins): Promise<Manifest> {
  let info: Info;
  try { info = await (await fetch(base + "/api/info")).json(); } catch { throw new Error("Could not reach an inn at " + (base || location.origin)); }
  const manifest: Manifest = JSON.parse(info.manifest);
  let checked: boolean | null = false;
  try {
    const publicKey = await crypto.subtle.importKey("raw", fromBase64url(manifest.inn.slice(4)), { name: "Ed25519" }, false, ["verify"]);
    checked = await crypto.subtle.verify("Ed25519", publicKey, fromBase64url(info.signature), new TextEncoder().encode(info.manifest));
  } catch { checked = null; }
  if (checked === false) throw new Error("This address does not hold the key of the inn it claims to be.");
  const pin = "inn." + (base || location.origin);
  const known = pins.get(pin);
  if (known && known !== manifest.inn && !confirm("This address used to be a different inn. Continue?")) throw new Error("Stopped: the inn at this address changed.");
  pins.set(pin, manifest.inn);
  manifest.checked = checked === true;
  manifest.main_room = typeof info.main_room === "string" ? info.main_room : null;
  manifest.tint = tintOf(info.tint);
  manifest.logo = typeof info.logo === "string" ? info.logo : null;
  manifest.artifact_address = typeof info.artifact_address === "string" ? info.artifact_address : null;
  return manifest;
}
