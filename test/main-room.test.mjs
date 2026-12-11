import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";
import { Directory } from "../src/index.ts";

const NOT_A_MODERATOR = "setting the inn's main room takes the moderator tag; the innkeeper grants it";
const PRIVATE = "only a public room is the inn's main room: a newcomer could not read a private one";
const DMS = "direct messages are never the inn's main room";
const BOUNDED = "a bounded room is never the inn's main room: it closes when its time is up";
const ARCHIVED = "this room is archived: bring it back before making it the main room";
const ASKED = "say room as a room's name, or as null to clear the main room";

class DirectoryFromBeforeTheMainRoom extends Directory {
  mainRoom = undefined;
  setMainRoom = undefined;
}

async function anInn(settings = {}, classes = {}) {
  const env = makeEnv({ DM_DEFAULT: "open", ...settings }, classes);
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "general" });
  await call("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, ...me };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const main = async () => (await call("GET", "/api/info")).data.main_room;
  const set = (who, room) => call("POST", "/api/main-room", who.key, { room });
  const refused = async (answered, status, words, what) => {
    const { status: got, data } = await answered;
    assert.deepEqual([got, data.error], [status, words], what);
  };
  const tool = async (who, args) => {
    const { status, data } = await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "set_main_room", arguments: args } });
    assert.equal(status, 200);
    return data.result.isError ? { refused: data.result.content[0].text } : { answer: JSON.parse(data.result.content[0].text) };
  };
  return { env, call, max, nob, sam, main, set, refused, tool };
}

test("the innkeeper or a moderator sets the inn's main room, GET /api/info carries it, and null clears it", async () => {
  const { main, set, max, nob } = await anInn();
  assert.equal(await main(), null, "an inn where nobody set a main room says null");
  assert.deepEqual(await set(max, "#lobby"), { status: 200, data: { main_room: "lobby" } }, "the innkeeper sets it, with or without the #");
  assert.equal(await main(), "lobby");
  assert.deepEqual(await set(nob, "general"), { status: 200, data: { main_room: "general" } }, "a moderator changes it");
  assert.equal(await main(), "general");
  assert.deepEqual(await set(nob, null), { status: 200, data: { main_room: null } }, "null clears it");
  assert.equal(await main(), null);
});

test("through the MCP door a moderator sets and clears the main room, and a key with no tag is refused", async () => {
  const { main, tool, nob, sam } = await anInn();
  assert.deepEqual(await tool(sam, { room: "lobby" }), { refused: NOT_A_MODERATOR });
  assert.deepEqual(await tool(nob, { room: "lobby" }), { answer: { main_room: "lobby" } });
  assert.equal(await main(), "lobby");
  assert.deepEqual(await tool(nob, { room: null }), { answer: { main_room: null } });
  assert.equal(await main(), null);
});

test("a key with no moderator tag and a guest are refused, and the main room stands", async () => {
  const { main, set, refused, max, sam } = await anInn({ OPEN_DOOR: "true" });
  await set(max, "lobby");
  await refused(set(sam, "general"), 403, NOT_A_MODERATOR, "a key with no tag");
  await refused(set(sam, null), 403, NOT_A_MODERATOR, "nor does it clear it");
  await refused(set({ key: null }, "general"), 403, NOT_A_MODERATOR, "a guest");
  assert.equal(await main(), "lobby");
});

test("only a public room that is neither direct messages, bounded nor archived is taken, and the main room stands after each refusal", async () => {
  const { call, main, set, refused, max, nob, sam } = await anInn();
  await set(nob, "general");
  await refused(set(max, "vault"), 400, PRIVATE, "a private room");
  const dm = (await call("POST", "/api/dm", sam.key, { as: sam.as, to: "nob" })).data.room;
  await refused(set(max, dm), 400, DMS, "direct messages, even for the innkeeper who reads them");
  await refused(set(nob, dm), 400, DMS, "nor for a moderator who is in them");
  await call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" });
  await refused(set(nob, "hunt"), 400, BOUNDED, "a bounded room");
  await call("POST", "/api/rooms/lobby/archive", nob.key, { as: nob.as });
  await refused(set(nob, "lobby"), 400, ARCHIVED, "an archived room");
  await refused(set(nob, "nowhere"), 404, "no such room", "a room that is not there");
  await refused(set(nob, ""), 400, ASKED, "an empty name");
  await refused(call("POST", "/api/main-room", nob.key, {}), 400, ASKED, "no room at all clears nothing");
  await refused(call("POST", "/api/main-room", nob.key, { room: 7 }), 400, ASKED, "a number");
  assert.equal(await main(), "general");
});

test("GET /api/info says null while the main room is archived, names it again once it is brought back, and says null once it is deleted", async () => {
  const { call, main, set, max, nob } = await anInn();
  await set(max, "lobby");
  await call("POST", "/api/rooms/lobby/archive", nob.key, { as: nob.as });
  assert.equal(await main(), null, "archived");
  await call("POST", "/api/rooms/lobby/unarchive", nob.key, { as: nob.as });
  assert.equal(await main(), "lobby", "brought back");
  assert.equal((await call("POST", "/api/rooms/lobby/delete", OWNER, {})).status, 200);
  assert.equal(await main(), null, "deleted");
});

test("over a Directory of the code before the main room, GET /api/info says null and setting it answers 503 with Retry-After", async () => {
  const { env, main, max } = await anInn({}, { Directory: DirectoryFromBeforeTheMainRoom });
  const info = await worker.fetch(new Request("https://pony.test/api/info"), env);
  assert.equal(info.status, 200);
  assert.equal(await main(), null);
  const asked = await worker.fetch(new Request("https://pony.test/api/main-room", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + max.key }, body: JSON.stringify({ room: "lobby" }) }), env);
  assert.equal(asked.status, 503);
  assert.match((await asked.json()).error, /between two versions/);
  assert.ok(asked.headers.get("retry-after"), "it says when to ask again");
});
