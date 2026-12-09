import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

test("the same beer put on a line twice at the same moment is one pint", async () => {
  const call = makeServer({ PINTS: "true", PINT_REACTION: "🍺" });
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  await call("POST", "/api/pints/brew", OWNER, { pints: 2 });
  const at = (by, path, body = {}) => call("POST", "/api/rooms/lobby/contracts" + path, by.key, { as: by.as, ...body });
  const earned = (await at(max, "", { title: "work for samwise" })).data.contract;
  await at(max, `/${earned}/value`, { pints: 2 });
  await at(sam, `/${earned}/claim`);
  await at(sam, `/${earned}/proof`, { body: "done" });
  await at(max, `/${earned}/accept`);
  const line = (await call("POST", "/api/rooms/lobby/messages", pip.key, { as: pip.as, body: "I fixed the stable door" })).data.seq;
  const beer = () => call("POST", "/api/rooms/lobby/reactions", sam.key, { as: sam.as, to: line, emoji: "🍺" });

  const answers = await Promise.all([beer(), beer()]);
  assert.deepEqual(answers.map((answer) => answer.status), [200, 200]);
  assert.equal(answers.filter((answer) => answer.data.gave).length, 1, "one of the two is told it gave a pint");
  assert.deepEqual((await call("GET", "/api/pints", OWNER)).data.balances, { samwise: 1, pippin: 1 }, "the same beer twice is one pint, also when the two taps cross");
});
