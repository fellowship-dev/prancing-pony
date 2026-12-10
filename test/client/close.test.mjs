import test from "node:test";
import assert from "node:assert/strict";
import { OWNER } from "../inn.mjs";
import { openInn, machine } from "../client-helpers.mjs";

const inn = (t) => openInn(t, undefined, { sockets: false });

test("pony close ends a bounded room early for whoever opened it, and says how it is used", async (t) => {
  const hall = await inn(t);
  await hall.asOwner("POST", "/api/rooms", { name: "hunt", goal: "Feed the camp", minutes: 30, reward: "meat" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", hall.url, "--key", OWNER, "--inn", "shire", "--name", "chief"])).code, 0);

  const bare = await pony(["close"]);
  assert.deepEqual([bare.code, /^pony: usage: pony close /.test(bare.err)], [2, true], "pony close with no room says how it is used and asks the inn nothing");
  assert.equal((await hall.asOwner("GET", "/api/rooms/hunt/board")).closed, false, "a bare pony close closed nothing");

  const closed = await pony(["close", "#hunt"]);
  assert.deepEqual([closed.code, closed.out], [0, "closed #hunt"]);
  assert.equal((await hall.asOwner("GET", "/api/rooms/hunt/board")).closed, true, "the room the inn holds is closed now, well before its 30 minutes");

  const again = await pony(["close", "hunt"]);
  assert.deepEqual([again.code, /409/.test(again.err)], [2, true], "closing a closed room is refused, with the inn's own words");
});

test("pony close is refused to a key that did not open the room, and for a room that is not bounded", async (t) => {
  const hall = await inn(t);
  await hall.asOwner("POST", "/api/rooms", { name: "feast", goal: "Lay the long table", minutes: 30, reward: "ale" });
  await hall.asOwner("POST", "/api/rooms", { name: "parlour" });
  const { key } = await hall.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", hall.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);

  const refused = await pony(["close", "feast"]);
  assert.deepEqual([refused.code, /403/.test(refused.err)], [4, true], "a key that did not open the room cannot close it");
  assert.equal((await hall.asOwner("GET", "/api/rooms/feast/board")).closed, false, "and the room stays open");

  const ordinary = await pony(["close", "parlour"]);
  assert.deepEqual([ordinary.code, /409/.test(ordinary.err)], [2, true], "an ordinary room has no end to bring forward");
});
