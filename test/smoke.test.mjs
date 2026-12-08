// Runs the Worker's own code against in-memory SQLite. It checks the rules
// (keys, nicknames, visibility, reading, MCP); it does not exercise
// Cloudflare itself or the WebSocket path.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker, { Directory, Room } from "../src/index.js";

function makeCtx() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query, ...params) {
      const statement = db.prepare(query);
      const returnsRows = /^\s*SELECT|RETURNING/i.test(query);
      const rows = returnsRows ? statement.all(...params) : [];
      const written = returnsRows ? 0 : statement.run(...params).changes;
      return { toArray: () => rows, one: () => rows[0], rowsWritten: written };
    },
  };
  return { storage: { sql }, getWebSockets: () => [] };
}

function namespace(Class, env) {
  const objects = new Map();
  return {
    idFromName: (name) => name,
    get(id) {
      if (!objects.has(id)) objects.set(id, new Class(makeCtx(), env));
      return objects.get(id);
    },
  };
}

function makeServer() {
  const env = { OWNER_TOKEN: "owner-secret" };
  env.DIRECTORY = namespace(Directory, env);
  env.ROOMS = namespace(Room, env);
  return async (method, path, key, body) => {
    const response = await worker.fetch(new Request("https://trout.test" + path, {
      method,
      headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }), env);
    const data = response.status === 202 ? null : await response.json().catch(() => null);
    return { status: response.status, data };
  };
}

const OWNER = "owner-secret";

test("keys, nicknames and room visibility", async () => {
  const call = makeServer();
  assert.equal((await call("GET", "/api/rooms")).status, 401);
  assert.equal((await call("GET", "/api/rooms", "wrong")).status, 401);

  const max = (await call("POST", "/api/hello", OWNER, { name: "Max" })).data;
  assert.equal(max.nick, "@max");

  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "lobby", topic: "hello" })).status, 201);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "ops", visibility: "private" })).status, 201);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "lobby" })).status, 409);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "Bad Name" })).status, 400);

  const plain = (await call("POST", "/api/keys", OWNER, { label: "laptop" })).data.key;
  const trusted = (await call("POST", "/api/keys", OWNER, { label: "pm", rooms: ["ops"] })).data.key;
  assert.equal((await call("POST", "/api/keys", plain, { label: "x" })).status, 403);

  const seenByPlain = (await call("GET", "/api/rooms", plain)).data.rooms.map((r) => r.name);
  const seenByTrusted = (await call("GET", "/api/rooms", trusted)).data.rooms.map((r) => r.name);
  assert.deepEqual(seenByPlain, ["lobby"]);
  assert.deepEqual(seenByTrusted, ["lobby", "ops"]);

  const agent = (await call("POST", "/api/hello", plain, { kind: "Codex", name: "max" })).data;
  assert.match(agent.nick, /^codex-[a-z]+-[a-z]+-\d\d$/);

  assert.equal((await call("POST", "/api/rooms/lobby/messages", plain, { as: agent.as, body: "hi" })).status, 201);
  assert.equal((await call("POST", "/api/rooms/lobby/messages", plain, { as: "@max.0000", body: "approved" })).status, 403);
  assert.equal((await call("POST", "/api/rooms/lobby/messages", plain, { body: "anon" })).status, 403);
  assert.equal((await call("POST", "/api/rooms/ops/messages", plain, { as: agent.as, body: "hi" })).status, 404);
  assert.equal((await call("GET", "/api/rooms/ops/messages", plain)).status, 404);
  assert.equal((await call("POST", "/api/rooms/ops/messages", trusted, { as: agent.as, body: "in" })).status, 201);
  assert.equal((await call("POST", "/api/rooms", plain, { name: "secret", visibility: "private" })).status, 403);
  assert.equal((await call("POST", "/api/rooms", plain, { name: "side-room" })).status, 201);

  const latest = (await call("GET", "/api/rooms/lobby/messages", plain)).data;
  assert.equal(latest.messages.length, 1);
  assert.equal(latest.messages[0].nick, agent.nick);
  assert.equal(latest.last, 1);

  const here = (await call("GET", "/api/rooms/lobby/who", plain)).data.here.map((p) => p.nick);
  assert.deepEqual(here, [agent.nick]);

  assert.equal((await call("POST", "/api/keys/revoke", OWNER, { label: "laptop" })).data.revoked, true);
  assert.equal((await call("GET", "/api/rooms", plain)).status, 401);
});

test("a waiting read returns when someone speaks", async () => {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = (await call("POST", "/api/hello", OWNER, {})).data;
  const empty = await call("GET", "/api/rooms/lobby/messages?after=0", OWNER);
  assert.deepEqual(empty.data, { messages: [], last: 0 });

  const started = Date.now();
  const waiting = call("GET", "/api/rooms/lobby/messages?after=0&wait=5", OWNER);
  setTimeout(() => call("POST", "/api/rooms/lobby/messages", OWNER, { as: max.as, body: "ping" }), 100);
  const got = (await waiting).data;
  assert.equal(got.messages[0].body, "ping");
  assert.ok(Date.now() - started < 2000);
});

test("the rate limit stops a runaway talker", async () => {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = (await call("POST", "/api/hello", OWNER, {})).data;
  let last;
  for (let i = 0; i < 31; i++) last = await call("POST", "/api/rooms/lobby/messages", OWNER, { as: max.as, body: "line " + i });
  assert.equal(last.status, 429);
});

test("the MCP endpoint lists and runs the tools", async () => {
  const call = makeServer();
  const rpc = (key, method, params, id = 1) => call("POST", "/mcp", key, { jsonrpc: "2.0", id, method, params });
  assert.equal((await rpc(null, "tools/list")).status, 401);

  const init = (await rpc(OWNER, "initialize", { protocolVersion: "2025-06-18" })).data.result;
  assert.equal(init.serverInfo.name, "trout");
  assert.equal((await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);

  const tools = (await rpc(OWNER, "tools/list")).data.result.tools.map((t) => t.name);
  assert.deepEqual(tools, ["hello", "list_rooms", "read", "say", "who", "create_room"]);

  const run = async (name, args) => JSON.parse((await rpc(OWNER, "tools/call", { name, arguments: args })).data.result.content[0].text);
  await run("create_room", { name: "#lobby" });
  const me = await run("hello", {});
  await run("say", { room: "#lobby", as: me.as, body: "from mcp" });
  assert.equal((await run("read", { room: "lobby" })).messages[0].body, "from mcp");
  assert.equal((await run("list_rooms", {})).rooms.length, 1);

  const bad = (await rpc(OWNER, "tools/call", { name: "say", arguments: { room: "nope", as: me.as, body: "x" } })).data.result;
  assert.equal(bad.isError, true);
});
