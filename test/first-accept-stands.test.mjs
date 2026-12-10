import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WORKS = "works";
const DOOR = "Mend the stable door";

async function innOf(side) {
  const call = serverOn(makeEnv({ PINTS: "true" }));
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: WORKS })).status, 201);
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: name + side })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: me.nick, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const sam = await seat("sam", "samwise");
  const step = async (who, path, body = {}) => {
    const answered = await call("POST", `/api/rooms/${WORKS}/contracts${path}`, who.key, { as: who.as, ...body });
    assert.ok(answered.status < 300, `${who.nick} was refused at ${path || "proposing"}: ${JSON.stringify(answered)}`);
    return answered.data;
  };
  const theDoor = async () => (await call("GET", `/api/rooms/${WORKS}/contracts`, OWNER)).data.contracts.find((contract) => contract.title === DOOR);
  const asAccepted = async () => {
    const { state, accepted_by, split, claimed_by, proof, cancelled_by } = await theDoor();
    return { state, accepted_by, split, claimed_by, proof, cancelled_by };
  };
  const acceptsAndPays = async (pints, proof) => {
    assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints: 5 })).status, 201);
    const door = (await theDoor()).contract;
    await step(nob, `/${door}/value`, { pints });
    await step(sam, `/${door}/claim`);
    await step(sam, `/${door}/proof`, { body: proof });
    await step(butterbur, `/${door}/accept`);
  };
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  const everyRecord = async () => (await call("GET", `/api/rooms/${WORKS}/messages?after=0&limit=200`, OWNER)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const takesIn = async (records) => assert.equal((await call("POST", `/api/rooms/${WORKS}/import`, OWNER, { records })).data.rejected, 0);
  return { nob, butterbur, sam, step, theDoor, asAccepted, acceptsAndPays, tally, everyRecord, takesIn };
}

test("of two acceptances of the same work made on two hosts, the first made stands on both once each holds the other's records, and neither host moves a pint", async () => {
  const west = await innOf("-west");
  const east = await innOf("-east");
  await east.step(east.nob, "", { title: DOOR });
  await west.takesIn(await east.everyRecord());
  await west.acceptsAndPays(3, "new hinges");
  await sleep(5);
  await east.acceptsAndPays(2, "a coat of paint");
  const paidOnWest = { unit: "pints", cellar: 2, set_aside: 0, balances: { "samwise-west": 3 } };
  const paidOnEast = { unit: "pints", cellar: 3, set_aside: 0, balances: { "samwise-east": 2 } };
  assert.deepEqual([await west.tally(), await east.tally()], [paidOnWest, paidOnEast], "each host paid its own taker");

  await east.takesIn(await west.everyRecord());
  await west.takesIn(await east.everyRecord());

  const firstMade = { state: "accepted", accepted_by: "butterbur-west", split: { "samwise-west": 3 }, claimed_by: ["samwise-west"], proof: "new hinges", cancelled_by: "" };
  assert.deepEqual(await east.asAccepted(), firstMade, "the host whose acceptance was made second reads the work as the first accepted it");
  assert.deepEqual(await west.asAccepted(), firstMade, "the host whose acceptance was made first reads the work as it accepted it");
  assert.deepEqual([await west.tally(), await east.tally()], [paidOnWest, paidOnEast], "what each host paid stays paid");
});

test("work accepted on one host keeps the proof that was accepted when a sending back made earlier on another host is carried in, and both hosts read the same work", async () => {
  const west = await innOf("-west");
  const east = await innOf("-east");
  await east.step(east.nob, "", { title: DOOR });
  await west.takesIn(await east.everyRecord());
  const door = (await west.theDoor()).contract;
  await west.step(west.nob, `/${door}/value`, { pints: 0 });
  await west.step(west.sam, `/${door}/claim`);
  await west.step(west.sam, `/${door}/proof`, { body: "new hinges" });
  await east.takesIn(await west.everyRecord());
  await east.step(east.butterbur, `/${(await east.theDoor()).contract}/reject`, { body: "the hinges still squeak" });
  await sleep(5);
  await west.step(west.butterbur, `/${door}/accept`);

  await west.takesIn(await east.everyRecord());
  await east.takesIn(await west.everyRecord());

  const accepted = { state: "accepted", accepted_by: "butterbur-west", split: { "samwise-west": 0 }, claimed_by: ["samwise-west"], proof: "new hinges", cancelled_by: "" };
  assert.deepEqual(await west.asAccepted(), accepted, "the host that accepted the work still shows the proof it accepted");
  assert.deepEqual(await east.asAccepted(), accepted, "the host that sent the work back reads it as it was accepted");
});
