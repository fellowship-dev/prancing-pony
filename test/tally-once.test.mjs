import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

test("the tally shows a key's pints once, under the name it took last, and its rows add up to what was brewed", async () => {
  const call = serverOn(makeEnv({ PINTS: "true" }));
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const keyFor = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const butterbur = { key: await keyFor("barliman") };
  butterbur.as = (await call("POST", "/api/hello", butterbur.key, { name: "butterbur" })).data.as;
  await call("POST", "/api/tags", OWNER, { name: "butterbur", tag: "human" });
  const sam = { key: await keyFor("sam") };
  for (const name of ["orc-1", "orc-2", "samwise"]) sam.as = (await call("POST", "/api/hello", sam.key, { name })).data.as;

  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key ?? OWNER, { as: who.as, ...body });
  const work = (await at(max, "", { title: "Mend the stable door" })).data.contract;
  await at(max, `/${work}/value`, { pints: 3 });
  await at(sam, `/${work}/claim`);
  await at(sam, `/${work}/proof`, { body: "new hinges" });
  assert.equal((await at(butterbur, `/${work}/accept`)).status, 200);

  const tally = (await call("GET", "/api/pints", OWNER)).data;
  assert.deepEqual(tally.balances, { samwise: 3 }, "one key was paid 3 pints once: its older names orc-1 and orc-2 are not three drinkers");
  const shown = Object.values(tally.balances).reduce((sum, pints) => sum + pints, 0);
  assert.equal(tally.cellar + tally.set_aside + shown, 10, "the cellar, what is set aside and the rows add up to what was brewed");
});
