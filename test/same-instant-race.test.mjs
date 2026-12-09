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

const answers = (status) => status === 201 || status === 409;

// One person at two inns: the same name saying the same words in the same millisecond makes the same
// record id at both. A line carried in from the other inn may arrive while this inn is still making its own.
for (const order of ["carried first", "said first"]) {
  test(`one name saying one thing at the same instant at two inns: ${order}, each inn answers 201 or a clear 409, never 500`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
    const east = await innWithMax();
    const west = await innWithMax();
    const inTheEast = await east.says("one step");
    const records = (await east.lines()).map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));

    const carry = () => west.call("POST", "/api/rooms/lobby/import", OWNER, { records });
    const say = () => west.says("one step");
    const [first, second] = order === "carried first" ? await Promise.all([carry(), say()]) : (await Promise.all([say(), carry()])).reverse();
    const [imported, spoke] = [first, second];

    assert.equal(imported.status, 200, "the carried room is taken in");
    assert.ok(answers(spoke.status), `the west's own line answers 201 or 409, not ${spoke.status}`);
    const ids = (await west.lines()).map((line) => line.id);
    assert.equal(new Set(ids).size, ids.length, "no record is held twice");
    assert.ok(ids.includes(inTheEast.data.id), "the line from the east is held");
    if (spoke.status === 201) assert.ok(ids.includes(spoke.data.id), "a line the west said is held under its own id");
  });
}
