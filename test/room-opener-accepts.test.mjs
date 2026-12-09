import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const HUNT = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

async function inn() {
  const call = makeServer();
  const seat = async (label, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: label })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: label, tag });
    return { key, as: me.as };
  };
  const sam = await seat("sam");
  const pip = await seat("pip");
  const nob = await seat("nob", ["moderator"]);
  await call("POST", "/api/rooms", sam.key, { name: "hunt", ...HUNT });
  await call("POST", "/api/rooms", pip.key, { name: "forage", ...HUNT });
  await call("POST", "/api/rooms", OWNER, { name: "plain" });
  const at = (room, who, path, body = {}) => call("POST", `/api/rooms/${room}/contracts${path}`, who.key, { as: who.as, ...body });
  // pip does a piece of work in a room, ready to be judged
  const work = async (room, doer, proposer = doer) => {
    const n = (await at(room, proposer, "", { title: "Bring in a boar" })).data.contract;
    await at(room, nob, `/${n}/value`, { pints: 2 });
    await at(room, doer, `/${n}/claim`);
    await at(room, doer, `/${n}/proof`, { body: "a boar, see the larder" });
    return n;
  };
  return { call, sam, pip, nob, at, work };
}

test("whoever opened a bounded room accepts work done there, with no human tag", async () => {
  const { sam, at, work, pip } = await inn();
  const n = await work("hunt", pip);
  const accepted = await at("hunt", sam, `/${n}/accept`);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.state, "accepted");
  assert.equal(accepted.data.accepted_by, "sam");
});

test("whoever opened a bounded room sends work back too", async () => {
  const { sam, at, work, pip } = await inn();
  const n = await work("hunt", pip);
  const sent = await at("hunt", sam, `/${n}/reject`, { body: "it is a goat" });
  assert.equal(sent.status, 200);
  assert.notEqual(sent.data.state, "accepted");
});

test("a key that did not open the room still cannot accept or reject there", async () => {
  const { at, work, pip, nob } = await inn();
  const n = await work("hunt", nob);
  assert.equal((await at("hunt", pip, `/${n}/accept`)).status, 403);
  assert.equal((await at("hunt", pip, `/${n}/reject`, { body: "no" })).status, 403);
});

test("the opener cannot accept their own work, and being the opener only counts in the room it opened", async () => {
  const { sam, pip, at, work } = await inn();
  const mine = await work("hunt", sam);
  const refused = await at("hunt", sam, `/${mine}/accept`);
  assert.equal(refused.status, 403);
  assert.match(refused.data.error, /nobody judges their own work/);
  const elsewhere = await work("forage", pip);
  assert.equal((await at("forage", sam, `/${elsewhere}/accept`)).status, 403, "sam opened hunt, not forage");
});

test("opening a plain room gives no right to accept in it", async () => {
  const { call, sam, pip, at, work } = await inn();
  await call("POST", "/api/rooms", sam.key, { name: "mine" });
  await call("POST", "/api/tags", OWNER, { name: "nob", tag: "moderator" });
  const n = await work("mine", pip);
  assert.equal((await at("mine", sam, `/${n}/accept`)).status, 403);
});
