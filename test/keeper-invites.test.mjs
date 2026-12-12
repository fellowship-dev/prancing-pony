import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer, seatsAt } from "./inn.mjs";

test("a keeper, who holds the moderator tag, invites to the inn and its public rooms, and nothing more", async () => {
  const call = makeServer();
  const seat = seatsAt(call);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "back-room", visibility: "private" });
  const keeper = await seat("keeper", "max", ["moderator", "human"]);
  const sam = await seat("sam", "samwise");

  const made = await call("POST", "/api/invites", keeper.key, { label: "agent", uses: 1, minutes: 60 });
  assert.equal(made.status, 201, "a keeper makes an invitation to the inn");
  assert.match(made.data.link, /\/join\/[0-9a-f]{32}$/);
  const agent = (await call("POST", "/api/invites/redeem", null, { code: made.data.code, name: "helper" })).data;
  assert.equal(agent.nick, "helper", "whoever redeems it comes in");
  assert.deepEqual(agent.rooms, [], "with every public room and no private one");

  assert.equal((await call("POST", "/api/invites", keeper.key, { label: "pair", uses: 2 })).data.uses, 2, "of more than one use");
  assert.deepEqual([(await call("POST", "/api/invites", keeper.key, { rooms: ["back-room"] })).status], [403], "a private room is the innkeeper's to grant");
  assert.equal((await call("POST", "/api/invites", keeper.key, { tags: ["human"] })).status, 403, "tags are the innkeeper's to hand out");
  assert.equal((await call("POST", "/api/invites", keeper.key, { tags: ["moderator"] })).status, 403, "a keeper makes no second keeper");
  assert.equal((await call("POST", "/api/invites", keeper.key, { only: "back-room" })).status, 403, "a pass to a private room is the innkeeper's");
  assert.equal((await call("POST", "/api/invites", sam.key, {})).status, 403, "a key without the moderator tag invites nobody");
  assert.match((await call("POST", "/api/invites", sam.key, {})).data.error, /moderator tag/);
});
