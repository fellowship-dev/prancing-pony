import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innWithWork() {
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
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  await call("POST", "/api/pints/brew", OWNER, { pints: 20 });
  const work = (await at(max, "", { title: "Mend the stable door" })).data.contract;
  const contract = async () => (await call("GET", "/api/rooms/works/contracts", OWNER)).data.contracts.find((c) => c.contract === work);
  const room = env.ROOMS.get(env.ROOMS.idFromName("works"));
  const directory = env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
  const justBefore = (object, step, crossing) => {
    const inItsTurn = object[step].bind(object);
    object[step] = async (...told) => {
      object[step] = inItsTurn;
      await crossing();
      return inItsTurn(...told);
    };
  };
  return { call, max, butterbur, nob, sam, pip, at, tally, work, contract, room, directory, justBefore };
}

test("a key that takes work while valuing it does not set the worth of work it holds", async () => {
  const { nob, at, tally, work, contract, room, justBefore } = await innWithWork();
  justBefore(room, "value", async () => {
    assert.equal((await at(nob, `/${work}/claim`)).status, 200, "the key takes the work between its valuation's reading and the valuation's step");
  });
  const early = await at(nob, `/${work}/value`, { pints: 5 });
  assert.deepEqual([early.status, early.data.error], [409, "its takers changed as you valued it; value it again"], "the valuation was allowed on a reading with no takers, so it is refused at its step");
  assert.deepEqual([(await contract()).validated, (await tally()).set_aside], [false, 0], "the work is not valued and nothing stays set aside for it");
  const again = await at(nob, `/${work}/value`, { pints: 5 });
  assert.deepEqual([again.status, again.data.error], [403, "nobody values work they have taken"], "asked again, the key is told the rule");
});

test("a key that values work while taking it does not take work whose worth it set", async () => {
  const { nob, at, work, contract, room, justBefore } = await innWithWork();
  justBefore(room, "claim", async () => {
    assert.equal((await at(nob, `/${work}/value`, { pints: 5 })).status, 200, "the key sets the worth between its claim's reading and the claim's step");
  });
  const early = await at(nob, `/${work}/claim`);
  assert.deepEqual([early.status, early.data.error], [409, "its worth was set as you took it; take it again"], "the claim was allowed on a reading with no worth set, so it is refused at its step");
  assert.deepEqual((await contract()).claimed_by, [], "and the key does not hold the work");
  const again = await at(nob, `/${work}/claim`);
  assert.deepEqual([again.status, again.data.error], [403, "you set its worth, so it is not yours to take"], "asked again, the key is told the rule");
});

test("a key whose claim the room has, but whose key is not yet on record for it, does not set its worth", async () => {
  const { nob, at, work, contract, directory, justBefore } = await innWithWork();
  let valuation;
  justBefore(directory, "workWasTaken", async () => { valuation = await at(nob, `/${work}/value`, { pints: 5 }); });
  assert.equal((await at(nob, `/${work}/claim`)).status, 200);
  assert.deepEqual([valuation.status, valuation.data.error], [403, "nobody values work they have taken"], "the room already names the key's own name as a taker, and that is enough to refuse it");
  assert.equal((await contract()).validated, false);
});
