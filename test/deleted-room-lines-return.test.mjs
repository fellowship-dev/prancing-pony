import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const SAID = ["the snare is by the ford", "the spare key is under the third barrel"];
const WORK = "Mend the stable door";
const LINES = [...SAID, `📜 proposes work: ${WORK}`];

async function innWithSam() {
  const call = serverOn(makeEnv());
  const opens = async () => assert.equal((await call("POST", "/api/rooms", OWNER, { name: "cellar" })).status, 201);
  await opens();
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = (await call("POST", "/api/hello", key, { name: "samwise" })).data;
  const saysAndProposes = async () => {
    for (const body of SAID) assert.equal((await call("POST", "/api/rooms/cellar/messages", key, { as: sam.as, body })).status, 201);
    assert.equal((await call("POST", "/api/rooms/cellar/contracts", key, { as: sam.as, title: WORK })).status, 201);
  };
  const everyRecord = async () => (await call("GET", "/api/rooms/cellar/messages?after=0&limit=200", key)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const takesIn = (records) => call("POST", "/api/rooms/cellar/import", key, { records });
  const lines = async () => (await call("GET", "/api/rooms/cellar/messages", key)).data.messages.map(({ body }) => body);
  const work = async () => (await call("GET", "/api/rooms/cellar/contracts", key)).data.contracts.map(({ title }) => title);
  const deletesAndOpensAgain = async () => {
    assert.equal((await call("POST", "/api/rooms/cellar/delete", OWNER, {})).status, 200);
    await sleep(5);
    await opens();
  };
  return { saysAndProposes, everyRecord, takesIn, lines, work, deletesAndOpensAgain };
}

test("a room opened again under a deleted room's name does not take back the deleted room's lines and work from someone who kept its records", async () => {
  const inn = await innWithSam();
  await inn.saysAndProposes();
  const kept = await inn.everyRecord();
  assert.equal(kept.length, 3, "whoever reads the room is handed the inn's signed record of both lines and of the work proposed");

  await inn.deletesAndOpensAgain();
  assert.deepEqual([await inn.lines(), await inn.work()], [[], []], "the room opened again starts with nothing in it");

  await inn.takesIn(kept);
  assert.deepEqual(await inn.lines(), [], "the innkeeper deleted those lines with their room: records kept from the deleted room do not put them into the room that now has its name");
  assert.deepEqual(await inn.work(), [], "and the work proposed in the deleted room does not come back either");
});

test("a room that still stands is carried to another inn with its lines and work, and its own records carried back are not new", async () => {
  const east = await innWithSam();
  const west = await innWithSam();
  await east.saysAndProposes();
  const kept = await east.everyRecord();

  assert.deepEqual((await west.takesIn(kept)).data, { added: 3, rejected: 0 });
  assert.deepEqual([await west.lines(), await west.work()], [LINES, [WORK]], "the second inn holds the lines and the work of the room that still stands on the first");

  assert.deepEqual((await east.takesIn(kept)).data, { added: 0, rejected: 0 }, "the room's own records brought back to it are known already");
  assert.deepEqual([await east.lines(), await east.work()], [LINES, [WORK]]);
});
