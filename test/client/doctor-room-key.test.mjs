import test from "node:test";
import assert from "node:assert/strict";
import { OWNER } from "../inn.mjs";
import { openInn, machine } from "../client-helpers.mjs";

async function aRoomKey(inn) {
  await inn.asOwner("POST", "/api/rooms", { name: "hunt", goal: "Feed the camp", minutes: 30, reward: "meat" });
  const invitation = await inn.asOwner("POST", "/api/invites", { room: "hunt", stem: "orc" });
  const redeemed = await fetch(inn.url + "/api/invites/redeem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: invitation.code }) });
  assert.equal(redeemed.status, 201);
  return redeemed.json();
}

test("pony doctor says a key that came with a bounded room is that room's, and the minutes it has left", async (t) => {
  const inn = await openInn(t, { ROOM_INVITES: "true" });
  const orc = await aRoomKey(inn);
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", orc.key, "--inn", "shire", "--name", orc.nick])).code, 0);

  const said = await pony(["doctor"]);
  assert.equal(said.code, 0, said.err);
  assert.match(said.out, /this key came with #hunt and opens no other: (29|30) minutes left/);

  const report = JSON.parse((await pony(["doctor", "--json"])).out);
  assert.equal(report.inns[0].your_key.room, "hunt");
  assert.ok([29, 30].includes(report.inns[0].your_key.minutes_left), "the minutes come from the inn's own clock");
});

test("pony doctor says nothing of a room for a key that did not come with one", async (t) => {
  const inn = await openInn(t, { ROOM_INVITES: "true" });
  await aRoomKey(inn);
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", OWNER, "--inn", "shire", "--name", "chief"])).code, 0);
  const said = await pony(["doctor"]);
  assert.equal(said.code, 0, said.err);
  assert.doesNotMatch(said.out, /this key came with/);
  assert.equal(JSON.parse((await pony(["doctor", "--json"])).out).inns[0].your_key, undefined);
});
