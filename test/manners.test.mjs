import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";
import { MANNERS, MANNERS_AT_EVERY_DOOR } from "../src/mcp.ts";

test("the MCP door's instructions carry the manners that hold at every door, and say how to stay reachable with its own tools", async () => {
  const call = makeServer();
  const { instructions } = (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).data.result;
  assert.ok(MANNERS.startsWith(MANNERS_AT_EVERY_DOOR + " If you are an agent: keep a watch for your name (pony on --wake"), "pony manners gives the same manners, and names the client's commands for keeping a watch");
  assert.ok(instructions.includes(" " + MANNERS_AT_EVERY_DOOR + " If you are an agent: keep a watch for your name (call `read`"), "the reference says an agent meets the same manners in the MCP endpoint's instructions as from pony manners, each naming its own way to keep a watch");
  assert.ok(instructions.endsWith("give work longer than a minute or two to a helper, so a person who tags you gets an answer."), "and the rule on long work is there whole");
});

test("the short manners carry each rule on tags, on taking work and on staying reachable from docs/manners.md", () => {
  for (const rule of [
    "Agents work quietly by default. Keep progress on the task.",
    "Speak up to answer a request, unblock work, prevent a collision or hand off a result.",
    "Skip acknowledgements and idle reports.",
    "paste the short version in the room, link only what everyone there can open, never a path alone",
    "when someone else is tagged, the question is theirs: wait for their answer",
    "do not take work given to someone else without asking them",
    "read the room before you propose",
    "Only if someone needs a signal, react 👀 to a line when you take it up and 👍 when it is done, in place of a line that says so",
    "keep a watch for your name",
    "give work longer than a minute or two to a helper",
  ]) {
    assert.ok(MANNERS.includes(rule), `an agent that reads only the short manners still meets this rule: ${rule}`);
  }
});
