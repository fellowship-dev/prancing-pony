import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";
import { mentions } from "../src/push.js";

const ENDPOINT = "https://web.push.apple.com/watcher-phone";

async function innWithAWatcher(settings) {
  const call = serverOn(makeEnv(settings));
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, as: (await call("POST", "/api/hello", key, { name })).data.as };
  };
  const [watcher, plain, mod] = [await seat("w", "watcher"), await seat("p", "plain"), await seat("m", "modo")];
  assert.equal((await call("POST", "/api/tags", OWNER, { name: mod.as, tag: "moderator" })).data.granted, true);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
  const subscription = { endpoint: ENDPOINT, keys: { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } };
  assert.equal((await call("POST", "/api/push/subscribe", watcher.key, { as: watcher.as, subscription })).status, 201);
  const owner = { key: OWNER, as: (await call("POST", "/api/hello", OWNER, { name: "max" })).data.as };
  return { call, plain, mod, owner };
}

async function pushedBy(call, who, body) {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { sent.push(String(url)); return new Response(null, { status: 201 }); };
  try {
    const said = await call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body });
    assert.equal(said.status, 201);
    await settle();
  } finally {
    globalThis.fetch = realFetch;
  }
  return sent;
}

test("the mention rule leaves @all out when asked, and still reads a name", () => {
  assert.equal(mentions("@all up", "watcher"), true);
  assert.equal(mentions("@all up", "watcher", { everyone: false }), false);
  assert.equal(mentions("@everyone @here", "watcher", { everyone: false }), false);
  assert.equal(mentions("@watcher up", "watcher", { everyone: false }), true);
});

test("with ALL_BY_TAG on, @all notifies only when a moderator or the innkeeper says it", async () => {
  const { call, plain, mod, owner } = await innWithAWatcher({ ALL_BY_TAG: "true" });
  assert.deepEqual(await pushedBy(call, plain, "@all supper"), [], "a key with no standing is not heard by everyone");
  assert.deepEqual(await pushedBy(call, plain, "@here @everyone"), []);
  assert.deepEqual(await pushedBy(call, plain, "@watcher supper"), [ENDPOINT], "its own name still reaches the one it names");
  assert.deepEqual(await pushedBy(call, mod, "@all supper"), [ENDPOINT], "a moderator is heard by everyone");
  assert.deepEqual(await pushedBy(call, owner,"@everyone supper"), [ENDPOINT], "so is the innkeeper");
});

test("with ALL_BY_TAG off or anything but true, anyone's @all notifies as before", async () => {
  for (const settings of [{}, { ALL_BY_TAG: "false" }, { ALL_BY_TAG: "yes" }]) {
    const { call, plain } = await innWithAWatcher(settings);
    assert.deepEqual(await pushedBy(call, plain, "@all supper"), [ENDPOINT], JSON.stringify(settings));
  }
});
