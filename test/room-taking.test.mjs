import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const MINUTE = 60_000;
const HUNT = { goal: "Feed the camp before nightfall", minutes: 600, reward: "meat" };
const SHARED = { one_taker: false, claim_minutes: 0 };

async function innWithTwoRooms(extra = {}) {
  const call = makeServer(extra);
  const seat = async (label, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: label })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: label, tag });
    return { key, as: me.as };
  };
  const sam = await seat("sam");
  const pip = await seat("pip");
  const nob = await seat("nob", ["moderator"]);
  await call("POST", "/api/rooms", OWNER, { name: "forge" });
  await call("POST", "/api/rooms", OWNER, { name: "kitchen" });
  const taking = async (room, who = sam) => (await call("GET", `/api/rooms/${room}/taking`, who.key)).data;
  const set = (room, who, how) => call("POST", `/api/rooms/${room}/taking`, who.key, how);
  const work = async (room) => (await call("POST", `/api/rooms/${room}/contracts`, nob.key, { as: nob.as, title: "Mend the stable door" })).data.contract;
  const claim = (room, who, n) => call("POST", `/api/rooms/${room}/contracts/${n}/claim`, who.key, { as: who.as });
  const listed = async (room, n) => (await call("GET", `/api/rooms/${room}/contracts`, sam.key)).data.contracts.find((c) => c.contract === n);
  const tool = async (who, args) => (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "room_taking", arguments: args } })).data.result;
  return { call, sam, pip, nob, taking, set, work, claim, listed, tool };
}

test("one taker a piece is a room's setting: with two rooms and one of them set, a second claim is refused only there", async () => {
  const { call, sam, pip, nob, taking, set, work, claim, listed } = await innWithTwoRooms();
  assert.deepEqual([await taking("forge"), await taking("kitchen")], [{ room: "forge", ...SHARED, may_change: false }, { room: "kitchen", ...SHARED, may_change: false }], "a room shares its work until someone says otherwise");
  assert.deepEqual((await set("forge", nob, { one_taker: true })).data, { room: "forge", one_taker: true, claim_minutes: 0 });
  assert.deepEqual([await taking("forge", pip), await taking("kitchen", pip)], [{ room: "forge", one_taker: true, claim_minutes: 0, may_change: false }, { room: "kitchen", ...SHARED, may_change: false }], "anyone who sees the room sees how its work is taken");

  const [inForge, inKitchen] = [await work("forge"), await work("kitchen")];
  assert.equal((await claim("forge", sam, inForge)).status, 200);
  assert.equal((await claim("kitchen", sam, inKitchen)).status, 200);
  const second = await claim("forge", pip, inForge);
  assert.deepEqual([second.status, second.data.error], [409, "sam has taken it; here one piece of work has one taker, until they let it go"]);
  assert.equal((await claim("kitchen", pip, inKitchen)).status, 200, "in the other room the same two share a piece as before");
  assert.deepEqual([(await listed("forge", inForge)).claimed_by, (await listed("kitchen", inKitchen)).claimed_by], [["sam"], ["sam", "pip"]]);

  const rooms = (await call("GET", "/api/rooms", sam.key)).data.rooms;
  assert.deepEqual(rooms.map((room) => [room.name, room.one_taker]), [["forge", true], ["kitchen", undefined]], "the room list carries it on the room that has it");

  assert.deepEqual((await set("forge", nob, { one_taker: false })).data, { room: "forge", ...SHARED });
  assert.equal((await claim("forge", pip, inForge)).status, 200, "turned off again, the piece is shared");
});

test("no setting of the inn gives work one taker", async () => {
  const { sam, pip, work, claim, taking } = await innWithTwoRooms({ ONE_TAKER: "true", CLAIM_MINUTES: "30" });
  assert.deepEqual(await taking("forge"), { room: "forge", ...SHARED, may_change: false });
  const n = await work("forge");
  await claim("forge", sam, n);
  assert.equal((await claim("forge", pip, n)).status, 200, "the inn's old switches are read by nothing");
});

test("a claim goes stale after the minutes of the room it is in, and of no other", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { sam, pip, nob, set, work, claim, listed } = await innWithTwoRooms();
  assert.deepEqual((await set("forge", nob, { one_taker: true, claim_minutes: 30 })).data, { room: "forge", one_taker: true, claim_minutes: 30 });
  assert.equal((await set("kitchen", nob, { one_taker: true })).status, 200);
  const [inForge, inKitchen] = [await work("forge"), await work("kitchen")];
  await claim("forge", sam, inForge);
  await claim("kitchen", sam, inKitchen);
  t.mock.timers.tick(29 * MINUTE);
  assert.equal((await claim("forge", pip, inForge)).status, 409, "inside the room's minutes the claim stands");
  t.mock.timers.tick(2 * MINUTE);
  assert.deepEqual([(await listed("forge", inForge)).stale, (await listed("kitchen", inKitchen)).stale], [true, undefined], "past them the list marks it stale, in the room that set minutes");
  assert.equal((await claim("forge", pip, inForge)).status, 200);
  assert.deepEqual((await listed("forge", inForge)).claimed_by, ["pip"], "whoever takes a stale piece holds it alone");
  assert.equal((await claim("kitchen", pip, inKitchen)).status, 409, "a room with one taker and no minutes keeps a claim until it is let go");

  assert.equal((await set("forge", nob, { one_taker: false, claim_minutes: 30 })).data.claim_minutes, 0, "minutes mean nothing where work is shared, so none are kept");
});

