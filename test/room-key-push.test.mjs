import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";

const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

test("a key that came with a room is pushed a mention from that room and from no other", async () => {
  const call = serverOn(makeEnv({ ROOM_INVITES: "true" }));
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = { key, as: (await call("POST", "/api/hello", key, { name: "samwise" })).data.as };
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", sam.key, HUNT);
  const invitation = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data;
  const orc = (await call("POST", "/api/invites/redeem", null, { code: invitation.code })).data;
  assert.deepEqual([orc.nick, orc.only], ["orc-1", "hunt"]);

  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
  const subscription = { endpoint: "https://web.push.apple.com/orc-phone", keys: { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } };
  assert.equal((await call("POST", "/api/push/subscribe", orc.key, { as: orc.as, subscription })).status, 201);

  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { sent.push(String(url)); return new Response(null, { status: 201 }); };
  try {
    assert.equal((await call("POST", "/api/rooms/hunt/messages", sam.key, { as: sam.as, body: "@orc-1 the boar went north" })).status, 201);
    await settle();
    assert.deepEqual(sent, [subscription.endpoint], "a mention in its own room reaches it");
    sent.length = 0;
    assert.equal((await call("GET", "/api/rooms/lobby/messages", orc.key)).status, 404, "it cannot read the lobby");
    assert.equal((await call("POST", "/api/rooms/lobby/messages", sam.key, { as: sam.as, body: "@orc-1 the innkeeper's cellar key is under the third barrel" })).status, 201);
    await settle();
    assert.deepEqual(sent, [], "so no line said in the lobby is sent to its device: a push carries the first 200 characters of the line");
  } finally {
    globalThis.fetch = realFetch;
  }
});
