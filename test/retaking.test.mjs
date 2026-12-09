import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

test("pay follows only a key on record; work taken before keys were recorded is taken again to be paid", async () => {
  const env = makeEnv({ PINTS: "true" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = (await call("POST", "/api/hello", samKey, { name: "samwise" })).data;
  const at = (key, who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, key, { as: who.as, ...body });
  const balances = async () => (await call("GET", "/api/pints", OWNER)).data.balances;
  await call("POST", "/api/pints/brew", OWNER, { pints: 6 });

  const first = (await at(OWNER, max, "", { title: "Oil the hinges" })).data.contract;
  await at(OWNER, max, `/${first}/value`, { pints: 3 });
  await at(samKey, sam, `/${first}/claim`);
  env.DIRECTORY.get("directory").sql.exec("DELETE FROM contract_claims");
  await at(samKey, sam, `/${first}/proof`, { body: "oiled" });
  const refused = await at(OWNER, max, `/${first}/accept`);
  assert.deepEqual([refused.status, refused.data.error], [409, "no key is on record for samwise; they take the work again first, so the pay reaches them"], "work is not ended with its pay going nowhere");
  assert.deepEqual(await balances(), {}, "and nobody is paid by name");
  assert.equal((await at(samKey, sam, `/${first}/claim`)).status, 200, "taking it again works even with the proof in");
  assert.equal((await at(OWNER, max, `/${first}/accept`)).status, 200);
  assert.deepEqual(await balances(), { samwise: 3 });

  const second = (await at(OWNER, max, "", { title: "Sweep the yard" })).data.contract;
  await at(OWNER, max, `/${second}/value`, { pints: 3 });
  await at(samKey, sam, `/${second}/claim`);
  env.DIRECTORY.get("directory").sql.exec("DELETE FROM contract_claims");
  assert.equal((await at(samKey, sam, `/${second}/claim`)).status, 200, "taking it again puts the key on record");
  assert.equal((await at(samKey, sam, `/${second}/claim`)).status, 409, "and once it is, taking it again is refused as before");
  await at(samKey, sam, `/${second}/proof`, { body: "swept" });
  await at(OWNER, max, `/${second}/accept`);
  assert.deepEqual(await balances(), { samwise: 6 });
});
