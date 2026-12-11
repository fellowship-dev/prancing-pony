import test from "node:test";
import assert from "node:assert/strict";
import { ACTIONS, DOORS, TOOLS, doorFor } from "../src/actions.ts";
import { OWNER, makeServer } from "./inn.mjs";

const doorsOf = (actions) => actions.flatMap((action) => action.doors.map((door) => `${door.method} ${door.path}`));

test("every action has an MCP tool or a stated reason it has none, and never both", () => {
  const undecided = ACTIONS.filter((action) => !action.description === !action.none).map((action) => action.name);
  assert.deepEqual(undecided, [], "an action in src/actions.ts needs a tool's description, or a reason beside the others that it has none");
});

test("a reason is a sentence, not a placeholder", () => {
  for (const action of ACTIONS) {
    if (action.none) assert.ok(action.none.length >= 20, `${action.name}: say why it has no tool`);
  }
});

test("every MCP tool answers some HTTP door, so no tool is a second way in that the HTTP tests do not see", () => {
  const orphans = TOOLS.filter((tool) => !tool.doors.length).map((tool) => tool.name);
  assert.deepEqual(orphans, []);
});

test("every tool declares an input schema", () => {
  const unshaped = TOOLS.filter((tool) => tool.inputSchema?.type !== "object").map((tool) => tool.name);
  assert.deepEqual(unshaped, []);
});

test("no action name and no method and path is declared twice", () => {
  const names = ACTIONS.map((action) => action.name);
  assert.deepEqual(names.filter((name, at) => names.indexOf(name) !== at), []);
  const doors = doorsOf(ACTIONS);
  assert.deepEqual(doors.filter((door, at) => doors.indexOf(door) !== at), []);
});

test("every door in the table is found by its own method and path", () => {
  const example = { room: "stable", contract: "7", line: "3", secret: "0f".repeat(24), code: "0f".repeat(16) };
  for (const door of DOORS) {
    const path = door.path.replace(/:([a-z]+)/g, (whole, name) => example[name]);
    const found = doorFor(door.method, path);
    assert.equal(found?.door.action, door.action, `${door.method} ${door.path}`);
    assert.deepEqual(found.given, Object.fromEntries(door.parameters.map((name) => [name, example[name]])), `${door.method} ${door.path}`);
  }
});

test("tools/list answers with the table's tools in the table's order", async () => {
  const { data } = await makeServer()("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.deepEqual(data.result.tools.map((tool) => tool.name), TOOLS.map((tool) => tool.name));
});

test("the table holds the doors and tools it is meant to", () => {
  assert.ok(doorsOf(ACTIONS).length >= 40, `the table holds ${doorsOf(ACTIONS).length} doors`);
  assert.ok(TOOLS.length >= 25, `the table holds ${TOOLS.length} tools`);
});
