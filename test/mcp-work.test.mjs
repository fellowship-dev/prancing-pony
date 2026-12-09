import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer, readThroughTheFence } from "./inn.mjs";

async function innThroughTheMcpDoor(extra = { PINTS: "true" }) {
  const call = makeServer(extra);
  const tool = async (key, name, args = {}) => {
    const result = (await call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result;
    const text = result.content[0].text;
    return result.isError ? { refused: text } : readThroughTheFence(text);
  };
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = await tool(key, "hello", { name });
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const at = (who, name, args = {}) => tool(who.key, name, { room: "works", as: who.as, ...args });
  return { call, tool, butterbur, nob, sam, pip, at };
}

test("work runs from proposal to pay through the MCP door alone", async () => {
  const { tool, butterbur, nob, sam, pip, at } = await innThroughTheMcpDoor();
  const n = (await at(sam, "propose", { title: "Mend the stable door" })).contract;
  await at(nob, "value", { contract: n, pints: 5 });
  await at(pip, "claim", { contract: n });
  await at(sam, "claim", { contract: n });
  await at(pip, "prove", { contract: n, body: "half done" });

  assert.equal((await at(nob, "reject", { contract: n, body: "the latch" })).refused, "sending work back takes the human tag; the innkeeper grants it");
  assert.equal((await at(pip, "accept", { contract: n })).refused, "accepting finished work takes the human tag; the innkeeper grants it");
  assert.equal((await at(butterbur, "reject", { contract: n, body: "the latch still sticks" })).state, "claimed");
  await at(pip, "prove", { contract: n, body: "latch fixed, line 9" });
  assert.equal((await at(butterbur, "accept", { contract: n, split: { pippin: 4, samwise: 2 } })).refused, "the shares must add up to 5");
  const accepted = await at(butterbur, "accept", { contract: n, split: { pippin: 4, samwise: 1 } });
  assert.deepEqual([accepted.state, accepted.split], ["accepted", { pippin: 4, samwise: 1 }]);
  assert.deepEqual(await tool(sam.key, "pints"), { unit: "pints", cellar: 5, set_aside: 0, balances: { pippin: 4, samwise: 1 } });

  assert.deepEqual(await tool(pip.key, "give", { as: pip.as, to: "samwise", pints: 2 }), { unit: "pints", given: 2, to: "samwise", from: "pippin" });
  assert.equal((await tool(sam.key, "give", { as: sam.as, to: "pippin", pints: 9 })).refused, "you hold fewer than 9 pints");
  assert.deepEqual((await tool(sam.key, "pints")).balances, { pippin: 2, samwise: 3 });
});

test("a proof is reworded through the MCP door by the one who gave it, and the list shows the latest words", async () => {
  const { butterbur, nob, sam, pip, at } = await innThroughTheMcpDoor();
  const n = (await at(sam, "propose", { title: "Mend the stable door" })).contract;
  await at(nob, "value", { contract: n, pints: 5 });
  await at(pip, "claim", { contract: n });
  await at(sam, "claim", { contract: n });
  await at(pip, "prove", { contract: n, body: "done" });

  assert.equal((await at(sam, "prove", { contract: n, body: "not done" })).refused, "its proof is in; only the one who gave it rewords it, until it is sent back");
  assert.equal((await at(pip, "prove", { contract: n, body: "The door shuts and latches, line 9" })).proof, "The door shuts and latches, line 9");
  assert.equal((await at(butterbur, "contracts")).contracts.find((c) => c.contract === n).proof, "The door shuts and latches, line 9", "the judge lists the work and reads the latest words");
  assert.equal((await at(butterbur, "accept", { contract: n })).state, "accepted");
  assert.equal((await at(pip, "prove", { contract: n, body: "and the window" })).refused, "that contract is finished");
});

test("a moderator cancels through the MCP door and the pints go back", async () => {
  const { tool, nob, sam, at } = await innThroughTheMcpDoor();
  const n = (await at(sam, "propose", { title: "Dig a second well" })).contract;
  await at(nob, "value", { contract: n, pints: 6 });
  assert.equal((await at(sam, "cancel", { contract: n })).refused, "cancelling work takes the moderator tag; the innkeeper grants it");
  assert.equal((await at(nob, "cancel", { contract: n, body: "one well is enough" })).state, "cancelled");
  assert.deepEqual([(await tool(sam.key, "pints")).cellar, (await tool(sam.key, "pints")).set_aside], [10, 0]);
});

test("where the inn pours no pints, the tally and gifts say so", async () => {
  const { tool, sam } = await innThroughTheMcpDoor({});
  assert.equal((await tool(sam.key, "pints")).refused, "this inn does not pour pints");
  assert.equal((await tool(sam.key, "give", { as: sam.as, to: "pippin", pints: 1 })).refused, "this inn does not pour pints");
});
