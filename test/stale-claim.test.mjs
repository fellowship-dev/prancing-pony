import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const MINUTE = 60_000;

async function innWithWork({ minutes, oneTaker = true, ...extra } = {}) {
  const call = makeServer(extra);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const set = await call("POST", "/api/rooms/works/taking", OWNER, { one_taker: oneTaker, ...(minutes === undefined ? {} : { claim_minutes: minutes }) });
  assert.equal(set.status, 200, "the innkeeper says how work is taken in the room");
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const n = (await at(max, "", { title: "Mend the stable door" })).data.contract;
  const contract = async () => (await call("GET", "/api/rooms/works/contracts", sam.key)).data.contracts.find((c) => c.contract === n);
  return { call, sam, pip, max, at, n, contract };
}

test("a claim with no proof that is older than the room's minutes no longer blocks another taker", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { sam, pip, at, n, contract } = await innWithWork({ minutes: 30 });
  await at(sam, `/${n}/claim`, { at: "branch sam" });
  t.mock.timers.tick(29 * MINUTE);
  assert.equal((await at(pip, `/${n}/claim`)).status, 409, "inside the limit the claim still stands");
  assert.equal((await contract()).stale, undefined, "and the list does not call it stale");
  t.mock.timers.tick(2 * MINUTE);
  assert.equal((await contract()).stale, true, "past the limit the list shows it as stale");
  assert.equal((await at(pip, `/${n}/claim`, { at: "branch pip" })).status, 200);
  const taken = await contract();
  assert.deepEqual([taken.claimed_by, taken.where, taken.stale], [["pippin"], { pippin: "branch pip" }, undefined], "the new taker holds it alone and the old place is forgotten");
});

test("a stale claim is not taken over once its proof is in", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { sam, pip, at, n, contract } = await innWithWork({ minutes: 30 });
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "done, see the door" });
  t.mock.timers.tick(31 * MINUTE);
  assert.equal((await contract()).stale, undefined);
  assert.equal((await at(pip, `/${n}/claim`)).status, 409);
});

test("in a room given no minutes a claim stands however old it is", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { sam, pip, at, n, contract } = await innWithWork();
  await at(sam, `/${n}/claim`);
  t.mock.timers.tick(7 * 24 * 60 * MINUTE);
  assert.equal((await contract()).stale, undefined);
  assert.equal((await at(pip, `/${n}/claim`)).status, 409);
});

test("minutes that are not a whole number from 0 to a week are refused and change nothing", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  for (const bad of [-5, "soon", 1.5, 7 * 24 * 60 + 1]) {
    const { call, sam, pip, at, n, contract } = await innWithWork();
    assert.equal((await call("POST", "/api/rooms/works/taking", OWNER, { one_taker: true, claim_minutes: bad })).status, 400, `"${bad}"`);
    await at(sam, `/${n}/claim`);
    t.mock.timers.tick(24 * 60 * MINUTE);
    assert.equal((await contract()).stale, undefined, `"${bad}"`);
    assert.equal((await at(pip, `/${n}/claim`)).status, 409, `"${bad}"`);
  }
});

test("where several may share a piece, a stale claim is shared with, not replaced", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { sam, pip, at, n, contract } = await innWithWork({ minutes: 30, oneTaker: false });
  await at(sam, `/${n}/claim`);
  t.mock.timers.tick(31 * MINUTE);
  assert.equal((await contract()).stale, undefined, "nothing can be taken over here, so the list calls nothing stale");
  assert.equal((await at(pip, `/${n}/claim`)).status, 200);
  assert.deepEqual((await contract()).claimed_by, ["samwise", "pippin"]);
});

test("whoever lost a stale claim can no longer prove the piece, and it is accepted for the one who took it over", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { call, sam, pip, max, at, n, contract } = await innWithWork({ minutes: 30, PINTS: "true" });
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  assert.equal((await at(max, `/${n}/value`, { pints: 4 })).status, 200);
  await at(sam, `/${n}/claim`);
  t.mock.timers.tick(31 * MINUTE);
  assert.equal((await at(pip, `/${n}/claim`)).status, 200);
  const late = await at(sam, `/${n}/proof`, { body: "done after all" });
  assert.equal(late.status, 409, "the first taker no longer holds it");
  assert.match(late.data.error, /take the contract before you prove it/);
  assert.equal((await at(pip, `/${n}/proof`, { body: "the door shuts" })).status, 200);
  assert.equal((await at(max, `/${n}/accept`)).status, 200);
  const done = await contract();
  assert.deepEqual([done.state, done.claimed_by, done.split], ["accepted", ["pippin"], { pippin: 4 }], "all of its worth goes to the one who took it over");
});

test("a proof sent back gives its taker the full time again before the claim goes stale", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { sam, pip, max, at, n, contract } = await innWithWork({ minutes: 30 });
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "done, see the door" });
  t.mock.timers.tick(45 * MINUTE);
  assert.equal((await at(max, `/${n}/reject`, { body: "it still creaks" })).status, 200);
  assert.equal((await contract()).stale, undefined, "sent back a moment ago, the claim is not stale");
  assert.equal((await at(pip, `/${n}/claim`)).status, 409, "and nobody takes it from under the one just asked to mend it");
  t.mock.timers.tick(31 * MINUTE);
  assert.equal((await contract()).stale, true, "left alone past the limit after that, it goes stale");
  assert.equal((await at(pip, `/${n}/claim`)).status, 200);
});