test("whoever opened a bounded room, a moderator or the innkeeper says how its work is taken, and nobody else", async () => {
  const { call, sam, pip, nob, taking, set } = await innWithTwoRooms();
  await call("POST", "/api/rooms", sam.key, { name: "hunt", ...HUNT });
  await call("POST", "/api/rooms", sam.key, { name: "den" });

  const refused = await set("forge", sam, { one_taker: true });
  assert.equal(refused.status, 403, "a plain key in a room it did not open");
  assert.match(refused.data.error, /changing how a room's work is taken takes the moderator tag/);
  assert.equal((await set("hunt", pip, { one_taker: true })).status, 403, "a plain key in a bounded room another opened");
  assert.equal((await set("den", sam, { one_taker: true })).status, 403, "opening a plain room gives no more say here than over its note");
  assert.deepEqual([await taking("forge"), await taking("hunt"), await taking("den")], [{ room: "forge", ...SHARED, may_change: false }, { room: "hunt", ...SHARED, may_change: true }, { room: "den", ...SHARED, may_change: false }], "a refusal changes nothing");

  assert.equal((await set("hunt", sam, { one_taker: true, claim_minutes: 5 })).status, 200, "the key that opened the bounded room");
  assert.equal((await set("den", nob, { one_taker: true })).status, 200, "a moderator, in any room");
  assert.equal((await set("forge", { key: OWNER }, { one_taker: true })).status, 200, "the innkeeper");
  assert.deepEqual(await taking("hunt", pip), { room: "hunt", one_taker: true, claim_minutes: 5, may_change: false });

  for (const unclear of [{}, { one_taker: "yes" }, { one_taker: 1 }, { claim_minutes: 30 }]) {
    assert.equal((await set("den", nob, unclear)).status, 400, `on or off is said as true or false: ${JSON.stringify(unclear)}`);
  }
  assert.deepEqual(await taking("den"), { room: "den", one_taker: true, claim_minutes: 0, may_change: false });
  assert.equal((await call("GET", "/api/rooms/nowhere/taking", sam.key)).status, 404);
  assert.equal((await set("nowhere", nob, { one_taker: true })).status, 404);
});

test("the guest of an open door reads how work is taken and does not change it", async () => {
  const { call, nob, set } = await innWithTwoRooms({ OPEN_DOOR: "true" });
  await set("forge", nob, { one_taker: true, claim_minutes: 30 });
  assert.deepEqual((await call("GET", "/api/rooms/forge/taking", null)).data, { room: "forge", one_taker: true, claim_minutes: 30, may_change: false });
  assert.equal((await call("POST", "/api/rooms/forge/taking", null, { one_taker: false })).status, 403);
});

test("a room deleted and opened again under the same name shares its work again", async () => {
  const { call, nob, taking, set } = await innWithTwoRooms();
  await set("forge", nob, { one_taker: true, claim_minutes: 30 });
  assert.equal((await call("POST", "/api/rooms/forge/delete", OWNER, {})).status, 200);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "forge" })).status, 201);
  assert.deepEqual(await taking("forge"), { room: "forge", ...SHARED, may_change: false });
});

test("the MCP room_taking tool shows and changes it as HTTP does, for the same callers", async () => {
  const { sam, pip, nob, taking, work, claim, tool } = await innWithTwoRooms();
  const facts = (result) => JSON.parse(result.content[0].text);
  assert.deepEqual(facts(await tool(sam, { room: "#forge" })), { room: "forge", ...SHARED, may_change: false });
  const refused = await tool(sam, { room: "forge", one_taker: true });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /changing how a room's work is taken takes the moderator tag/);
  assert.deepEqual(facts(await tool(nob, { room: "forge", one_taker: true, claim_minutes: 45 })), { room: "forge", one_taker: true, claim_minutes: 45 });
  assert.deepEqual(await taking("forge"), { room: "forge", one_taker: true, claim_minutes: 45, may_change: false }, "what the tool set is what HTTP reads");
  assert.deepEqual(facts(await tool(pip, { room: "forge" })), { room: "forge", one_taker: true, claim_minutes: 45, may_change: false });
  assert.deepEqual(facts(await tool(pip, { room: "kitchen" })), { room: "kitchen", ...SHARED, may_change: false });

  const n = await work("forge");
  await claim("forge", sam, n);
  assert.equal((await claim("forge", pip, n)).status, 409, "and the room then holds to it");
  assert.equal((await tool(nob, { room: "forge", one_taker: true, claim_minutes: -1 })).isError, true);
});
