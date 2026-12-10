import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const BEFORE = "the snare is by the ford";
const AFTER = "the ford is flooded, come by the bridge";

async function innWithSam() {
  const call = serverOn(makeEnv());
  const opens = async () => assert.equal((await call("POST", "/api/rooms", OWNER, { name: "cellar" })).status, 201);
  await opens();
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = (await call("POST", "/api/hello", key, { name: "samwise" })).data;
  const says = async (body) => assert.equal((await call("POST", "/api/rooms/cellar/messages", key, { as: sam.as, body })).status, 201);
  const everyRecord = async () => (await call("GET", "/api/rooms/cellar/messages?after=0&limit=200", key)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const takesIn = (records) => call("POST", "/api/rooms/cellar/import", key, { records });
  const lines = async () => (await call("GET", "/api/rooms/cellar/messages", key)).data.messages.map(({ body }) => body);
  const deletesAndOpensAgain = async () => {
    assert.equal((await call("POST", "/api/rooms/cellar/delete", OWNER, {})).status, 200);
    await sleep(5);
    await opens();
  };
  return { says, everyRecord, takesIn, lines, deletesAndOpensAgain };
}

test("a room opened again under a deleted room's name takes a line said on another host after the deletion and rejects, in the same carry, a line said there before it", async () => {
  const east = await innWithSam();
  const west = await innWithSam();
  await west.says(BEFORE);
  await sleep(5);
  await east.deletesAndOpensAgain();
  await sleep(5);
  await west.says(AFTER);
  const kept = await west.everyRecord();
  assert.deepEqual(kept.map(({ body }) => body), [BEFORE, AFTER], "the second host hands over both lines, one said before the first host's deletion and one after");

  assert.deepEqual((await east.takesIn(kept)).data, { added: 1, rejected: 1 }, "the line said after the deletion is new to the room, and the line said before it is turned away");
  assert.deepEqual(await east.lines(), [AFTER], "the room opened again holds only what was said after its name was deleted");
});
