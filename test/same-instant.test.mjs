import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innWithMax() {
  const call = serverOn(makeEnv());
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const says = (body) => call("POST", "/api/rooms/lobby/messages", OWNER, { as: max.as, body });
  const lines = async () => (await call("GET", "/api/rooms/lobby/messages", OWNER)).data.messages;
  return { call, says, lines };
}

async function carry(from, to) {
  const records = (await from.lines()).map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  return to.call("POST", "/api/rooms/lobby/import", OWNER, { records });
}

test("two inns that say the same line at the same instant can still carry the room both ways", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const east = await innWithMax();
  const west = await innWithMax();

  const [inTheEast, inTheWest] = [await east.says("anyone home?"), await west.says("anyone home?")];
  assert.deepEqual([inTheEast.status, inTheWest.status], [201, 201]);
  assert.equal(inTheWest.data.ts, inTheEast.data.ts, "the two inns spoke in the same millisecond, which is what this test is about");
  assert.deepEqual([(await carry(east, west)).status, (await carry(west, east)).status], [200, 200], "a room carries both ways when both inns have said the same words at the same instant");

  const next = await east.says("second breakfast?");
  assert.equal((await carry(east, west)).data.added, 1, "the west takes the line it has not heard");
  const sameWordsSameInstant = await west.says("second breakfast?");
  assert.equal(sameWordsSameInstant.status, 201, "an inn that holds a line from elsewhere can still say the same words in the same millisecond; the record it makes must not collide with the one it carries");
  assert.notEqual(sameWordsSameInstant.data.id, next.data.id, "a line said here is a record of its own, never the one carried in");

  assert.deepEqual([(await carry(west, east)).status, (await carry(east, west)).status], [200, 200], "and the room still carries both ways afterwards");
  const bodies = ["anyone home?", "second breakfast?", "second breakfast?"];
  assert.deepEqual((await east.lines()).map((line) => line.body), bodies, "the east holds every line said at either inn");
  assert.deepEqual((await west.lines()).map((line) => line.id), (await east.lines()).map((line) => line.id), "and both inns hold the same records in the same order");
});
