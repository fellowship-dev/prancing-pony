import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innWithALine() {
  const env = makeEnv();
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = (await call("POST", "/api/hello", key, { name: "samwise" })).data;
  const line = (await call("POST", "/api/rooms/lobby/messages", key, { as: sam.as, body: "the snare is by the ford" })).data;
  const step = (what) => call("POST", `/api/rooms/lobby/messages/${line.seq}/${what}`, key, { as: sam.as });
  const room = env.ROOMS.get(env.ROOMS.idFromName("lobby"));
  const deletedJustBeforeTheRoomsStep = () => {
    const inItsTurn = room.hideOrShow.bind(room);
    room.hideOrShow = async (...told) => {
      room.hideOrShow = inItsTurn;
      assert.equal((await call("POST", "/api/rooms/lobby/delete", OWNER)).status, 200, "the room is deleted between the reading that found the line and the room's own step");
      return inItsTurn(...told);
    };
  };
  return { step, deletedJustBeforeTheRoomsStep };
}

for (const what of ["hide", "show"]) {
  test(`a line ${what === "hide" ? "hidden" : "shown again"} as its room is deleted is answered as a line that is not there`, async () => {
    const { step, deletedJustBeforeTheRoomsStep } = await innWithALine();
    if (what === "show") assert.equal((await step("hide")).status, 200);
    deletedJustBeforeTheRoomsStep();
    const answered = await step(what);
    assert.deepEqual([answered.status, answered.data.error], [404, "no such line"], "the line went with the room: the inn says so, as it does for any line that is not there, and does not fail");
  });
}
