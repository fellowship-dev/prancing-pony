import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innWithWork() {
  const env = makeEnv({ PINTS: "true" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  await call("POST", "/api/pints/brew", OWNER, { pints: 20 });
  const work = (await at(max, "", { title: "Mend the stable door" })).data.contract;
  const room = env.ROOMS.get(env.ROOMS.idFromName("works"));
  const reading = async () => (await room.contracts()).contracts.find((c) => c.contract === work);
  const moveName = (name, to) => call("POST", "/api/names/move", OWNER, { name, to });
  return { max, butterbur, nob, sam, pip, at, tally, work, room, reading, moveName };
}

test("a valuation read before a taker's name came to the valuer's key is refused at its step, and nothing is set aside", async () => {
  const { sam, at, tally, work, room, reading, moveName } = await innWithWork();
  await at(sam, `/${work}/claim`);
  const read = await reading();
  assert.equal((await moveName("samwise", "nob")).status, 200, "the name that took the work moves to the valuer's key after the reading");
  const step = await room.value({ room: "works", nick: "nob", contract: work, pints: 5, unit: "pints", takers: read.claimed_by, caller: { holder: "nob" }, setsAside: true });
  assert.deepEqual([step.status, step.error], [403, "nobody values work they have taken"], "the room decides on the keys it finds at its own step");
  assert.deepEqual([(await reading()).validated, (await tally()).set_aside], [false, 0]);
});

test("a claim read before the valuer's name came to the claimer's key is refused at its step", async () => {
  const { nob, at, work, room, reading, moveName } = await innWithWork();
  await at(nob, `/${work}/value`, { pints: 5 });
  const read = await reading();
  assert.equal((await moveName("nob", "pip")).status, 200, "the name that set the worth moves to the claimer's key after the reading");
  const step = await room.claim({ room: "works", nick: "pippin", contract: work, oneTaker: false, staleMs: 0, at: "", valuedBy: read.valued_by, caller: { holder: "pip" } });
  assert.deepEqual([step.status, step.error], [403, "you set its worth, so it is not yours to take"], "the room decides on the keys it finds at its own step");
  assert.deepEqual((await reading()).claimed_by, []);
});

test("an accept read before a taker's name came to the judge's key is refused at its step, and nobody is paid", async () => {
  const { max, sam, at, tally, work, room, reading, moveName } = await innWithWork();
  await at(max, `/${work}/value`, { pints: 4 });
  await at(sam, `/${work}/claim`);
  await at(sam, `/${work}/proof`, { body: "new hinges" });
  const read = await reading();
  assert.equal((await moveName("samwise", "barliman")).status, 200, "the name that took the work moves to the judge's key after the reading");
  const step = await room.accept({ room: "works", nick: "butterbur", contract: work, split: { samwise: 4 }, unit: "pints", takers: read.claimed_by, proofRead: read.proof, caller: { holder: "barliman" }, paysPints: true });
  assert.deepEqual([step.status, step.error], [403, "nobody judges their own work"], "the room decides on the keys it finds at its own step");
  assert.deepEqual([(await reading()).state, (await tally()).balances], ["proven", {}]);
});

test("a sending back read before a taker's name came to the judge's key is refused at its step", async () => {
  const { max, sam, at, work, room, reading, moveName } = await innWithWork();
  await at(max, `/${work}/value`, { pints: 4 });
  await at(sam, `/${work}/claim`);
  await at(sam, `/${work}/proof`, { body: "new hinges" });
  const read = await reading();
  assert.equal((await moveName("samwise", "barliman")).status, 200);
  const step = await room.reject({ room: "works", nick: "butterbur", contract: work, reason: "squeaks", takers: read.claimed_by, proofRead: read.proof, caller: { holder: "barliman" } });
  assert.deepEqual([step.status, step.error], [403, "nobody judges their own work"]);
  assert.equal((await reading()).proof, "new hinges");
});

test("an accepted step answers which pints move to which key on record, and chat pays only that", async () => {
  const { max, sam, pip, at, work, room, reading } = await innWithWork();
  await at(max, `/${work}/value`, { pints: 5 });
  await at(sam, `/${work}/claim`);
  await at(pip, `/${work}/claim`);
  await at(sam, `/${work}/proof`, { body: "new hinges" });
  const read = await reading();
  const step = await room.accept({ room: "works", nick: "butterbur", contract: work, split: { samwise: 3, pippin: 2 }, unit: "pints", takers: read.claimed_by, proofRead: read.proof, caller: { holder: "barliman" }, paysPints: true });
  assert.equal(step.accepted.state, "accepted");
  assert.deepEqual(step.pay, [{ nick: "samwise", holder: "sam", pints: 3 }, { nick: "pippin", holder: "pip", pints: 2 }]);
});
