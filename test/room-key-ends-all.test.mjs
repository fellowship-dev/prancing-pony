import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";

const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };
const HALF_AN_HOUR_MS = 30 * 60 * 1000;

async function huntWithAnOrcThatHasEverything() {
  const call = serverOn(makeEnv({ ROOM_INVITES: "true" }));
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = { key, as: (await call("POST", "/api/hello", key, { name: "samwise" })).data.as };
  await call("POST", "/api/rooms", sam.key, HUNT);
  const code = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data.code;
  const orc = (await call("POST", "/api/invites/redeem", null, { code })).data;
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
  const subscription = { endpoint: "https://web.push.apple.com/orc-phone", keys: { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } };
  assert.equal((await call("POST", "/api/push/subscribe", orc.key, { as: orc.as, subscription })).status, 201);
  assert.equal((await call("POST", "/api/status", orc.key, { as: orc.as, status: "sharpening an axe" })).status < 300, true);
  const names = async () => JSON.stringify((await call("GET", "/api/names", OWNER)).data);
  const statuses = async () => JSON.stringify((await call("GET", "/api/status", OWNER)).data);
  return { call, sam, orc, subscription, names, statuses };
}

// A later holder takes the freed name and a mention of it must not reach the old device.
async function afterwards({ call, sam, orc, subscription }, t) {
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "lobby" })).status < 300, true);
  const newcomer = (await call("POST", "/api/keys", OWNER, { label: "newcomer" })).data.key;
  const hello = await call("POST", "/api/hello", newcomer, { name: orc.nick });
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { sent.push(String(url)); return new Response(null, { status: 201 }); };
  t.after(() => { globalThis.fetch = realFetch; });
  await call("POST", "/api/rooms/lobby/messages", sam.key, { as: sam.as, body: `@${orc.nick} hello` });
  await settle();
  return { hello, sent, endpoint: subscription.endpoint };
}

test("when its room is closed early, a room key's status, name and push subscription are gone and its name can be taken again", async (t) => {
  const inn = await huntWithAnOrcThatHasEverything();
  const { call, sam, orc } = inn;
  assert.match(await inn.names(), new RegExp(orc.nick), "the name is held while the room is open");
  assert.match(await inn.statuses(), /sharpening an axe/, "and so is its status");

  assert.equal((await call("POST", "/api/rooms/hunt/close", sam.key, { as: sam.as })).status < 300, true);

  assert.doesNotMatch(await inn.names(), new RegExp(orc.nick), "its name is no longer listed");
  assert.doesNotMatch(await inn.statuses(), /sharpening an axe/, "its status is gone");
  const grave = JSON.stringify((await call("GET", "/api/gravestones", OWNER)).data);
  assert.doesNotMatch(grave, new RegExp(orc.nick), "and no gravestone keeps the name from being taken");
  const { hello, sent, endpoint } = await afterwards(inn, t);
  assert.equal(hello.status < 300, true, `the name can be taken again; it answered ${hello.status}`);
  assert.equal(sent.includes(endpoint), false, "a mention of the name does not reach the old key's device");
});

test("when its time is up, a room key's status, name and push subscription are gone and its name can be taken again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const inn = await huntWithAnOrcThatHasEverything();
  const { call, orc } = inn;
  assert.match(await inn.names(), new RegExp(orc.nick));
  t.mock.timers.tick(HALF_AN_HOUR_MS);

  assert.equal((await call("GET", "/api/rooms/hunt/messages", orc.key)).status, 401, "the key is met by 401");
  assert.doesNotMatch(await inn.names(), new RegExp(orc.nick), "its name is no longer listed");
  assert.doesNotMatch(await inn.statuses(), /sharpening an axe/, "its status is gone");
  const { hello, sent, endpoint } = await afterwards(inn, t);
  assert.equal(hello.status < 300, true, `the name can be taken again; it answered ${hello.status}`);
  assert.equal(sent.includes(endpoint), false, "a mention of the name does not reach the old key's device");
});
