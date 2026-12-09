import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";
import { sobrietyOf } from "../src/directory.js";

const HOUR = 60 * 60 * 1000;

async function innAtWork() {
  const env = makeEnv({ PINTS: "true", SOBER_EVERY_HOURS: "6" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    return { key, as: me.as, nick: me.nick };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const proposed = async (title) => (await at(max, "", { title })).data.contract;
  const balances = async () => (await call("GET", "/api/pints", OWNER)).data.balances;
  const start = Date.now();
  const ring = (hoursLater) => env.DIRECTORY.get("directory").soberUp({ now: start + hoursLater * HOUR, ...sobrietyOf(env) });
  ring(0);
  return { max, sam, pip, at, proposed, balances, ring };
}

test("work proven before anyone valued it can still be valued, judged and paid", async () => {
  const { max, sam, at, proposed, balances, ring } = await innAtWork();
  const paid = await proposed("Sweep the yard");
  await at(max, `/${paid}/value`, { pints: 2 });
  await at(sam, `/${paid}/claim`);
  await at(sam, `/${paid}/proof`, { body: "swept" });
  await at(max, `/${paid}/accept`);

  const n = await proposed("Mend the stable door");
  await at(sam, `/${n}/claim`);
  assert.equal((await at(sam, `/${n}/proof`, { body: "new hinges" })).data.state, "proven", "work may be proven before it is valued");
  const valued = await at(max, `/${n}/value`, { pints: 4 });
  assert.deepEqual([valued.status, valued.data.state, valued.data.validated, valued.data.pints], [200, "proven", true, 4], "a proof must not lock work nobody has valued: its worth is still to be set");
  assert.equal((await at(max, `/${n}/value`, { pints: 9 })).status, 409, "once work is both valued and proven, its worth is settled");
  ring(6);
  assert.deepEqual(await balances(), { samwise: 2 }, "valued after its proof, the work waits on a judge, and waiting on a judge is not idleness");
  assert.equal((await at(max, `/${n}/accept`)).status, 200);
  assert.deepEqual(await balances(), { samwise: 6 }, "the one who did the work is paid what it was valued at");
});

test("a proof stands until a judge sends it back", async () => {
  const { max, sam, pip, at, proposed } = await innAtWork();
  const n = await proposed("Thatch the roof");
  await at(max, `/${n}/value`, { pints: 4 });
  await at(sam, `/${n}/claim`);
  await at(pip, `/${n}/claim`);
  await at(pip, `/${n}/proof`, { body: "the whole roof, see line 4" });
  const second = await at(sam, `/${n}/proof`, { body: "nothing to see" });
  assert.equal(second.status, 409, "another taker must not overwrite the proof a judge is about to read");
  assert.equal((await at(pip, `/${n}/proof`, { body: "the whole roof, see line 4 of the ledger" })).data.proof, "the whole roof, see line 4 of the ledger", "the one who gave it may reword it while it waits");
  assert.equal((await at(max, `/${n}/reject`, { body: "the east side is still open" })).data.proof, "", "sending it back clears the proof");
  assert.equal((await at(sam, `/${n}/proof`, { body: "the east side too" })).data.proof, "the east side too", "work sent back may be proven again");
});
