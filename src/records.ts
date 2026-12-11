export type UnsignedRecord = {
  ts: number;
  nick: string;
  body: string;
  kind?: string;
  ref?: string;
};

export type PonyRecord = UnsignedRecord & { id: string; sig: string };

export type Bytes = Uint8Array<ArrayBuffer>;

type InnKeys ={ signer: CryptoKey; verifier: CryptoKey; id: string };

export type Refused = { reason?: string; name?: string };

export class HttpError extends Error {
  status: number;
  refused: Refused;
  constructor(status: number, message: string, refused: Refused = {}) {
    super(message);
    this.status = status;
    this.refused = refused;
  }
}

const FAULT_MARK = "pony-fault";
const onOneLine = (text: unknown, most: number): string => String(text).replace(/\s+/g, " ").trim().slice(0, most);

const OLD_WAIT_MARK = "pony-old-wait";
const logOneLine = (...words: string[]): void => console.error(words.filter(Boolean).join(" "));

export function logFault(error: unknown, method: string, door: string = ""): void {
  if (error instanceof HttpError) return;
  const { name, message } = error instanceof Error ? error : { name: typeof error, message: String(error) };
  logOneLine(FAULT_MARK, onOneLine(method, 16), door, onOneLine(name, 60), onOneLine(message, 300));
}

export function logOldWait(room: string, seconds: number): void {
  logOneLine(OLD_WAIT_MARK, onOneLine(room, 80), String(seconds));
}

const encoder = new TextEncoder();
const hex = (buffer: ArrayBuffer): string => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (text: string): Bytes => new Uint8Array(text.match(/../g).map((pair) => parseInt(pair, 16)));
export const base64url = (buffer: ArrayBuffer | Uint8Array): string => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromBase64url = (text: string): Bytes => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function sha256(text: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

export function innKeyHex(env: Pick<Env, "INN_KEY">): string {
  if (!/^[0-9a-f]{64}$/i.test(env.INN_KEY || "")) throw new HttpError(500, "INN_KEY must be 64 hex characters (openssl rand -hex 32)");
  return env.INN_KEY.toLowerCase();
}

const ED25519_PKCS8_PREFIX = "302e020100300506032b657004220420";
const cache = new Map<string, InnKeys>();
export async function innKey(env: Pick<Env, "INN_KEY">): Promise<InnKeys> {
  const hexSeed = innKeyHex(env);
  if (!cache.has(hexSeed)) {
    const signer = await crypto.subtle.importKey("pkcs8", fromHex(ED25519_PKCS8_PREFIX + hexSeed), { name: "Ed25519" }, true, ["sign"]);
    const x = (await crypto.subtle.exportKey("jwk", signer)).x;
    const verifier = await crypto.subtle.importKey("raw", fromBase64url(x), { name: "Ed25519" }, false, ["verify"]);
    cache.set(hexSeed, { signer, verifier, id: "inn_" + x });
  }
  return cache.get(hexSeed);
}

export async function signText(env: Pick<Env, "INN_KEY">, text: string): Promise<string> {
  return base64url(await crypto.subtle.sign("Ed25519", (await innKey(env)).signer, encoder.encode(text)));
}

export const SAY = "say";
export const HOOK_LINE = "hook";
const recordId = (room: string, { ts, nick, body, kind = SAY, ref = "" }: UnsignedRecord): Promise<string> =>
  sha256((kind === SAY && !ref ? ["pony1", room, ts, nick, body] : ["pony2", room, ts, nick, kind, ref, body]).join("\n"));

export async function makeRecord(env: Pick<Env, "INN_KEY">, room: string, nick: string, body: string, kind: string = SAY, ref: string = "", ts: number = Date.now()): Promise<PonyRecord> {
  const unsigned: UnsignedRecord = kind === SAY ? { ts, nick, body, ...(ref ? { ref } : {}) } : { ts, nick, body, kind, ref };
  const id = await recordId(room, unsigned);
  return { ...unsigned, id, sig: await signText(env, id) };
}

const holdsALineEnder = (field: string): boolean => field.includes("\n");

export async function verifyRecord(env: Pick<Env, "INN_KEY">, room: string, record: Partial<PonyRecord> | null | undefined): Promise<boolean> {
  if (!record || typeof record.body !== "string" || typeof record.nick !== "string" || !Number.isFinite(record.ts)) return false;
  if (typeof (record.kind ?? "") !== "string" || typeof (record.ref ?? "") !== "string") return false;
  if ([record.nick, record.kind ?? "", record.ref ?? ""].some(holdsALineEnder)) return false;
  if (record.id !== (await recordId(room, record as UnsignedRecord))) return false;
  try {
    return await crypto.subtle.verify("Ed25519", (await innKey(env)).verifier, fromBase64url(String(record.sig)), encoder.encode(record.id));
  } catch {
    return false;
  }
}
