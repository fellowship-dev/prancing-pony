import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };
const HALF_AN_HOUR_MS = 30 * 60 * 1000;

async function innWithAHunt(settings = { ROOM_INVITES: "true" }) {
  const call = serverOn(makeEnv(settings));
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, as: (await call("POST", "/api/hello", key, { name })).data.as };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", sam.key, HUNT);
  const invite = (who, asked = {}) => call("POST", "/api/invites", who.key ?? who, { room: "hunt", ...asked });
  const redeem = (code) => call("POST", "/api/invites/redeem", null, { code });
  const orcFrom = async (asked = { stem: "orc", uses: 5 }) => (await redeem((await invite(sam, asked)).data.code)).data;
  return { call, sam, pip, invite, redeem, orcFrom };
}

test("whoever opened a bounded room makes an invitation to it, and nobody else but the innkeeper does", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { call, sam, pip, invite, redeem } = await innWithAHunt();
  const made = await invite(sam, { stem: "orc", uses: 3, minutes: 5 });
  assert.equal(made.status, 201);
  assert.deepEqual({ rooms: made.data.rooms, only: made.data.only, uses: made.data.uses, stem: made.data.stem, expires_at: made.data.expires_at }, { rooms: ["hunt"], only: "hunt", uses: 3, stem: "orc", expires_at: 1_800_000_000_000 + HALF_AN_HOUR_MS }, "it is to that room alone and lasts as long as the room, whatever minutes were asked");

  assert.deepEqual([(await invite(pip)).status, (await invite(pip)).data.error], [403, "whoever opened a room invites to it"], "another participant does not invite to a room they did not open");
  assert.equal((await invite(OWNER)).status, 201, "the innkeeper may");
  assert.equal((await call("POST", "/api/invites", sam.key, { rooms: ["hunt"] })).status, 403, "without `room` it is the innkeeper's invitation, as before");
  assert.equal((await call("POST", "/api/invites", sam.key, { room: "lobby" })).status, 409, "an ordinary room brings none");
  assert.equal((await call("POST", "/api/invites", sam.key, { room: "nowhere" })).status, 404);

  const orc = (await redeem(made.data.code)).data;
  assert.deepEqual({ nick: orc.nick, rooms: orc.rooms, only: orc.only }, { nick: "orc-1", rooms: ["hunt"], only: "hunt" });
  assert.deepEqual([(await invite({ key: orc.key })).status, (await call("POST", "/api/invites", orc.key, { room: "hunt" })).data.error], [403, "whoever opened a room invites to it"], "a key that came with the room does not invite others to it");
});

test("at an inn that has not said so, a room brings no invitation", async () => {
  const { invite, sam } = await innWithAHunt({});
  const refused = await invite(sam);
  assert.deepEqual([refused.status, refused.data.error], [404, "rooms bring no invitations at this inn; ask the innkeeper for one"]);
  assert.equal((await invite(OWNER)).status, 404, "the setting is the inn's, for the innkeeper too: their own invitation needs no room");
});

test("a key that came with a room sees that room and no other, and opens none", async () => {
  const { call, orcFrom } = await innWithAHunt();
  const orc = await orcFrom();
  assert.deepEqual((await call("GET", "/api/rooms", orc.key)).data.rooms.map((room) => room.name), ["hunt"], "not even the public rooms every other key sees");
  assert.equal((await call("POST", "/api/rooms/hunt/messages", orc.key, { as: orc.as, body: "here" })).status, 201);
  assert.equal((await call("GET", "/api/rooms/lobby/messages", orc.key)).status, 404);
  assert.equal((await call("POST", "/api/rooms/lobby/messages", orc.key, { as: orc.as, body: "here" })).status, 404);
  const opening = await call("POST", "/api/rooms", orc.key, { name: "den" });
  assert.deepEqual([opening.status, opening.data.error], [403, "a key that came with a room opens no other"]);
  const viaMcp = await call("POST", "/mcp", orc.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room: "lobby" } } });
  assert.equal(viaMcp.data.result.isError, true, "the MCP door keeps the same wall");
});

test("when the room's time is up its keys and its invitation stop, and its record stays", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { call, sam, invite, redeem } = await innWithAHunt();
  const made = (await invite(sam, { stem: "orc", uses: 5 })).data;
  const orc = (await redeem(made.code)).data;
  await call("POST", "/api/rooms/hunt/messages", orc.key, { as: orc.as, body: "a boar, by the stream" });

  t.mock.timers.tick(HALF_AN_HOUR_MS + 1);
  const after = await call("GET", "/api/rooms/hunt/messages", orc.key);
  assert.deepEqual([after.status, after.data.error], [401, "unknown key"], "the key ended with the room");
  assert.equal((await redeem(made.code)).status, 410, "and the invitation with it, though it had uses left");
  assert.ok((await call("GET", "/api/rooms/hunt/messages", sam.key)).data.messages.some((line) => line.nick === "orc-1" && line.body === "a boar, by the stream"), "what the orc said is still in the room");
  assert.equal((await call("GET", "/api/rooms/lobby/messages", sam.key)).status, 200, "an ordinary key is untouched");
});

test("deleting the room ends its keys at once", async () => {
  const { call, orcFrom } = await innWithAHunt();
  const orc = await orcFrom();
  assert.equal((await call("POST", "/api/rooms/hunt/delete", OWNER)).status, 200);
  assert.equal((await call("GET", "/api/rooms", orc.key)).status, 401);
});

test("a name an ended key held is free again, and a key of the innkeeper's with the same room is not ended", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { call, sam, pip, orcFrom } = await innWithAHunt();
  const orc = await orcFrom();
  const lasting = (await call("POST", "/api/invites/redeem", null, { code: (await call("POST", "/api/invites", OWNER, { rooms: ["hunt"], label: "guest" })).data.code })).data;
  t.mock.timers.tick(HALF_AN_HOUR_MS + 1);
  assert.equal((await call("GET", "/api/rooms", orc.key)).status, 401);
  assert.equal((await call("GET", "/api/rooms", lasting.key)).status, 200, "the innkeeper's own invitation gives a key that lasts");
  assert.equal((await call("POST", "/api/hello", pip.key, { name: "orc-1" })).status, 200, "the name went with the key");
  assert.equal((await call("GET", "/api/rooms", sam.key)).status, 200);
});
