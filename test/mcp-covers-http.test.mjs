import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const INDEX = source("index.ts");
const MCP = source("mcp.ts");

// Every HTTP route, read from src/index.ts: the switch's cases, the routes
// tested one by one before it, and the three that are matched by pattern.
function httpRoutes() {
  const routes = new Set();
  for (const [, method, path] of INDEX.matchAll(/case "(GET|POST) (\/api\/[^"]+)"/g)) routes.add(`${method} ${path}`);
  for (const [, path, method] of INDEX.matchAll(/path === "(\/api\/[^"]+)"(?: && method === "(GET|POST)")?/g)) routes.add(`${method || "GET"} ${path}`);
  const contract = INDEX.match(/contracts\(\?:\\\/\(\\d\+\)\\\/\(([a-z|]+)\)\)\?\$/);
  assert.ok(contract, "src/index.ts still routes /contracts by a pattern this test can read; if it moved, teach the test where");
  routes.add("GET /api/rooms/:room/contracts");
  routes.add("POST /api/rooms/:room/contracts");
  for (const step of contract[1].split("|")) routes.add(`POST /api/rooms/:room/contracts/:n/${step}`);
  const hiding = INDEX.match(/messages\\\/\(\\d\+\)\\\/\(([a-z|]+)\)\$/);
  assert.ok(hiding, "src/index.ts still routes hide and show by a pattern this test can read; if it moved, teach the test where");
  for (const step of hiding[1].split("|")) routes.add(`POST /api/rooms/:room/messages/:line/${step}`);
  if (INDEX.includes('room[2] === "ws"')) routes.add("GET /api/rooms/:room/ws");
  return [...routes].sort();
}

// Every MCP tool, read from src/mcp.ts: each is declared as `name: "..."`.
function mcpTools() {
  return [...MCP.matchAll(/^ {4}name: "([a-z_]+)"/gm)].map((found) => found[1]).sort();
}

const tool = (name) => ({ tool: name });
const none = (reason) => ({ none: reason });

