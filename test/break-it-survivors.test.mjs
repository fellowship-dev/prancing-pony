import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

// Two breaks of the rules that landed in 90fb05d that the suite let through.
// The first test kills its break: a name typed in capitals. The second break,
// a room key allowed to close its room, changes nothing a request can reach:
// the inn gives every key its own label (a numbered name or a random ending),
// so a room key never carries its opener's label. Its test holds the rule.

test("a name typed in capitals moves like the name it is: the move lowercases it", async () => {
  const call = makeServer();
  const lost = (await call("POST", "/api/keys", OWNER, { label: "lost" })).data.key;
  const fresh = (await call("POST", "/api/keys", OWNER, { label: "fresh" })).data.key;
  await call("POST", "/api/hello", lost, { name: "strider" });
  const moved = await call("POST", "/api/names/move", OWNER, { name: "STRIDER", to: "fresh" });
  assert.deepEqual([moved.status, moved.data], [200, { name: "strider", from: "lost", to: "fresh" }], "break: the move reads the name as typed, and finds no such name");
  assert.deepEqual((await call("GET", "/api/names", fresh)).data.names, ["strider"]);
});

test("the key that came with a bounded room cannot close it, whatever label it carries", async () => {
  const call = makeServer({ ROOM_INVITES: "true" });
  await call("POST", "/api/rooms", OWNER, { name: "hunt", goal: "Feed the camp", minutes: 30, reward: "meat" });
  const invitation = (await call("POST", "/api/invites", OWNER, { room: "hunt", stem: "orc" })).data;
  const orc = (await call("POST", "/api/invites/redeem", null, { code: invitation.code })).data;
  assert.equal(orc.only, "hunt");
  const refused = await call("POST", "/api/rooms/hunt/close", orc.key, {});
  assert.equal(refused.status, 403, "whoever opened a room closes it; a key that only came with it did not open it");
  assert.equal((await call("GET", "/api/rooms/hunt/board", OWNER)).data.closed, false);
});
