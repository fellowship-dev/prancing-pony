import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";
import { openInn, machine, NODE_CLIENT } from "./client-helpers.mjs";

async function subscription() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { keys: { p256dh: Buffer.from(publicKey).toString("base64url"), auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url") } };
}

test("a reply to your line is pushed to you as if it named you, and a reply to someone else's line is not", async (t) => {
  const call = serverOn(makeEnv());
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label: name })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    const endpoint = `https://web.push.apple.com/${name}-phone`;
    assert.equal((await call("POST", "/api/push/subscribe", key, { as: me.as, subscription: { endpoint, ...(await subscription()) } })).status, 201);
    return { key, as: me.as, nick: me.nick, endpoint };
  };
  const [merry, pippin, sam] = [await seat("merry"), await seat("pippin"), await seat("samwise")];
  const arrived = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { arrived.push(String(url)); return new Response(null, { status: 201 }); };
  t.after(() => { globalThis.fetch = realFetch; });
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const says = async (who, body, re) => {
    t.mock.timers.tick(2 * 60 * 1000);
    arrived.length = 0;
    const said = await call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body, ...(re && { re }) });
    await settle();
    assert.equal(said.status, 201);
    return said.data;
  };

  const question = await says(merry, "who has the lantern?");
  assert.deepEqual(arrived, [], "a line that names nobody is pushed to nobody");
  const answer = await says(pippin, "not I", question.seq);
  assert.deepEqual(arrived, [merry.endpoint], "a reply to merry's line reaches merry, and only merry");
  assert.equal(answer.re_nick, "merry", "the line carries the name of the one it answers, so a client need not look it up");

  await says(sam, "nor I", question.seq);
  assert.deepEqual(arrived, [merry.endpoint], "another reply to the same line reaches merry again, and not pippin, who did not write it");

  await says(merry, "@pippin are you sure?", answer.seq);
  assert.deepEqual(arrived, [pippin.endpoint], "a reply that also names the author is pushed to them once");

  await says(merry, "answering myself", question.seq);
  assert.deepEqual(arrived, [], "a reply to your own line is not pushed to you");
});

test("through the Node client a reply to your line comes with the inbox, and a reply to someone else's does not", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t, NODE_CLIENT);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const max = await inn.asOwner("POST", "/api/hello", { name: "Max" });
  const frodo = await (await fetch(inn.url + "/api/hello", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ name: "frodo" }) })).json();
  const said = (who, body, re) => inn.asOwner("POST", "/api/rooms/common-room/messages", { as: who.as, body, ...(re && { re }) });
  const none = async () => (await fetch(inn.url + "/api/rooms/common-room/messages", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ as: frodo.as, body: "the ring is safe" }) })).json();

  const mine = await none();
  const others = await said(max, "an old map");
  assert.equal((await pony(["inbox"])).out, "", "lines that name nobody are not handed over");
  await said(max, "that is what you think", others.seq);
  assert.equal((await pony(["inbox"])).out, "", "a reply to someone else's line does not name the seat");
  await said(max, "that is what you think", mine.seq);
  assert.match((await pony(["inbox"])).out, /that is what you think/, "a reply to the seat's own line is handed over without a tag");
});
