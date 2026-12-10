import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WORKS = { name: "works" };
const DOOR = "Mend the stable door";
const NOT_YOURS_TO_TAKE = [403, "you set its worth, so it is not yours to take"];

async function innWithRegulars(of, room) {
  const call = serverOn(makeEnv({ PINTS: "true" }));
  assert.equal((await call("POST", "/api/rooms", OWNER, room)).status, 201);
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: name + of })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: me.nick, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" + of })).data };
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const at = (who, path, body = {}) => call("POST", `/api/rooms/${room.name}/contracts${path}`, who.key, { as: who.as, ...body });
  const step = async (who, path, body = {}) => {
    const answered = await at(who, path, body);
    assert.ok(answered.status < 300, `${who.nick} was refused at ${path || "proposing"}: ${JSON.stringify(answered)}`);
    return answered.data;
  };
  const proposes = async (who, title) => (await step(who, "", { title })).contract;
  const brews = async (pints) => assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints })).status, 201);
  const contracts = async () => (await call("GET", `/api/rooms/${room.name}/contracts`, OWNER)).data.contracts;
  const numberOf = async (title) => (await contracts()).find((contract) => contract.title === title).contract;
  const work = async () => Object.fromEntries((await contracts()).map(({ title, state, validated, valued_by, claimed_by, where, proof }) => [title, { state, validated, valued_by, claimed_by, where, proof }]));
  const worths = async () => Object.fromEntries((await contracts()).map(({ title, pints }) => [title, pints]));
  const everyRecord = async () => (await call("GET", `/api/rooms/${room.name}/messages?after=0&limit=200`, OWNER)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const takesIn = async (records) => (await call("POST", `/api/rooms/${room.name}/import`, OWNER, { records })).data;
  const tries = async (who, path, body = {}) => {
    const answered = await at(who, path, body);
    return [answered.status, answered.data.error];
  };
  return { max, nob, sam, step, tries, proposes, brews, numberOf, work, worths, everyRecord, takesIn };
}

const carry = async (from, to) => to.takesIn(await from.everyRecord());

async function workValuedOnBothHosts() {
  const east = await innWithRegulars("-east", WORKS);
  const west = await innWithRegulars("-west", WORKS);
  await east.brews(5);
  await west.brews(5);
  const eastDoor = await east.proposes(east.max, DOOR);
  assert.deepEqual(await carry(east, west), { added: 1, rejected: 0 });
  const door = await west.numberOf(DOOR);
  await west.step(west.nob, `/${door}/value`, { pints: 2 });
  const refusedBefore = await west.tries(west.nob, `/${door}/claim`);
  const valuedOnEastIsCarried = async () => {
    await east.step(east.nob, `/${eastDoor}/value`, { pints: 4 });
    assert.deepEqual(await carry(east, west), { added: 1, rejected: 0 });
    assert.equal((await west.worths())[DOOR], 2, "the worth this host set aside stays as its own moderator set it");
  };
  return { west, door, refusedBefore, valuedOnEastIsCarried };
}

test("whoever set a work's worth on this host is refused it, and after another host's worth for the same work is carried in someone else here still takes it", async () => {
  const { west, door, refusedBefore, valuedOnEastIsCarried } = await workValuedOnBothHosts();
  assert.deepEqual(refusedBefore, NOT_YOURS_TO_TAKE, "before anything is carried, the moderator who set the worth is told the rule");
  await valuedOnEastIsCarried();
  assert.deepEqual(await west.tries(west.sam, `/${door}/claim`), [200, undefined], "someone who set no worth takes the work after the carry");
  assert.deepEqual((await west.work())[DOOR].claimed_by, ["samwise-west"]);
});

test("whoever set a work's worth on this host is still refused it after another host's worth for the same work is carried in", async () => {
  const { west, door, refusedBefore, valuedOnEastIsCarried } = await workValuedOnBothHosts();
  await valuedOnEastIsCarried();
  const refusedAfter = await west.tries(west.nob, `/${door}/claim`);
  assert.deepEqual(refusedAfter, refusedBefore, "the moderator whose pints stand behind the work here gets the same refusal after the carry as before it");
  assert.deepEqual((await west.work())[DOOR].claimed_by, [], "and does not hold the work");
});

async function eastWithWorkProven() {
  const east = await innWithRegulars("-east", WORKS);
  const west = await innWithRegulars("-west", WORKS);
  await east.brews(5);
  const door = await east.proposes(east.max, DOOR);
  await east.step(east.nob, `/${door}/value`, { pints: 3 });
  await east.step(east.sam, `/${door}/claim`, { at: "the stable" });
  await east.step(east.sam, `/${door}/proof`, { body: "new hinges" });
  const records = await east.everyRecord();
  assert.equal(records.length, 4);
  assert.deepEqual(await east.work(), { [DOOR]: { state: "proven", validated: true, valued_by: "nob-east", claimed_by: ["samwise-east"], where: { "samwise-east": "the stable" }, proof: "new hinges" } });
  return { east, west, records };
}

test("a room's records carried once, in the order they were made, arrive as the same work", async () => {
  const { east, west, records } = await eastWithWorkProven();
  assert.deepEqual(await west.takesIn(records), { added: 4, rejected: 0 });
  assert.deepEqual(await west.work(), await east.work(), "the second host lists the work in the state, with the worth set, the takers and the proof, that the first host holds");
});

test("steps carried before the proposal they belong to are made good when the whole room is carried again in order", async () => {
  const { east, west, records } = await eastWithWorkProven();
  assert.deepEqual(await west.takesIn(records.toReversed()), { added: 4, rejected: 0 }, "the records arrive latest first, each step ahead of its proposal");
  assert.deepEqual(await west.takesIn(records), { added: 0, rejected: 0 }, "then the whole room is carried again in the order it was made");
  assert.deepEqual(await west.work(), await east.work(), "the second host lists the work in the state, with the worth set, the takers and the proof, that the first host holds");
});
