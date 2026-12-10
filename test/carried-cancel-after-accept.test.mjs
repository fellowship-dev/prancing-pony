import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WORKS = { name: "works" };
const DOOR = "Mend the stable door";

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
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const step = async (who, path, body = {}) => {
    const answered = await call("POST", `/api/rooms/${room.name}/contracts${path}`, who.key, { as: who.as, ...body });
    assert.ok(answered.status < 300, `${who.nick} was refused at ${path || "proposing"}: ${JSON.stringify(answered)}`);
    return answered.data;
  };
  const proposes = async (who, title) => (await step(who, "", { title })).contract;
  const brews = async (pints) => assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints })).status, 201);
  const contracts = async () => (await call("GET", `/api/rooms/${room.name}/contracts`, OWNER)).data.contracts;
  const numberOf = async (title) => (await contracts()).find((contract) => contract.title === title).contract;
  const theDoor = async () => (await contracts()).find((contract) => contract.title === DOOR);
  const pints = async () => {
    const { cellar, set_aside, balances } = (await call("GET", "/api/pints", OWNER)).data;
    return { cellar, set_aside, taker: balances[sam.nick] ?? 0, held: Object.values(balances).reduce((sum, held) => sum + held, 0) };
  };
  const everyRecord = async () => (await call("GET", `/api/rooms/${room.name}/messages?after=0&limit=200`, OWNER)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const takesIn = async (records) => (await call("POST", `/api/rooms/${room.name}/import`, OWNER, { records })).data;
  return { max, butterbur, nob, sam, step, proposes, brews, numberOf, theDoor, pints, everyRecord, takesIn };
}

async function theSameDoorOnTwoHosts() {
  const east = await innWithRegulars("-east", WORKS);
  const west = await innWithRegulars("-west", WORKS);
  await west.brews(5);
  const eastDoor = await east.proposes(east.max, DOOR);
  assert.deepEqual(await west.takesIn(await east.everyRecord()), { added: 1, rejected: 0 }, "the proposal is carried to the second host");
  const door = await west.numberOf(DOOR);
  await west.step(west.max, `/${door}/value`, { pints: 3 });
  const cancelledOnEast = async () => {
    await east.step(east.nob, `/${eastDoor}/cancel`, { body: "the door was sold" });
    const cancel = (await east.everyRecord()).at(-1);
    assert.equal(cancel.kind, "cancel", "the first host's latest record is its cancel");
    return cancel;
  };
  const acceptedAndPaidOnWest = async () => {
    await west.step(west.sam, `/${door}/claim`, { at: "the stable" });
    await west.step(west.sam, `/${door}/proof`, { body: "new hinges" });
    await west.step(west.butterbur, `/${door}/accept`);
    assert.equal((await west.theDoor()).state, "accepted", "the second host accepted the work");
    assert.deepEqual(await west.pints(), PAID, "and paid its taker the three pints set aside for it");
  };
  return { west, cancelledOnEast, acceptedAndPaidOnWest };
}

const PAID = { cellar: 2, set_aside: 0, taker: 3, held: 3 };

async function acceptedHereThenCancelledElsewhere() {
  const { west, cancelledOnEast, acceptedAndPaidOnWest } = await theSameDoorOnTwoHosts();
  await acceptedAndPaidOnWest();
  await sleep(5);
  const cancel = await cancelledOnEast();
  assert.ok(cancel.ts > (await west.theDoor()).times.accept, "the cancel was made after the acceptance");
  await west.takesIn([cancel]);
  return west;
}

async function cancelledElsewhereThenAcceptedHere() {
  const { west, cancelledOnEast, acceptedAndPaidOnWest } = await theSameDoorOnTwoHosts();
  const cancel = await cancelledOnEast();
  await sleep(5);
  await acceptedAndPaidOnWest();
  assert.ok(cancel.ts < (await west.theDoor()).times.accept, "the cancel was made before the acceptance");
  await west.takesIn([cancel]);
  return west;
}

test("work accepted and paid here stays accepted when a cancel made later on another host is carried in", async () => {
  const west = await acceptedHereThenCancelledElsewhere();
  assert.equal((await west.theDoor()).state, "accepted");
});

test("work accepted and paid here is not marked as cancelled by anyone when a cancel made later on another host is carried in", async () => {
  const west = await acceptedHereThenCancelledElsewhere();
  assert.equal((await west.theDoor()).cancelled_by, "");
});

test("the taker paid for accepted work keeps those pints when a cancel made later on another host is carried in", async () => {
  const west = await acceptedHereThenCancelledElsewhere();
  assert.equal((await west.pints()).taker, PAID.taker);
});

test("the cellar and the pints set aside do not move when a cancel made later on another host is carried in for work accepted and paid here", async () => {
  const west = await acceptedHereThenCancelledElsewhere();
  const { cellar, set_aside } = await west.pints();
  assert.deepEqual({ cellar, set_aside }, { cellar: PAID.cellar, set_aside: PAID.set_aside });
});

test("work accepted and paid here stays accepted when a cancel made earlier on another host is carried in afterwards", async () => {
  const west = await cancelledElsewhereThenAcceptedHere();
  assert.equal((await west.theDoor()).state, "accepted");
});

test("the taker, the cellar and the pints set aside do not move when a cancel made earlier on another host is carried in after the work was accepted and paid here", async () => {
  const west = await cancelledElsewhereThenAcceptedHere();
  assert.deepEqual(await west.pints(), PAID);
});

test("control: work valued here and not yet accepted is cancelled when a cancel made on another host is carried in", async () => {
  const { west, cancelledOnEast } = await theSameDoorOnTwoHosts();
  assert.equal((await west.theDoor()).state, "open");
  assert.deepEqual(await west.takesIn([await cancelledOnEast()]), { added: 1, rejected: 0 });
  const door = await west.theDoor();
  assert.equal(door.state, "cancelled");
  assert.equal(door.cancelled_by, "nob-east");
});

test("control: the pints set aside here for work not yet accepted return to the cellar when a cancel made on another host is carried in", async () => {
  const { west, cancelledOnEast } = await theSameDoorOnTwoHosts();
  assert.deepEqual(await west.pints(), { cellar: 2, set_aside: 3, taker: 0, held: 0 });
  await west.takesIn([await cancelledOnEast()]);
  assert.deepEqual(await west.pints(), { cellar: 5, set_aside: 0, taker: 0, held: 0 });
});
