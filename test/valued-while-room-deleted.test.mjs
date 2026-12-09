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

test("work revalued while its room is being deleted leaves nothing set aside for a room that is gone", async () => {
  const { call, max, at, tally, work, room, justBefore } = await innWithWork();
  await at(max, `/${work}/value`, { pints: 4 });
  justBefore(room, "wipe", async () => {
    assert.equal((await at(max, `/${work}/value`, { pints: 9 })).status, 200, "the work is valued again between the innkeeper's request and the room's last step");
  });
  assert.equal((await call("POST", "/api/rooms/works/delete", OWNER)).status, 200);
  assert.deepEqual(await tally(), { unit: "pints", cellar: 20, set_aside: 0, balances: {} }, "what a deleted room gives back is what its unfinished work is worth at its last step, not at a reading before it");
});

test("work accepted while its room is being deleted is not also given back out of another room's pints", async () => {
  const { call, max, butterbur, sam, at, tally, work, directory, justBefore } = await innWithWork();
  await at(max, `/${work}/value`, { pints: 4 });
  await at(sam, `/${work}/claim`);
  await at(sam, `/${work}/proof`, { body: "new hinges" });
  await call("POST", "/api/rooms", OWNER, { name: "yard" });
  const elsewhere = (await call("POST", "/api/rooms/yard/contracts", OWNER, { as: max.as, title: "Sweep the yard" })).data.contract;
  await call("POST", `/api/rooms/yard/contracts/${elsewhere}/value`, OWNER, { as: max.as, pints: 6 });
  let accepted;
  justBefore(directory, "setAsideForContract", async () => { accepted = await at(butterbur, `/${work}/accept`); });
  assert.equal((await call("POST", "/api/rooms/works/delete", OWNER)).status, 200);
  const paid = accepted.status === 200 ? { samwise: 4 } : {};
  assert.deepEqual(await tally(), { unit: "pints", cellar: accepted.status === 200 ? 10 : 14, set_aside: 6, balances: paid },
    "the pints of work accepted as its room goes are paid or given back, never both: giving back what a reading before the accept said was owed takes it from the work of another room");
});
