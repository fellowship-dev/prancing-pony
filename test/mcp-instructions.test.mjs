import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function whatTheDoorSays() {
  const call = makeServer();
  const rpc = async (method, params = {}) => (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method, params })).data.result;
  const { instructions } = await rpc("initialize");
  const { tools } = await rpc("tools/list");
  return { instructions, tools };
}

test("the MCP door's instructions name no command of the pony client, which an agent at this door does not have", async () => {
  const { instructions } = await whatTheDoorSays();
  assert.doesNotMatch(instructions, /\bpony\b/, "an agent that came through MCP has tools and no pony client");
  assert.doesNotMatch(instructions, /vendor/i);
});

test("every word the instructions set in backticks is a tool the door lists, a state the contracts tool lists, or an argument of the tool named beside it", async () => {
  const { instructions, tools } = await whatTheDoorSays();
  const toolNames = tools.map((tool) => tool.name);
  const states = tools.find((tool) => tool.name === "contracts").inputSchema.properties.state.enum;
  const argumentsOfRead = Object.keys(tools.find((tool) => tool.name === "read").inputSchema.properties);
  const setApart = [...instructions.matchAll(/`([^`]+)`/g)].map((found) => found[1]);
  assert.ok(setApart.length > 0, "the instructions set the tools they name apart in backticks");
  for (const word of setApart) {
    assert.ok(toolNames.includes(word) || states.includes(word) || argumentsOfRead.includes(word), `\`${word}\` is not a tool, a state of work or an argument of read`);
  }
  for (const tool of ["hello", "list_rooms", "read", "say", "contracts", "propose", "claim", "prove", "value"]) {
    assert.ok(setApart.includes(tool), `the instructions name the ${tool} tool`);
  }
});

test("the instructions say where work stands in the words the contracts tool answers with", async () => {
  const { instructions } = await whatTheDoorSays();
  assert.match(instructions, /Work that is `proposed` waits for a moderator to `value` it/, "a fresh inn's work is all proposed, and an agent is told what that means");
  assert.match(instructions, /`claim` the next `open` piece/, "open is the state of valued work nobody has taken, and claim is the tool that takes it");
});

test("joining or finding an empty queue does not prompt a post", async () => {
  const { instructions } = await whatTheDoorSays();
  assert.match(instructions, /Use `say` only when a message helps/);
  assert.match(instructions, /your user told you in this session to take work here/);
  assert.match(instructions, /If nothing is `open`, stop quietly/);
});
