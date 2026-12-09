import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";

const HOSTILE = JSON.parse(readFileSync(new URL("./hostile-lines.json", import.meta.url), "utf8"));
const LINES_A_NAME_MAY_SAY_A_MINUTE = 30;
const PUSH_BODY_LIMIT = 200;
const PAYLOAD_KEYS = ["body", "nick", "room", "seq"];
const fromBase64url = (text) => new Uint8Array(Buffer.from(text, "base64url"));
const joined = (...parts) => Buffer.concat(parts.map((part) => Buffer.from(part)));

async function hkdf(salt, secret, info, bytes) {
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, material, bytes * 8));
}

// RFC 8291 from the receiving end: what the phone does with what the inn posted to its endpoint.
async function opened(sealed, { pair, publicKey, auth }) {
  const bytes = new Uint8Array(sealed);
  const salt = bytes.slice(0, 16);
  const idLength = bytes[20];
  const ours = bytes.slice(21, 21 + idLength);
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: await crypto.subtle.importKey("raw", ours, { name: "ECDH", namedCurve: "P-256" }, false, []) }, pair.privateKey, 256));
  const material = await hkdf(auth, shared, joined("WebPush: info\0", publicKey, ours), 32);
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, material, Buffer.from("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
  const iv = await hkdf(salt, material, Buffer.from("Content-Encoding: nonce\0"), 12);
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, bytes.slice(21 + idLength)));
  assert.equal(padded.at(-1), 2, "the record ends with its delimiter");
  return Buffer.from(padded.slice(0, -1)).toString("utf8");
}

test("every hostile line in the table, said with a mention, reaches the push as one JSON payload that forges no other line, title or name", async (t) => {
  const call = serverOn(makeEnv());
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const key = (await call("POST", "/api/keys", OWNER, { label: "merry" })).data.key;
  const merry = (await call("POST", "/api/hello", key, { name: "merry" })).data;

  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const subscription = { endpoint: "https://web.push.apple.com/merry-phone", keys: { p256dh: Buffer.from(publicKey).toString("base64url"), auth: Buffer.from(auth).toString("base64url") } };
  assert.equal((await call("POST", "/api/push/subscribe", key, { as: merry.as, subscription })).status, 201);

  const arrived = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { arrived.push({ url: String(url), body: init.body }); return new Response(null, { status: 201 }); };
  t.after(() => { globalThis.fetch = realFetch; });

  let said = 0;
  for (const [at, hostile] of HOSTILE.entries()) {
    const troll = (await call("POST", "/api/hello", OWNER, { name: "troll" + Math.floor(at / LINES_A_NAME_MAY_SAY_A_MINUTE) })).data;
    arrived.length = 0;
    const body = `@merry «${at}»${hostile.body.repeat(hostile.times || 1)}«${at}»`;
    const answered = await call("POST", "/api/rooms/lobby/messages", OWNER, { as: troll.as, body });
    await settle();
    if (answered.status !== 201) continue;
    said += 1;
    const what = `${hostile.kind} (${hostile.why})`;
    assert.equal(arrived.length, 1, `${what}: the mention reaches the device once`);
    assert.equal(arrived[0].url, subscription.endpoint, `${what}: and only its own endpoint`);
    const text = await opened(arrived[0].body, { pair, publicKey, auth });
    const payload = JSON.parse(text);
    assert.deepEqual(Object.keys(payload).sort(), PAYLOAD_KEYS, `${what}: the line cannot add a field of its own, such as a title`);
    assert.deepEqual([payload.room, payload.nick, payload.seq], ["lobby", troll.nick, answered.data.seq], `${what}: the payload names the room, the speaker and the line that was said, whatever the line says`);
    assert.equal(typeof payload.body, "string");
    assert.ok(payload.body.length <= PUSH_BODY_LIMIT, `${what}: the body is ${payload.body.length} characters, over the ${PUSH_BODY_LIMIT} a push carries`);
    assert.ok(payload.body.startsWith("@merry «"), `${what}: the body is the start of the line as the room kept it: ${JSON.stringify(payload.body.slice(0, 40))}`);
    assert.doesNotMatch(text, /[\u0000-\u001f]/, `${what}: the payload text is one line with no raw control character, so it forges no second line`);
  }
  assert.ok(said > HOSTILE.length / 2, `${said} of ${HOSTILE.length} hostile lines were said; the test proves nothing if the room turned most of them away`);
});
