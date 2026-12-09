import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

test("a line the room's store keeps refusing is answered as a failure, not tried for ever", { timeout: 5000 }, async () => {
  const env = makeEnv();
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const says = (body) => call("POST", "/api/rooms/lobby/messages", OWNER, { as: max.as, body });
  assert.equal((await says("before")).status, 201);

  const room = env.ROOMS.get(env.ROOMS.idFromName("lobby"));
  const store = room.store.bind(room);
  let tried = 0;
  room.store = () => {
    tried += 1;
    throw new Error("NOT NULL constraint failed: messages.sig");
  };
  const refused = await says("a line the store will not take");
  assert.equal(refused.status, 500, "a refusal that a new moment cannot mend reaches the caller");
  assert.ok(tried >= 1 && tried <= 5, `the room tried ${tried} times and stopped; a room that never stops answers nobody else either`);

  room.store = store;
  assert.equal((await says("after")).status, 201, "and the room still takes the next line");
});
