import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, worker, makeEnv, serverOn, settle } from "./inn.mjs";

const PICTURE = new Uint8Array([137, 80, 78, 71, 4, 2]);

async function anInn(extra = {}) {
  const env = makeEnv(extra);
  const kept = new Map();
  env.FILES = {
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, label, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const says = (who, room, body) => call("POST", `/api/rooms/${room}/messages`, who.key, { as: who.as, body });
  const remove = async (name) => {
    const answered = await call("POST", "/api/people/remove", max.key, { as: max.as, name });
    await settle();
    assert.deepEqual([answered.status, answered.data.removed], [200, name], `the innkeeper removes ${name}: ${JSON.stringify(answered.data)}`);
  };
  const earn = async (who, pints) => {
    assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints })).status, 201);
    const { code: contract } = (await call("POST", "/api/rooms/lobby/contracts", OWNER, { as: max.as, title: "work for " + who.nick })).data;
    const step = async (by, name, body = {}) => {
      const answered = await call("POST", `/api/rooms/lobby/contracts/${contract}/${name}`, by.key, { as: by.as, ...body });
      assert.equal(answered.status, 200, `${name} of the work for ${who.nick}: ${JSON.stringify(answered.data)}`);
    };
    await step(max, "value", { pints });
    await step(who, "claim");
    await step(who, "proof", { body: "done, see the yard" });
    await step(max, "accept");
  };
  const tally = async () => {
    const { balances } = (await call("GET", "/api/pints", OWNER)).data;
    return { samwise: balances.samwise ?? 0, pippin: balances.pippin ?? 0 };
  };
  const leave = async (who, room, name = "map.png") => {
    const sent = await worker.fetch(new Request("https://pony.test/api/files?name=" + name + "&room=" + encodeURIComponent(room), { method: "POST", body: PICTURE, headers: { "content-type": "image/png", authorization: "Bearer " + who.key } }), env);
    return { status: sent.status, ...(await sent.json()) };
  };
  const open = (url, who) => worker.fetch(new Request(url, { headers: { authorization: "Bearer " + who.key } }), env);
  return { env, call, says, remove, earn, tally, leave, open, max, sam: await seat("sam", "samwise"), pip: await seat("pip", "pippin") };
}

test("nothing more is paid to someone removed: a gift of pints to their name and a pint reaction on a line they said earlier leave their tally and the giver's as they were", async () => {
  const { call, says, remove, earn, tally, sam, pip } = await anInn({ PINTS: "true", PINT_REACTION: "🍺" });
  await earn(pip, 2);
  const line = (await says(sam, "lobby", "I fixed the stable door")).data.seq;
  assert.equal(typeof line, "number", "the line is said before the removal");
  assert.deepEqual(await tally(), { samwise: 0, pippin: 2 });

  await remove("samwise");
  const gift = await call("POST", "/api/pints/give", pip.key, { as: pip.as, to: "samwise", pints: 1 });
  const afterTheGift = await tally();
  const beer = await call("POST", "/api/rooms/lobby/reactions", pip.key, { as: pip.as, to: line, emoji: "🍺" });
  const afterTheBeer = await tally();
  assert.deepEqual(
    { afterTheGift, afterTheBeer },
    { afterTheGift: { samwise: 0, pippin: 2 }, afterTheBeer: { samwise: 0, pippin: 2 } },
    `a removed key is paid nothing more and the giver keeps the pint: the gift was answered ${gift.status} ${JSON.stringify(gift.data)} and the beer ${beer.status} ${JSON.stringify(beer.data)}`,
  );
});

test("an invitation made by someone who is then removed lets nobody in", async () => {
  const { call, remove, sam } = await anInn({ ROOM_INVITES: "true" });
  assert.equal((await call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" })).status, 201);
  const invitation = await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc", uses: 2 });
  assert.equal(invitation.status, 201, `whoever opened a bounded room makes an invitation to it: ${JSON.stringify(invitation.data)}`);
  const { code } = invitation.data;
  const first = await call("POST", "/api/invites/redeem", null, { code });
  assert.deepEqual([first.status, first.data.nick], [201, "orc-1"], "the invitation lets someone in while its maker's key stands");

  await remove("samwise");
  assert.equal((await call("GET", "/api/rooms", sam.key)).status, 401, "the removed key is refused");
  const second = await call("POST", "/api/invites/redeem", null, { code });
  assert.equal(second.status, 410, `the use left on an invitation its removed maker still holds is refused, or they walk back in as ${JSON.stringify(second.data && second.data.nick)}`);
  assert.equal(second.data.key, undefined, "and it hands out no key");
});

test("a file is answered so that a browser asks the inn again before showing it, and a removed key is not shown a copy kept from before", async () => {
  const { remove, leave, open, sam } = await anInn();
  const left = await leave(sam, "lobby");
  assert.equal(left.status, 201, JSON.stringify(left));
  const served = await open(left.url, sam);
  assert.equal(served.status, 200, "the key opens the file before it is removed");
  const kept = served.headers.get("cache-control");

  await remove("samwise");
  assert.equal((await open(left.url, sam)).status, 401, "asked again, the inn refuses the removed key");
  assert.match(kept, /\bno-(cache|store)\b/, `the answer the browser kept must make it ask again, and it said: ${kept}`);
  assert.doesNotMatch(kept, /immutable/, `and must not say the file never changes: ${kept}`);
});
