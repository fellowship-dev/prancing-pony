import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

async function innWithAHunt() {
  const call = serverOn(makeEnv({ ROOM_INVITES: "true" }));
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, as: (await call("POST", "/api/hello", key, { name })).data.as };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", sam.key, HUNT);
  const code = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data.code;
  const orc = (await call("POST", "/api/invites/redeem", null, { code })).data;
  return { call, sam, pip, orc };
}

const close = (call, who, room = "hunt") => call("POST", `/api/rooms/${room}/close`, who.key ?? who);

test("whoever opened a bounded room closes it early: the final tally is said, it is read-only and its keys end", async () => {
  const { call, sam, orc } = await innWithAHunt();
  assert.equal((await call("POST", "/api/rooms/hunt/messages", orc.key, { as: orc.as, body: "before" })).status, 201);

  const closed = await close(call, sam);
  assert.equal(closed.status, 200);
  assert.equal(closed.data.closed, "hunt");
  assert.equal(closed.data.board.closed, true);

  const lines = (await call("GET", "/api/rooms/hunt/messages", sam.key)).data.messages;
  assert.ok(lines.some((line) => /closed early and this room is closed\. Final tally: nobody won any meat/.test(line.body)), "the board says the final tally");
  assert.ok(lines.some((line) => line.body === "before"), "what was said is still there");
  assert.equal((await call("POST", "/api/rooms/hunt/messages", sam.key, { as: sam.as, body: "after" })).status, 409, "read-only");
  assert.equal((await call("GET", "/api/rooms/hunt/messages", orc.key)).status, 401, "its keys ended with it");
  assert.equal((await call("GET", "/api/rooms/hunt/board", sam.key)).data.closed, true, "the board agrees");
});

test("a room key, another participant and a closed or ordinary room are refused; the innkeeper may close", async () => {
  const { call, sam, pip, orc } = await innWithAHunt();
  const byOrc = await close(call, orc);
  assert.deepEqual([byOrc.status, byOrc.data.error], [403, "whoever opened a room closes it"], "a room key cannot");
  const byPip = await close(call, pip);
  assert.deepEqual([byPip.status, byPip.data.error], [403, "whoever opened a room closes it"]);
  assert.equal((await call("GET", "/api/rooms/hunt/board", sam.key)).data.closed, false, "refusals left it open");
  assert.equal((await close(call, sam, "lobby")).status, 409, "an ordinary room is deleted, not closed");
  assert.equal((await close(call, sam, "nowhere")).status, 404);

  assert.equal((await close(call, OWNER)).status, 200, "the innkeeper may");
  assert.equal((await close(call, sam)).status, 409, "closing twice is a clear refusal");
});
