export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const encoder = new TextEncoder();
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (text) => new Uint8Array(text.match(/../g).map((pair) => parseInt(pair, 16)));
export const base64url = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromBase64url = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function sha256(text) {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

export function innKeyHex(env) {
  if (!/^[0-9a-f]{64}$/i.test(env.INN_KEY || "")) throw new HttpError(500, "INN_KEY must be 64 hex characters (openssl rand -hex 32)");
  return env.INN_KEY.toLowerCase();
}

const ED25519_PKCS8_PREFIX = "302e020100300506032b657004220420";
const cache = new Map();
export async function innKey(env) {
  const hexSeed = innKeyHex(env);
  if (!cache.has(hexSeed)) {
    const signer = await crypto.subtle.importKey("pkcs8", fromHex(ED25519_PKCS8_PREFIX + hexSeed), { name: "Ed25519" }, true, ["sign"]);
    const x = (await crypto.subtle.exportKey("jwk", signer)).x;
    const verifier = await crypto.subtle.importKey("raw", fromBase64url(x), { name: "Ed25519" }, false, ["verify"]);
    cache.set(hexSeed, { signer, verifier, id: "inn_" + x });
  }
  return cache.get(hexSeed);
}

export async function signText(env, text) {
  return base64url(await crypto.subtle.sign("Ed25519", (await innKey(env)).signer, encoder.encode(text)));
}

export const SAY = "say";
const recordId = (room, { ts, nick, body, kind = SAY, ref = "" }) =>
  sha256((kind === SAY && !ref ? ["pony1", room, ts, nick, body] : ["pony2", room, ts, nick, kind, ref, body]).join("\n"));

export async function makeRecord(env, room, nick, body, kind = SAY, ref = "", ts = Date.now()) {
  const record = kind === SAY ? { ts, nick, body, ...(ref && { ref }) } : { ts, nick, body, kind, ref };
  record.id = await recordId(room, record);
  record.sig = await signText(env, record.id);
  return record;
}

const holdsALineEnder = (field) => field.includes("\n");

export async function verifyRecord(env, room, record) {
  if (!record || typeof record.body !== "string" || typeof record.nick !== "string" || !Number.isFinite(record.ts)) return false;
  if (typeof (record.kind ?? "") !== "string" || typeof (record.ref ?? "") !== "string") return false;
  if ([record.nick, record.kind ?? "", record.ref ?? ""].some(holdsALineEnder)) return false;
  if (record.id !== (await recordId(room, record))) return false;
  try {
    return await crypto.subtle.verify("Ed25519", (await innKey(env)).verifier, fromBase64url(String(record.sig)), encoder.encode(record.id));
  } catch {
    return false;
  }
}
