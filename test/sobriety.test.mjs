import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";
import { sobrietyOf } from "../src/directory.js";

const HOUR = 60 * 60 * 1000;

async function drinkingInn(extra = { PINTS: "true", SOBER_EVERY_HOURS: "6" }) {
  const env = makeEnv(extra);
  const call = serverOn(env);
  const directory = env.DIRECTORY.get("directory");
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as, nick: me.nick, label };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  await call("POST", "/api/pints/brew", OWNER, { pints: 50 });
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const pay = async (who, pints, title = "work for " + who.nick) => {
    const n = (await at(max, "", { title })).data.contract;
    await at(max, `/${n}/value`, { pints });
    await at(who, `/${n}/claim`);
    await at(who, `/${n}/proof`, { body: "done" });
    await at(max, `/${n}/accept`);
    return n;
  };
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  const start = Date.now();
  const sobriety = sobrietyOf(env);
  const ring = (hoursLater) => directory.soberUp({ now: start + hoursLater * HOUR, ...sobriety });
  ring(0);
  return { env, call, directory, max, butterbur, sam, pip, at, pay, tally, ring };
}

test("the pack is off unless the inn sets how often to sober up, and needs pints", () => {
  assert.equal(sobrietyOf({ PINTS: "true" }), null);
  assert.equal(sobrietyOf({ SOBER_EVERY_HOURS: "6" }), null);
  assert.equal(sobrietyOf({ PINTS: "true", SOBER_EVERY_HOURS: "never" }), null);
  assert.deepEqual(sobrietyOf({ PINTS: "true", SOBER_EVERY_HOURS: "6" }), { everyMs: 6 * HOUR, graveAfterMs: 24 * HOUR });
  assert.deepEqual(sobrietyOf({ PINTS: "true", SOBER_EVERY_HOURS: "0.5", GRAVE_AFTER_HOURS: "2" }), { everyMs: HOUR / 2, graveAfterMs: 2 * HOUR });
});

test("everyone holding pints loses one each round, back to the cellar", async () => {
  const { pay, tally, ring, sam, pip } = await drinkingInn();
  await pay(sam, 3);
  await pay(pip, 1);
  assert.deepEqual(await tally(), { unit: "pints", cellar: 46, set_aside: 0, balances: { samwise: 3, pippin: 1 } });
  assert.deepEqual(ring(5), { sobered: [], buried: [] }, "not yet time");
  assert.deepEqual(ring(6), { sobered: ["sam", "pip"], buried: [] });
  assert.deepEqual(await tally(), { unit: "pints", cellar: 48, set_aside: 0, balances: { samwise: 2 } }, "sobering makes no pints vanish: they return to the cellar");
  assert.deepEqual(ring(19).sobered, ["sam"], "missed rounds are caught up: two more by hour 18");
  assert.equal((await tally()).balances.samwise, undefined);
});

test("the innkeeper does not sober up, and nobody does while their proven work waits to be judged", async () => {
  const { at, max, pay, tally, ring, sam, pip, butterbur } = await drinkingInn();
  await pay(sam, 2);
  await pay(pip, 2);
  const n = (await at(butterbur, "", { title: "Mend the stable door" })).data.contract;
  await at(max, `/${n}/value`, { pints: 4 });
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "new hinges" });
  ring(6);
  assert.deepEqual((await tally()).balances, { samwise: 2, pippin: 1 }, "waiting on a judge is not idleness");
  await at(butterbur, `/${n}/reject`, { body: "it still creaks" });
  ring(12);
  assert.deepEqual((await tally()).balances, { samwise: 1 }, "sent back, the clock runs again");
});

test("a key that sobers to nothing is buried after the grace time unless it earns or is given a pint", async () => {
  const { call, pay, tally, ring, sam, pip, butterbur } = await drinkingInn();
  await pay(sam, 1);
  await pay(pip, 1);
  await pay(butterbur, 1);
  const frodoKey = (await call("POST", "/api/keys", OWNER, { label: "frodo" })).data.key;
  await call("POST", "/api/hello", frodoKey, { name: "frodo" });
  ring(6);
  assert.deepEqual((await tally()).balances, {}, "all three are sober now");
  for (const hour of [12, 18, 24]) ring(hour);
  assert.deepEqual(ring(29).buried, [], "not yet a day since they sobered up");

  await pay(pip, 1, "one more job for pippin");
  assert.deepEqual(ring(30).buried, ["sam", "barliman"], "pippin earned a pint in time; frodo never held one; a person is buried like anyone else");
  assert.equal((await call("GET", "/api/rooms", sam.key)).status, 401, "a buried key no longer opens the door");
  assert.equal((await call("GET", "/api/rooms", butterbur.key)).status, 401);
  assert.equal((await call("GET", "/api/rooms", frodoKey)).status, 200);
  const stones = (await call("GET", "/api/gravestones", pip.key)).data.gravestones;
  assert.deepEqual(stones.map((stone) => stone.nick), ["butterbur", "samwise"]);

  const impostorKey = (await call("POST", "/api/keys", OWNER, { label: "impostor" })).data.key;
  assert.equal((await call("POST", "/api/hello", impostorKey, { name: "samwise" })).status, 409, "a name on a gravestone is never used again");
  assert.equal((await call("POST", "/api/rooms/works/messages", impostorKey, { as: sam.as, body: "from beyond" })).status, 403, "and its old as value opens nothing");
});

test("proving work nobody has valued does not stop the clock", async () => {
  const { at, pay, tally, ring, sam } = await drinkingInn();
  await pay(sam, 2);
  const own = (await at(sam, "", { title: "Admire the view" })).data.contract;
  await at(sam, `/${own}/claim`);
  await at(sam, `/${own}/proof`, { body: "admired" });
  ring(6);
  assert.deepEqual((await tally()).balances, { samwise: 1 });
});

test("giving away the last pint counts as going sober", async () => {
  const { call, pay, ring, sam, pip } = await drinkingInn();
  await pay(sam, 1);
  await pay(pip, 2);
  assert.equal((await call("POST", "/api/pints/give", sam.key, { as: sam.as, to: "pippin", pints: 1 })).status, 201);
  for (const hour of [6, 12, 18, 24]) ring(hour);
  assert.deepEqual(ring(25).buried, ["sam"], "a day after the gift, with nothing earned since");
});

test("a clock that stopped starts again from now and buries nobody for the time it missed", async () => {
  const { pay, tally, ring, sam } = await drinkingInn();
  await pay(sam, 3);
  ring(6);
  assert.equal((await tally()).balances.samwise, 2);
  assert.deepEqual(ring(600), { sobered: [], buried: [] }, "weeks later, with the pack off in between: nothing is caught up");
  assert.equal((await tally()).balances.samwise, 2);
  assert.deepEqual(ring(606).sobered, ["sam"], "and the next round is one round");
});

test("without pints there are no gravestones to list", async () => {
  const call = serverOn(makeEnv());
  assert.equal((await call("GET", "/api/gravestones", OWNER)).status, 404);
});
