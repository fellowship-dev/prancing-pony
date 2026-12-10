import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WORKS = { name: "works" };
const DOOR = "Mend the stable door";
const SAID = "the stable door hangs by one hinge";
const THUMB = "👍";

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
  const says = async (who, body) => {
    const answered = await call("POST", `/api/rooms/${room.name}/messages`, who.key, { as: who.as, body });
    assert.equal(answered.status, 201, `${who.nick} was not heard: ${JSON.stringify(answered)}`);
    return answered.data.seq;
  };
  const reacts = async (who, to, emoji) => {
    const answered = await call("POST", `/api/rooms/${room.name}/reactions`, who.key, { as: who.as, to, emoji });
    assert.equal(answered.status, 200, `${who.nick}'s reaction was not taken: ${JSON.stringify(answered)}`);
    assert.ok(answered.data.seq, `the reaction made no record: ${JSON.stringify(answered)}`);
  };
  const contracts = async () => (await call("GET", `/api/rooms/${room.name}/contracts`, OWNER)).data.contracts;
  const work = async () => Object.fromEntries((await contracts()).map(({ title, state, validated, valued_by, claimed_by, where, proof }) => [title, { state, validated, valued_by, claimed_by, where, proof }]));
  const reactions = async () => Object.fromEntries((await call("GET", `/api/rooms/${room.name}/messages`, OWNER)).data.messages.map(({ body, reactions = {} }) => [body, reactions]));
  const everyRecord = async () => {
    const { messages, events } = (await call("GET", `/api/rooms/${room.name}/messages?after=0&limit=200`, OWNER)).data;
    return [...messages, ...events].sort((one, other) => one.seq - other.seq).map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  };
  const takesIn = async (records) => (await call("POST", `/api/rooms/${room.name}/import`, OWNER, { records })).data;
  return { max, nob, sam, step, proposes, brews, says, reacts, work, reactions, everyRecord, takesIn };
}

async function eastWithALineReactedTo() {
  const east = await innWithRegulars("-east", WORKS);
  const west = await innWithRegulars("-west", WORKS);
  const line = await east.says(east.max, SAID);
  await east.reacts(east.sam, line, THUMB);
  const records = await east.everyRecord();
  assert.deepEqual(records.map(({ body }) => body), [SAID, THUMB], "the first host hands over the line and the reaction to it, in the order they were made");
  assert.equal(records[1].kind, "react");
  assert.deepEqual(await east.reactions(), { [SAID]: { [THUMB]: ["samwise-east"] } });
  return { east, west, line: records[0], reaction: records[1] };
}

test("a line and the reaction to it carried in the order they were made arrive as the same reactions", async () => {
  const { east, west, line, reaction } = await eastWithALineReactedTo();
  assert.deepEqual(await west.takesIn([line, reaction]), { added: 2, rejected: 0 });
  assert.deepEqual(await west.reactions(), await east.reactions(), "the second host shows on the line the reaction the first host shows");
});

test("a reaction carried before the line it reacts to is on that line once the whole room is carried in order", async () => {
  const { east, west, line, reaction } = await eastWithALineReactedTo();
  assert.deepEqual(await west.takesIn([reaction]), { added: 1, rejected: 0 }, "the reaction arrives alone, ahead of its line");
  assert.deepEqual(await west.takesIn([line, reaction]), { added: 1, rejected: 0 }, "then the whole room is carried in the order it was made");
  assert.deepEqual(await west.reactions(), await east.reactions(), "the second host shows on the line the reaction the first host shows");
});

async function eastWithWorkTakenAndLetGo() {
  const east = await innWithRegulars("-east", WORKS);
  const west = await innWithRegulars("-west", WORKS);
  await east.brews(5);
  const door = await east.proposes(east.max, DOOR);
  await east.step(east.nob, `/${door}/value`, { pints: 3 });
  await sleep(5);
  await east.step(east.sam, `/${door}/claim`, { at: "the stable" });
  await sleep(5);
  await east.step(east.sam, `/${door}/release`);
  const records = await east.everyRecord();
  assert.deepEqual(records.map(({ kind }) => kind), ["propose", "value", "claim", "release"]);
  const [proposal, worth, claim, release] = records;
  assert.ok(claim.ts < release.ts, "the first host's records put the taking before the letting go");
  assert.deepEqual((await east.work())[DOOR].claimed_by, [], "on the first host nobody holds the work once it is let go");
  return { east, west, proposal, worth, claim, release };
}

test("work proposed, taken and let go, carried in the order it was made, arrives as the same work", async () => {
  const { east, west, proposal, worth, claim, release } = await eastWithWorkTakenAndLetGo();
  assert.deepEqual(await west.takesIn([proposal, worth, claim, release]), { added: 4, rejected: 0 });
  assert.deepEqual(await west.work(), await east.work(), "the second host lists the work held by nobody, as the first host does");
});

test("work whose letting go is carried after its proposal but before the taking it lets go of arrives held by nobody", async () => {
  const { east, west, proposal, worth, claim, release } = await eastWithWorkTakenAndLetGo();
  assert.deepEqual(await west.takesIn([proposal, worth]), { added: 2, rejected: 0 }, "the proposal and its worth arrive first");
  assert.deepEqual(await west.takesIn([release, claim]), { added: 2, rejected: 0 }, "then the letting go arrives ahead of the taking");
  assert.deepEqual(await west.work(), await east.work(), "the second host lists the work held by nobody, as the first host does");
});
