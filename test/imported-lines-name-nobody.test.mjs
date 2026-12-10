import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";

const DAY = 24 * 60 * 60 * 1000;
const at = (minutes) => Date.now() - 400 * DAY + minutes * 60000;

const OLD_TALK = [
  { key: "C1:1", ts: at(0), nick: "dora", body: "@all we meet at noon" },
  { key: "C1:2", ts: at(1), nick: "ana", body: "who has the notes?" },
  { key: "C1:3", ts: at(2), nick: "ben", body: "@ana I do", re: "C1:2" },
  { key: "C1:4", ts: at(3), nick: "dora", body: "@ben thanks, and @here too" },
  { key: "C1:5", ts: at(4), nick: "release-notes", body: "@all v1.2.0 is out", bot: true },
];

async function aSubscriptionFor(call, who) {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
  const subscription = { endpoint: `https://web.push.apple.com/${who.nick}-phone`, keys: { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } };
  assert.equal((await call("POST", "/api/push/subscribe", who.key, { as: who.as, subscription })).status, 201);
  return subscription.endpoint;
}

test("old lines brought in name nobody: no inbox finds them as missed and no push is sent, while a line said here still does both", async () => {
  const call = serverOn(makeEnv({ IMPORT: "true" }));
  await call("POST", "/api/rooms", OWNER, { name: "general" });
  const benKey = (await call("POST", "/api/keys", OWNER, { label: "ben" })).data.key;
  const ben = { key: benKey, ...(await call("POST", "/api/hello", benKey, { name: "ben" })).data };
  const benPhone = await aSubscriptionFor(call, ben);

  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { sent.push(String(url)); return new Response(null, { status: 201 }); };
  try {
    const brought = await call("POST", "/api/rooms/general/old-lines", OWNER, { source: "slack", lines: OLD_TALK });
    assert.equal(brought.status, 200, JSON.stringify(brought.data));
    assert.equal(brought.data.added, 5, "a key labelled with the name it holds counts as that person, so ben's old lines come in under ben without same_people");
    await settle();
    assert.deepEqual(sent, [], "importing @all, @here or a mention pushes nobody");

    const invitation = (await call("POST", "/api/invites", OWNER, { name: "ana" })).data;
    const ana = (await call("POST", "/api/invites/redeem", null, { code: invitation.code })).data;
    assert.equal(ana.nick, "ana");
    const inboxOf = async (who) => (await call("GET", `/api/inbox?as=${encodeURIComponent(who.as)}`, who.key)).data.messages.map((line) => line.body);
    assert.deepEqual(await inboxOf(ana), [], "a person handed their name finds no years-old mentions waiting as missed");
    assert.deepEqual(await inboxOf(ben), [], "nor does a person whose key was here before the import");

    const said = await call("POST", "/api/rooms/general/messages", ana.key, { as: ana.as, body: "@ben the inn is open" });
    assert.equal(said.status, 201);
    await settle();
    assert.deepEqual(sent, [benPhone], "a line said here still pushes");
    assert.deepEqual(await inboxOf(ben), ["@ben the inn is open"], "and still reaches the inbox");
  } finally {
    globalThis.fetch = realFetch;
  }
});
