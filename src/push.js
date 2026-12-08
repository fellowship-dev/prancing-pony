// Web Push: how the inn reaches a phone whose page is closed. When a line
// mentions a name, the inn sends that name's subscribed browsers a small
// encrypted message through the browser maker's push service (RFC 8291),
// signed with a key derived from the inn key (VAPID, RFC 8292). Nothing to
// install and no new secret to set.

import { HttpError, base64url, fromBase64url, seed } from "./records.js";

const encoder = new TextEncoder();
const fromHex = (text) => new Uint8Array(text.match(/../g).map((pair) => parseInt(pair, 16)));
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};

// The inn only ever posts to the push services browsers actually use, so a
// subscription cannot be used to make the inn call an arbitrary address.
const SERVICES = ["fcm.googleapis.com", ".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com"];

// Push services ask who is sending. By default that is this project's
// address, never a person's; a host can name its own with PUSH_CONTACT.
const CONTACT = "https://github.com/fellowship-dev/prancing-pony";

// Checks what a browser handed over and returns the parts worth storing.
export function checkSubscription(subscription) {
  const bad = () => new HttpError(400, "send the browser's PushSubscription as `subscription`");
  let url, p256dh, auth;
  try {
    url = new URL(subscription.endpoint);
    p256dh = fromBase64url(String(subscription.keys.p256dh));
    auth = fromBase64url(String(subscription.keys.auth));
  } catch { throw bad(); }
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16 || url.href.length > 1000) throw bad();
  if (url.protocol !== "https:" || !SERVICES.some((host) => url.hostname === host.replace(/^\./, "") || (host.startsWith(".") && url.hostname.endsWith(host)))) {
    throw new HttpError(400, "that push service is not one the inn sends to");
  }
  return { endpoint: url.href, p256dh: base64url(p256dh), auth: base64url(auth) };
}

// The signing key is derived from the inn key, so every host of an inn signs
// as the same sender and a subscription made on one works from another.
const cache = new Map();
async function vapid(env) {
  const hexSeed = seed(env);
  if (!cache.has(hexSeed)) {
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode("vapid:" + hexSeed)));
    const signer = await crypto.subtle.importKey("pkcs8", join(fromHex("3041020100301306072a8648ce3d020106082a8648ce3d030107042730250201010420"), d), { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const jwk = await crypto.subtle.exportKey("jwk", signer);
    cache.set(hexSeed, { signer, key: base64url(join(new Uint8Array([4]), fromBase64url(jwk.x), fromBase64url(jwk.y))) });
  }
  return cache.get(hexSeed);
}

// What a page passes to pushManager.subscribe as applicationServerKey.
export const publicKey = async (env) => (await vapid(env)).key;

const hkdf = async (salt, secret, info, bytes) => new Uint8Array(await crypto.subtle.deriveBits(
  { name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]), bytes * 8));

// One message, sealed so that only the subscribed browser can read it.
export async function seal(target, text) {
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

// Sends one message. Returns "sent", "gone" (the browser unsubscribed, so
// the subscription should be forgotten) or "failed".
export async function send(env, target, payload) {
  try {
    const { signer, key } = await vapid(env);
    const part = (value) => base64url(encoder.encode(JSON.stringify(value)));
    const claims = { aud: new URL(target.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.PUSH_CONTACT || CONTACT };
    const unsigned = part({ typ: "JWT", alg: "ES256" }) + "." + part(claims);
    const token = unsigned + "." + base64url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signer, encoder.encode(unsigned)));
    const response = await fetch(target.endpoint, {
      method: "POST",
      headers: { authorization: `vapid t=${token}, k=${key}`, "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "3600", urgency: "high" },
      body: await seal(target, JSON.stringify(payload)),
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 404 || response.status === 410) return "gone";
    // The push service's answer is the first thing to read when a phone
    // stays quiet, so a refusal goes to the host's log (wrangler tail).
    if (!response.ok) console.warn(`push refused by ${new URL(target.endpoint).hostname}: ${response.status} ${(await response.text()).slice(0, 200)}`);
    return response.ok ? "sent" : "failed";
  } catch (error) {
    console.warn(`push not sent: ${error.message}`);
    return "failed";
  }
}

// The same rule the pony client uses: @name as a whole word, or @all,
// @everyone, @here.
export function mentions(body, nick) {
  const name = nick.replace(/^@/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(^|[^a-z0-9_-])@(" + name + "|all|everyone|here)(?![a-z0-9_-])", "i").test(String(body));
}
