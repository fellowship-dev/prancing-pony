import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer, readThroughTheFence } from "./inn.mjs";

const STATES = ["proposed", "open", "claimed", "proven", "accepted", "cancelled"];

test("the contracts tool declares state, and with one it lists only the work that stands there", async () => {
  const call = makeServer({ PINTS: "true" });
  const rpc = async (key, method, params) => (await call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method, params })).data.result;
  const tool = async (key, name, args = {}) => {
    const result = await rpc(key, "tools/call", { name, arguments: args });
    const text = result.content[0].text;
    return result.isError ? { refused: text } : readThroughTheFence(text);
  };

  const declared = (await rpc(OWNER, "tools/list")).tools.find((listed) => listed.name === "contracts").inputSchema;
  assert.deepEqual(declared.properties.state?.enum, STATES, "tools/list tells a caller that contracts takes a state, and which");
  assert.deepEqual(declared.required, ["room"], "state is optional");

  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = await tool(key, "hello", { name });
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const at = (who, name, args = {}) => tool(who.key, name, { room: "works", as: who.as, ...args });

  const door = (await at(sam, "propose", { title: "Mend the stable door" })).contract;
  const well = (await at(sam, "propose", { title: "Dig a second well" })).contract;
  const gate = (await at(sam, "propose", { title: "Mind the gate" })).contract;
  await at(nob, "value", { contract: door, pints: 3 });
  await at(nob, "value", { contract: well, pints: 2 });
  await at(sam, "claim", { contract: well });

  const listed = async (state) => (await at(sam, "contracts", state === undefined ? {} : { state })).contracts.map((work) => [work.contract, work.state]);
  assert.deepEqual(await listed(), [[door, "open"], [well, "claimed"], [gate, "proposed"]]);
  assert.deepEqual(await listed("open"), [[door, "open"]]);
  assert.deepEqual(await listed("claimed"), [[well, "claimed"]]);
  assert.deepEqual(await listed("proposed"), [[gate, "proposed"]]);
  assert.deepEqual(await listed("accepted"), []);
  assert.equal((await at(sam, "contracts", { state: "finished" })).refused, "state is one of proposed, open, claimed, proven, accepted or cancelled");

  const overHttp = (await call("GET", "/api/rooms/works/contracts?state=open", sam.key)).data.contracts.map((work) => [work.contract, work.state]);
  assert.deepEqual(overHttp, await listed("open"), "the tool and the HTTP door list the same work for the same state");
});
