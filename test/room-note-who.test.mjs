import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const HUNT = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

async function inn() {
  const call = makeServer();
  const seat = async (label, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: label })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: label, tag });
    return { key, as: me.as };
  };
  const sam = await seat("sam");
  const pip = await seat("pip");
  const nob = await seat("nob", ["moderator"]);
  await call("POST", "/api/rooms", OWNER, { name: "plain" });
  await call("POST", "/api/rooms", sam.key, { name: "hunt", ...HUNT });
  const set = (room, who, body) => call("POST", `/api/rooms/${room}/note`, who.key, { as: who.as, body });
  const mcpSet = async (room, who, body) => (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "room_note", arguments: { room, as: who.as, body } } })).data.result;
  return { call, sam, pip, nob, set, mcpSet };
}

test("a plain key does not replace a room's note over HTTP", async () => {
  const { call, sam, set } = await inn();
  const refused = await set("plain", sam, "mine now");
  assert.equal(refused.status, 403);
  assert.match(refused.data.error, /replacing a room's note takes the moderator tag/);
  assert.equal((await call("GET", "/api/rooms/plain/note", sam.key)).data.note, "", "and everyone still reads it");
});

test("a moderator and the innkeeper replace a note, in a plain room and a bounded one", async () => {
  const { call, nob, set } = await inn();
  assert.equal((await set("plain", nob, "from the moderator")).status, 200);
  assert.equal((await set("hunt", nob, "from the moderator again")).status, 200);
  const owner = (await call("POST", "/api/hello", OWNER, { name: "innkeeper-hand" })).data;
  assert.equal((await call("POST", "/api/rooms/plain/note", OWNER, { as: owner.as, body: "from the innkeeper" })).status, 200);
  assert.equal((await call("GET", "/api/rooms/plain/note", OWNER)).data.note, "from the innkeeper");
});

test("whoever opened a bounded room replaces its note, and another key does not", async () => {
  const { call, sam, pip, set } = await inn();
  assert.equal((await set("hunt", sam, "the camp is north")).status, 200, "the key that opened the bounded room");
  assert.equal((await set("hunt", pip, "the camp is south")).status, 403, "another key");
  assert.equal((await call("GET", "/api/rooms/hunt/note", pip.key)).data.note, "the camp is north", "anyone reads it");
});

test("opening a plain room does not make its opener the one who writes the note", async () => {
  const { call, sam, pip, nob } = await inn();
  assert.equal((await call("POST", "/api/rooms", sam.key, { name: "mine" })).status, 201);
  assert.equal((await call("POST", "/api/rooms/mine/note", sam.key, { as: sam.as, body: "x" })).status, 403);
  assert.equal((await call("POST", "/api/rooms/mine/note", nob.key, { as: nob.as, body: "x" })).status, 200);
  assert.equal((await call("GET", "/api/rooms/mine/note", pip.key)).data.by, "nob");
});

test("the MCP room_note tool refuses a plain key as HTTP does and lets a moderator in", async () => {
  const { call, sam, pip, nob, mcpSet } = await inn();
  const refused = await mcpSet("plain", sam, "mine now");
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /replacing a room's note takes the moderator tag/);
  assert.equal((await mcpSet("plain", nob, "from the moderator")).isError, undefined);
  assert.equal((await mcpSet("hunt", pip, "no")).isError, true);
  assert.equal((await mcpSet("hunt", sam, "yes")).isError, undefined);
  assert.equal((await call("GET", "/api/rooms/hunt/note", OWNER)).data.note, "yes");
});
