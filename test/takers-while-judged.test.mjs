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

test("work let go by one taker while it is being accepted pays no one who no longer holds it", async () => {
  const { max, butterbur, sam, pip, at, tally, work, contract, room, justBefore } = await innWithWork();
  await at(max, `/${work}/value`, { pints: 4 });
  await at(sam, `/${work}/claim`);
  await at(pip, `/${work}/claim`);
  justBefore(room, "accept", async () => {
    assert.equal((await at(pip, `/${work}/release`)).status, 200, "one taker lets the work go between the judge's reading and the judge's step");
    assert.equal((await at(sam, `/${work}/proof`, { body: "new hinges" })).status, 200, "and the other proves it");
  });
  const early = await at(butterbur, `/${work}/accept`);
  assert.deepEqual([early.status, early.data.error], [409, "its takers changed as you accepted it; accept it again"], "the judge shared the pay among the takers read before the step, so the accept is refused");
  assert.deepEqual([(await contract()).state, await tally()], ["proven", { unit: "pints", cellar: 16, set_aside: 4, balances: {} }], "nobody who let the work go is paid for it, and its pints still wait");

  assert.equal((await at(butterbur, `/${work}/accept`)).status, 200);
  assert.deepEqual((await tally()).balances, { samwise: 4 }, "accepted again, the pay goes to the taker the room holds at that step");
});

test("a judge who takes and proves work while accepting it does not accept their own work", async () => {
  const { max, butterbur, sam, at, tally, work, room, justBefore } = await innWithWork();
  await at(max, `/${work}/value`, { pints: 4 });
  await at(sam, `/${work}/claim`);
  justBefore(room, "accept", async () => {
    assert.equal((await at(butterbur, `/${work}/claim`)).status, 200);
    assert.equal((await at(butterbur, `/${work}/proof`, { body: "I did it myself" })).status, 200);
  });
  assert.equal((await at(butterbur, `/${work}/accept`)).status, 409, "the judge was no taker at the reading and is one at the step, so the accept is refused");
  assert.deepEqual((await tally()).balances, {}, "and nobody is paid on the judge's own word");
  const again = await at(butterbur, `/${work}/accept`);
  assert.deepEqual([again.status, again.data.error], [403, "nobody judges their own work"], "asked again, the judge is told the rule");
});

test("a judge who takes and proves work while sending it back does not judge their own work", async () => {
  const { max, butterbur, sam, at, work, contract, room, justBefore } = await innWithWork();
  await at(max, `/${work}/value`, { pints: 4 });
  await at(sam, `/${work}/claim`);
  justBefore(room, "reject", async () => {
    assert.equal((await at(butterbur, `/${work}/claim`)).status, 200);
    assert.equal((await at(butterbur, `/${work}/proof`, { body: "I did it myself" })).status, 200);
  });
  const early = await at(butterbur, `/${work}/reject`, { body: "the hinges squeak" });
  assert.deepEqual([early.status, early.data.error], [409, "its takers changed as you sent it back; send it back again"], "the judge was no taker at the reading and is one at the step, so the proof is not sent back");
  assert.equal((await contract()).proof, "I did it myself", "and the proof stands for someone else to judge");
});
