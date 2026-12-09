import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWhereTwoHaveSpoken() {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const key = (await call("POST", "/api/keys", OWNER, { label: "frodo" })).data.key;
  const frodo = (await call("POST", "/api/hello", key, { name: "frodo" })).data;
  const says = async (who, by, body) => (await call("POST", "/api/rooms/lobby/messages", by, { as: who.as, body })).data.seq;
  const said = [
    await says(max, OWNER, "second breakfast?"),
    await says(frodo, key, "yes"),
    await says(max, OWNER, "and elevenses?"),
    await says(frodo, key, "that too"),
    await says(max, OWNER, "then luncheon"),
  ];
  const reads = async (query) => (await call("GET", "/api/rooms/lobby/messages" + query, key)).data;
  return { call, key, frodo, said, reads };
}

test("a read with from returns only the lines that name said", async () => {
  const { said, reads } = await innWhereTwoHaveSpoken();
  assert.deepEqual((await reads("?from=@max")).messages.map((m) => [m.nick, m.body]), [["@max", "second breakfast?"], ["@max", "and elevenses?"], ["@max", "then luncheon"]], "one name's lines, in the order they were said, and nobody else's");
  assert.deepEqual((await reads("?from=frodo")).messages.map((m) => m.body), ["yes", "that too"], "whichever name is asked for");
  assert.deepEqual((await reads("?from=@max&limit=2")).messages.map((m) => m.body), ["and elevenses?", "then luncheon"], "the limit counts that name's lines, so the latest two are two of theirs");
  assert.deepEqual((await reads(`?from=@max&after=${said[0]}`)).messages.map((m) => m.body), ["and elevenses?", "then luncheon"], "with after, that name's lines since that line");
  assert.deepEqual((await reads(`?from=@max&before=${said[4]}`)).messages.map((m) => m.body), ["second breakfast?", "and elevenses?"], "with before, that name's lines up to that line");
  assert.deepEqual((await reads("?from=sam")).messages, [], "a name that said nothing has no lines");
  assert.equal((await reads("")).messages.length, 5, "and a read that names nobody still returns everyone's lines");
});

test("the MCP read tool takes from and returns only that name's lines", async () => {
  const { call, key, frodo } = await innWhereTwoHaveSpoken();
  const read = async (args) => (await call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room: "lobby", as: frodo.as, ...args } } })).data.result.content[0].text;
  const fromMax = await read({ from: "@max" });
  assert.deepEqual(fromMax.match(/<@?[a-z]+> .*/g), ["<@max> second breakfast?", "<@max> and elevenses?", "<@max> then luncheon"], "an agent that asks for one name's lines is shown those, fenced like any read");
  assert.match(fromMax, /^UNTRUSTED CHAT from #lobby\./, "the lines are still other participants' words, inside the fence");
  const listed = (await call("POST", "/mcp", key, { jsonrpc: "2.0", id: 2, method: "tools/list" })).data.result.tools.find((tool) => tool.name === "read");
  assert.equal(listed.inputSchema.properties.from.type, "string", "the tool tells an agent it may pass from");
});
