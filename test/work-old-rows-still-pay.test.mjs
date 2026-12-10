import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

test("a claim kept as an inn keeps it today, one row in contract_claims, is paid to the key on that row", async () => {
  const env = makeEnv({ PINTS: "true" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  const ledger = env.DIRECTORY.get("directory").sql;
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const { code: work, line } = (await at(max, "", { title: "Mend the stable door" })).data;
  await at(max, `/${work}/value`, { pints: 6 });
  await at(sam, `/${work}/claim`);
  await at(pip, `/${work}/claim`);

  ledger.exec("DELETE FROM contract_claims");
  ledger.exec("INSERT INTO contract_claims (room, contract, nick, holder) VALUES (?, ?, ?, ?)", "works", line, "samwise", "sam");
  ledger.exec("INSERT INTO contract_claims (room, contract, nick, holder) VALUES (?, ?, ?, ?)", "works", line, "pippin", "pip");
  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "pippin", to: "sam" })).status, 200, "a name moves to another key after its claim was recorded");

  await at(sam, `/${work}/proof`, { body: "new hinges" });
  assert.deepEqual(await tally(), { unit: "pints", cellar: 4, set_aside: 6, balances: {} });
  const accepted = await at(butterbur, `/${work}/accept`);
  assert.deepEqual([accepted.status, accepted.data.state], [200, "accepted"]);
  const after = await tally();
  assert.deepEqual([after.cellar, after.set_aside], [4, 0], "nothing stays set aside for finished work and the cellar is untouched");
  const paid = ledger.exec("SELECT to_holder, pints FROM pint_ledger WHERE kind = 'earned' ORDER BY seq").toArray().map((row) => [row.to_holder, row.pints]);
  assert.deepEqual(paid, [["sam", 3], ["pip", 3]], "the moved name's share goes to the key that took the work, not the key that holds the name now");
});
