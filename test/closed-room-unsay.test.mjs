import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const HALF_AN_HOUR_MS = 30 * 60 * 1000;

test("a line in a room that has closed cannot be taken back", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const call = serverOn(makeEnv());
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = (await call("POST", "/api/hello", key, { name: "samwise" })).data;
  await call("POST", "/api/rooms", key, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" });
  const slip = (await call("POST", "/api/rooms/hunt/messages", key, { as: sam.as, body: "the boar went north" })).data;
  const unsay = () => call("POST", `/api/rooms/hunt/messages/${slip.seq}/unsay`, key, { as: sam.as });

  t.mock.timers.tick(HALF_AN_HOUR_MS);
  const refused = await unsay();
  assert.deepEqual([refused.status, refused.data.error], [409, "this room has closed: its work is finished or its time is up; it can still be read"], "taking back is a new line, and a closed room takes none: the refusal is the room's own");
  const kept = (await call("GET", "/api/rooms/hunt/messages", key)).data.messages.find((line) => line.seq === slip.seq);
  assert.deepEqual([kept.body, kept.unsaid], ["the boar went north", undefined], "the line stays as it was said");
});
