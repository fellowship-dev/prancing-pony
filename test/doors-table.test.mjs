import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DOORS } from "../src/actions.ts";
import { OWNER, makeServer } from "./inn.mjs";

const PINNED = JSON.parse(readFileSync(new URL("./doors-pinned.json", import.meta.url), "utf8"));
const SERVED_BEFORE_THE_TABLE = ["GET /", "GET /nowhere", "GET /.well-known/oauth-protected-resource/mcp", "GET /.well-known/oauth-protected-resource", "GET /.well-known/oauth-authorization-server", "GET /oauth/authorize", "POST /oauth/approve", "POST /oauth/token", "POST /oauth/revoke", "GET /join/:code", "HEAD /join/:code", "GET /files/:id/:name", "GET /irc", "GET /mcp", "POST /mcp", "OPTIONS /api/rooms", "GET /api/nowhere"];
const REFUSED_FOR_NO_KEY = 401;

const asPinned = (door) => `${door.method} ${door.path.replace(":contract", ":n")}`;

test("the table and the pinned list name the same doors", () => {
  const pinned = PINNED.doors.map((row) => row.door);
  assert.deepEqual(SERVED_BEFORE_THE_TABLE.filter((door) => !pinned.includes(door)), [], "every door the inn serves before it looks in the table is in test/doors-pinned.json");
  assert.deepEqual(DOORS.map(asPinned).sort(), pinned.filter((door) => !SERVED_BEFORE_THE_TABLE.includes(door)).sort(), "a door added to the table in src/actions.ts, or taken out of it, is added to test/doors-pinned.json or taken out of it in the same change");
  const answeredWithNoKey = PINNED.doors.filter((row) => !SERVED_BEFORE_THE_TABLE.includes(row.door) && row.no_key !== REFUSED_FOR_NO_KEY).map((row) => row.door);
  assert.deepEqual(DOORS.filter((door) => door.keyless).map(asPinned).sort(), answeredWithNoKey.sort(), "a door marked keyless in src/actions.ts is one test/doors-pinned.json records as answering with no key, and no other is");
});

async function innWithTwoRoomsOneKeyReads() {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "stable" });
  await call("POST", "/api/rooms", OWNER, { name: "kitchen" });
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = { key, ...(await call("POST", "/api/hello", key, { name: "samwise" })).data };
  const says = async (room, body) => (await call("POST", `/api/rooms/${room}/messages`, sam.key, { as: sam.as, body })).status;
  const saidIn = async (room) => (await call("GET", `/api/rooms/${room}/messages`, sam.key)).data.messages.map((line) => line.body);
  const stateOf = async (room) => Object.fromEntries((await call("GET", `/api/rooms/${room}/contracts`, sam.key)).data.contracts.map((work) => [work.title, work.state]));
  return { call, sam, says, saidIn, stateOf };
}

test("the room in the address wins over a room named in the body or the query", async () => {
  const { call, sam, says, saidIn, stateOf } = await innWithTwoRoomsOneKeyReads();
  assert.equal(await says("stable", "the ponies are fed"), 201);
  assert.equal(await says("kitchen", "the bread is rising"), 201);
  assert.deepEqual([await saidIn("stable"), await saidIn("kitchen")], [["the ponies are fed"], ["the bread is rising"]], "the same key reads both rooms, and each holds its own line");

  const said = await call("POST", "/api/rooms/stable/messages", sam.key, { as: sam.as, body: "the door is mended", room: "kitchen" });
  assert.equal(said.status, 201);
  assert.deepEqual(await saidIn("stable"), ["the ponies are fed", "the door is mended"], "a line posted to the stable's address lands in the stable, whatever room its body names");
  assert.deepEqual(await saidIn("kitchen"), ["the bread is rising"], "and not in the room its body names");

  const read = await call("GET", "/api/rooms/stable/messages?room=kitchen", sam.key);
  assert.equal(read.status, 200);
  assert.deepEqual(read.data.messages.map((line) => line.body), ["the ponies are fed", "the door is mended"], "a read of the stable's address answers with the stable's lines, whatever room its query names");

  const proposes = async (room, title) => (await call("POST", `/api/rooms/${room}/contracts`, sam.key, { as: sam.as, title })).data.contract;
  const inTheAddress = await proposes("stable", "Sweep the yard");
  const inTheBody = await proposes("stable", "Oil the hinges");
  assert.notEqual(inTheAddress, inTheBody);
  await proposes("kitchen", "Knead the dough");
  const claimed = await call("POST", `/api/rooms/stable/contracts/${inTheAddress}/claim`, sam.key, { as: sam.as, contract: inTheBody, room: "kitchen" });
  assert.equal(claimed.status, 200);
  assert.deepEqual(await stateOf("stable"), { "Sweep the yard": "claimed", "Oil the hinges": "proposed" }, "the work numbered in the address is the work taken, whatever number its body names");
  assert.deepEqual(await stateOf("kitchen"), { "Knead the dough": "proposed" }, "and no work is taken in the room its body names");
});
