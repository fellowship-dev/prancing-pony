import { HttpError, base64url, fromBase64url, innKeyHex } from "./records.ts";
import type { InnEnv } from "./records.ts";

export type PushTarget = { endpoint: string; p256dh: string; auth: string };
export type PushEnv = InnEnv & { PUSH_CONTACT?: string };
export type PushOutcome = "sent" | "gone" | "failed";
type BrowserSubscription = { endpoint?: string; keys?: { p256dh?: string; auth?: string } };

const encoder = new TextEncoder();
const fromHex = (text: string): Uint8Array => new Uint8Array(text.match(/../g).map((pair) => parseInt(pair, 16)));
const join = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};

const ALLOWED_PUSH_SERVICE_HOSTS = ["fcm.googleapis.com", ".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com"];

const DEFAULT_VAPID_SUBJECT = "https://github.com/fellowship-dev/prancing-pony";

export function checkSubscription(subscription: BrowserSubscription): PushTarget {
  const bad = () => new HttpError(400, "send the browser's PushSubscription as `subscription`");
  let url: URL, p256dh: Uint8Array, auth: Uint8Array;
  try {
    url = new URL(subscription.endpoint);
    p256dh = fromBase64url(String(subscription.keys.p256dh));
    auth = fromBase64url(String(subscription.keys.auth));
  } catch { throw bad(); }
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16 || url.href.length > 1000) throw bad();
  if (url.protocol !== "https:" || !ALLOWED_PUSH_SERVICE_HOSTS.some((host) => url.hostname === host.replace(/^\./, "") || (host.startsWith(".") && url.hostname.endsWith(host)))) {
    throw new HttpError(400, "that push service is not one the inn sends to");
  }
  return { endpoint: url.href, p256dh: base64url(p256dh), auth: base64url(auth) };
}

const cache = new Map<string, { signer: CryptoKey; key: string }>();
async function vapidKeyFromInnKey(env: InnEnv): Promise<{ signer: CryptoKey; key: string }> {
  const hexSeed = innKeyHex(env);
  if (!cache.has(hexSeed)) {
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode("vapid:" + hexSeed)));
    const signer = await crypto.subtle.importKey("pkcs8", join(fromHex("3041020100301306072a8648ce3d020106082a8648ce3d030107042730250201010420"), d), { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const jwk = await crypto.subtle.exportKey("jwk", signer);
    cache.set(hexSeed, { signer, key: base64url(join(new Uint8Array([4]), fromBase64url(jwk.x), fromBase64url(jwk.y))) });
  }
  return cache.get(hexSeed);
}

export const applicationServerKey = async (env: InnEnv): Promise<string> => (await vapidKeyFromInnKey(env)).key;

const hkdf = async (salt: Uint8Array, secret: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.deriveBits(
  { name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]), bytes * 8));

export async function sealRfc8291(target: PushTarget, text: string): Promise<Uint8Array> {
  const theirs = fromBase64url(target.p256dh);
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const ours = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: await crypto.subtle.importKey("raw", theirs, { name: "ECDH", namedCurve: "P-256" }, false, []) }, pair.privateKey, 256));
  const material = await hkdf(fromBase64url(target.auth), shared, join(encoder.encode("WebPush: info\0"), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, material, encoder.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, material, encoder.encode("Content-Encoding: nonce\0"), 12);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, join(encoder.encode(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, sealed);
}

export async function send(env: PushEnv, target: PushTarget, payload: unknown): Promise<PushOutcome> {
  try {
    const { signer, key } = await vapidKeyFromInnKey(env);
    const part = (value: unknown): string => base64url(encoder.encode(JSON.stringify(value)));
    const claims = { aud: new URL(target.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.PUSH_CONTACT || DEFAULT_VAPID_SUBJECT };
    const unsigned = part({ typ: "JWT", alg: "ES256" }) + "." + part(claims);
    const token = unsigned + "." + base64url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer, encoder.encode(unsigned)));
    const response = await fetch(target.endpoint, {
      method: "POST",
      headers: { authorization: `vapid t=${token}, k=${key}`, "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "3600", urgency: "high" },
      body: await sealRfc8291(target, JSON.stringify(payload)),
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 404 || response.status === 410) return "gone";
    if (!response.ok) console.warn(`push refused by ${new URL(target.endpoint).hostname}: ${response.status} ${(await response.text()).slice(0, 200)}`);
    return response.ok ? "sent" : "failed";
  } catch (error) {
    console.warn(`push not sent: ${error.message}`);
    return "failed";
  }
}

export function mentions(body: unknown, nick: string, { everyone = true }: { everyone?: boolean } = {}): boolean {
  const name = nick.replace(/^@/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(^|[^a-z0-9_-])@(" + name + (everyone ? "|all|everyone|here" : "") + ")(?![a-z0-9_-])", "i").test(String(body));
}