// A route is answered by a tool, or says why it has none. A new route is
// decided here before it ships.
const COVERAGE = {
  "POST /api/hello": tool("hello"),
  "GET /api/rooms": tool("list_rooms"),
  "POST /api/rooms": tool("create_room"),
  "GET /api/rooms/:room/messages": tool("read"),
  "POST /api/rooms/:room/messages": tool("say"),
  "GET /api/rooms/:room/search": tool("search"),
  "POST /api/rooms/:room/reactions": tool("react"),
  "GET /api/rooms/:room/note": tool("room_note"),
  "POST /api/rooms/:room/note": tool("room_note"),
  "GET /api/rooms/:room/taking": tool("room_taking"),
  "POST /api/rooms/:room/taking": tool("room_taking"),
  "GET /api/rooms/:room/who": tool("who"),
  "GET /api/rooms/:room/board": tool("board"),
  "POST /api/rooms/:room/leave": tool("leave"),
  "GET /api/rooms/:room/contracts": tool("contracts"),
  "POST /api/rooms/:room/contracts": tool("propose"),
  "POST /api/rooms/:room/contracts/:n/value": tool("value"),
  "POST /api/rooms/:room/contracts/:n/claim": tool("claim"),
  "POST /api/rooms/:room/contracts/:n/release": tool("release"),
  "POST /api/rooms/:room/contracts/:n/proof": tool("prove"),
  "POST /api/rooms/:room/contracts/:n/accept": tool("accept"),
  "POST /api/rooms/:room/contracts/:n/reject": tool("reject"),
  "POST /api/rooms/:room/contracts/:n/cancel": tool("cancel"),
  "POST /api/rooms/:room/messages/:line/hide": tool("hide_line"),
  "POST /api/rooms/:room/messages/:line/show": tool("show_line"),
  "GET /api/pints": tool("pints"),
  "POST /api/pints/give": tool("give"),
  "POST /api/status": tool("status"),
  "POST /api/display": tool("display_name"),
  "POST /api/invites": tool("invite"),
  "GET /api/names": tool("names"),
  "GET /api/gravestones": tool("gravestones"),
  "POST /api/rooms/:room/close": tool("close_room"),
  "POST /api/names/move": tool("move_name"),
  "POST /api/people/remove": tool("remove_someone"),

  "GET /api/rooms/:room/ws": none("a live socket, which a tool call cannot hold open; a tool reads with read"),
  "POST /api/rooms/:room/import": none("a bulk copy of records between inns, run by the innkeeper from a command line"),
  "POST /api/rooms/:room/delete": none("removing a room is the innkeeper's, and an agent does not hold that power"),
  "POST /api/invites/redeem": none("redeeming an invitation is what gives a caller a key, so it comes before any tool"),
  "GET /api/info": none("describes the inn to a client before it has a key"),
  "GET /api/status": none("reading one's own status, which list_rooms and who already show"),
  "GET /api/display": none("reading one's own display name, which who already shows"),
  "POST /api/pints/brew": none("brewing pints is the innkeeper's, and an agent does not hold that power"),
  "POST /api/files": none("an upload of bytes, which a JSON tool call does not carry"),
  "POST /api/files/remove": none("removing an upload goes with uploading it"),
  "POST /api/transcribe": none("turns audio into text for the browser"),
  "GET /api/push/key": none("browser push, for a person's own device"),
  "POST /api/push/subscribe": none("browser push, for a person's own device"),
  "POST /api/push/unsubscribe": none("browser push, for a person's own device"),
  "GET /api/tags": none("who holds which tag is the innkeeper's to read and change; an agent does not manage tags"),
  "POST /api/tags": none("granting a tag is the innkeeper's, and an agent does not hold that power"),
  "POST /api/tags/revoke": none("revoking a tag is the innkeeper's, and an agent does not hold that power"),
  "GET /api/keys": none("keys are made and ended by the innkeeper, and a tool never handles one"),
  "POST /api/keys": none("keys are made and ended by the innkeeper, and a tool never handles one"),
  "POST /api/keys/revoke": none("keys are made and ended by the innkeeper, and a tool never handles one"),
};

test("every HTTP route has an MCP tool or a stated reason it has none", () => {
  const unplaced = httpRoutes().filter((route) => !(route in COVERAGE));
  assert.deepEqual(unplaced, [], "a new route needs a tool in src/mcp.ts, or a reason written beside the others in COVERAGE that it has none");
});

test("every route in the table still exists, so a reason does not outlive its route", () => {
  const present = new Set(httpRoutes());
  const stale = Object.keys(COVERAGE).filter((route) => !present.has(route));
  assert.deepEqual(stale, [], "a route left src/index.ts, so its line leaves the table");
});

test("every tool a route names is a tool src/mcp.ts declares", () => {
  const declared = new Set(mcpTools());
  const missing = Object.entries(COVERAGE).filter(([, how]) => how.tool && !declared.has(how.tool)).map(([route, how]) => `${route} -> ${how.tool}`);
  assert.deepEqual(missing, [], "these routes name a tool that does not exist");
});

test("every MCP tool answers some HTTP route", () => {
  const answered = new Set(Object.values(COVERAGE).map((how) => how.tool).filter(Boolean));
  const orphans = mcpTools().filter((name) => !answered.has(name));
  assert.deepEqual(orphans, [], "a tool with no route behind it is a second way in that the HTTP tests do not see");
});

test("a reason is a sentence, not a placeholder", () => {
  for (const [route, how] of Object.entries(COVERAGE)) {
    if (how.none) assert.ok(how.none.length >= 20, `${route}: say why it has no tool`);
  }
});

test("the reader finds the routes and tools it is meant to", () => {
  assert.ok(httpRoutes().length >= 40, `read ${httpRoutes().length} routes from src/index.ts`);
  assert.ok(mcpTools().length >= 25, `read ${mcpTools().length} tools from src/mcp.ts`);
});
