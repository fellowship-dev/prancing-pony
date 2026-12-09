import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const HALF_AN_HOUR_MS = 30 * 60 * 1000;

test("a line in a room that has closed is neither hidden nor shown again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const call = serverOn(makeEnv());
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = (await call("POST", "/api/hello", key, { name: "samwise" })).data;
  await call("POST", "/api/rooms", key, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" });
  const says = async (body) => (await call("POST", "/api/rooms/hunt/messages", key, { as: sam.as, body })).data;
  const step = (line, what) => call("POST", `/api/rooms/hunt/messages/${line.seq}/${what}`, key, { as: sam.as });
  const slip = await says("the boar went north");
  const hiddenInTime = await says("the snare is by the ford");
  assert.equal((await step(hiddenInTime, "hide")).status, 200);

  t.mock.timers.tick(HALF_AN_HOUR_MS);
  for (const refused of [await step(slip, "hide"), await step(hiddenInTime, "show")]) {
    assert.deepEqual([refused.status, refused.data.error], [409, "this room has closed: its work is finished or its time is up; it can still be read"], "hiding and showing are new lines, and a closed room takes none: the refusal is the room's own");
  }
  const kept = (await call("GET", "/api/rooms/hunt/messages", key)).data.messages;
  assert.deepEqual(kept.slice(0, 2).map((line) => [line.body, line.hidden?.by]), [["the boar went north", undefined], ["the snare is by the ford", "samwise"]], "each line stays as the room's last hour left it");
});
