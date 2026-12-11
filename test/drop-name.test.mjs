import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WALL = [403, 404];

async function innWhereSamHoldsTwoNames() {
  const call = serverOn(makeEnv());
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const keyOf = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const seatOn = async (key, name) => ({ key, ...(await call("POST", "/api/hello", key, { name })).data });
  const samKey = await keyOf("sam");
  const samwise = await seatOn(samKey, "samwise");
  const gardener = await seatOn(samKey, "gardener");
  const pip = await seatOn(await keyOf("pip"), "pippin");
  const drop = (key, name) => call("POST", "/api/names/drop", key, { name });
  const namesOf = async (key) => (await call("GET", "/api/names", key)).data.names;
  return { call, keyOf, seatOn, samKey, samwise, gardener, pip, drop, namesOf };
}

test("a key gives up one of its names: it no longer speaks as it, and keeps the others", async () => {
  const { call, samKey, gardener, drop, namesOf } = await innWhereSamHoldsTwoNames();
  assert.deepEqual((await namesOf(samKey)).sort(), ["gardener", "samwise"]);
  const dropped = await drop(samKey, "Gardener");
  assert.equal(dropped.status, 200, JSON.stringify(dropped.data));
  assert.deepEqual(dropped.data, { dropped: "gardener", names: ["samwise"] }, "the answer names the name dropped and the names the key still holds");
  assert.deepEqual(await namesOf(samKey), ["samwise"]);
  assert.equal((await call("POST", "/api/rooms/lobby/messages", samKey, { as: gardener.as, body: "still me" })).status, 403, "the `as` of a dropped name opens nothing");
});

test("a dropped name stays held: neither the key that dropped it nor another takes it with hello, and the innkeeper gives it to a key", async () => {
  const { call, keyOf, samKey, drop, namesOf } = await innWhereSamHoldsTwoNames();
  assert.equal((await drop(samKey, "gardener")).status, 200);
  assert.equal((await call("POST", "/api/hello", samKey, { name: "gardener" })).status, 409, "the key that dropped it does not take it back");
  const merry = await keyOf("merry");
  assert.equal((await call("POST", "/api/hello", merry, { name: "gardener" })).status, 409, "nobody else takes it");
  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "gardener", to: "merry" })).status, 200, "the innkeeper gives it to a key");
  assert.deepEqual(await namesOf(merry), ["gardener"]);
});

test("a key keeps its last name, and drops only a name it holds", async () => {
  const { call, samKey, pip, drop, namesOf } = await innWhereSamHoldsTwoNames();
  const last = await drop(pip.key, "pippin");
  assert.equal(last.status, 409);
  assert.match(last.data.error, /last name your key holds/);
  assert.deepEqual(await namesOf(pip.key), ["pippin"]);
  assert.equal((await drop(pip.key, "samwise")).status, 404, "another key's name is not this key's to drop");
  assert.equal((await drop(samKey, "nobody")).status, 404);
  assert.deepEqual((await namesOf(samKey)).sort(), ["gardener", "samwise"], "and nothing was dropped");
  assert.equal((await call("POST", "/api/hello", OWNER, { name: "boss" })).status, 200);
  assert.equal((await drop(OWNER, "@boss")).status, 403, "the innkeeper's names are not dropped");
  assert.equal((await drop(null, "gardener")).status, 401);
});

test("a dropped name leaves its direct messages, which the other still reads, and its friends; nobody opens new ones to it", async () => {
  const { call, samKey, gardener, pip, drop } = await innWhereSamHoldsTwoNames();
  assert.equal((await call("POST", "/api/friends", samKey, { as: gardener.as, name: "pippin" })).status, 200);
  assert.equal((await call("POST", "/api/friends/answer", pip.key, { as: pip.as, name: "gardener", accept: true })).status, 200);
  const { room } = (await call("POST", "/api/dm", samKey, { as: gardener.as, to: "pippin" })).data;
  assert.equal((await call("POST", `/api/rooms/${room}/messages`, samKey, { as: gardener.as, body: "between us" })).status, 201);

  assert.equal((await drop(samKey, "gardener")).status, 200);
  assert.ok(WALL.includes((await call("GET", `/api/rooms/${room}/messages`, samKey)).status), "the key that dropped the name no longer reads its direct messages");
  const read = await call("GET", `/api/rooms/${room}/messages`, pip.key);
  assert.deepEqual(read.data.messages.map((line) => line.body), ["between us"], "the other still reads what was said");
  assert.equal((await call("POST", `/api/rooms/${room}/messages`, pip.key, { as: pip.as, body: "gardener?" })).status, 403, "and writes no more to a name that left");
  assert.deepEqual((await call("GET", `/api/friends?as=${encodeURIComponent(pip.as)}`, pip.key)).data.friends, [], "the friendship went with the name");
  assert.equal((await call("POST", "/api/dm", pip.key, { as: pip.as, to: "gardener" })).status, 404, "nobody holds the name to write to");
});

test("nobody removes or tags a dropped name as if a person held it", async () => {
  const { call, keyOf, seatOn, samKey, drop } = await innWhereSamHoldsTwoNames();
  const nob = await seatOn(await keyOf("nob"), "nob");
  assert.equal((await call("POST", "/api/tags", OWNER, { name: "nob", tag: "moderator" })).status, 201);
  assert.equal((await drop(samKey, "gardener")).status, 200);
  assert.equal((await call("POST", "/api/people/remove", nob.key, { as: nob.as, name: "gardener" })).status, 404);
  assert.equal((await call("POST", "/api/tags", OWNER, { name: "gardener", tag: "moderator" })).status, 404);
  assert.equal((await call("POST", "/api/rooms/lobby/messages", samKey, { as: (await call("POST", "/api/hello", samKey, { name: "samwise" })).data.as, body: "still here" })).status, 201, "the key itself was not removed");
});

test("through the MCP door a key drops one of its names with drop_name", async () => {
  const { call, samKey, pip, namesOf } = await innWhereSamHoldsTwoNames();
  const tool = async (key, args) => (await call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "drop_name", arguments: args } })).data.result;
  const answered = await tool(samKey, { name: "gardener" });
  assert.notEqual(answered.isError, true, answered.content[0].text);
  assert.deepEqual(JSON.parse(answered.content[0].text), { dropped: "gardener", names: ["samwise"] });
  assert.deepEqual(await namesOf(samKey), ["samwise"]);
  const refused = await tool(pip.key, { name: "pippin" });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /last name your key holds/);
});
