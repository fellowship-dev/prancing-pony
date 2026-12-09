import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

test("work valued while it is being accepted is not accepted at the worth read before", async () => {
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
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  await call("POST", "/api/pints/brew", OWNER, { pints: 20 });
  const proven = (await at(max, "", { title: "Mend the stable door" })).data.contract;
  await at(sam, `/${proven}/claim`);
  await at(sam, `/${proven}/proof`, { body: "new hinges" });

  const room = env.ROOMS.get(env.ROOMS.idFromName("works"));
  const acceptInItsTurn = room.accept.bind(room);
  room.accept = async (line) => {
    room.accept = acceptInItsTurn;
    assert.equal((await at(max, `/${proven}/value`, { pints: 5 })).status, 200, "proven work nobody had valued is valued between the judge's reading and the judge's step");
    return acceptInItsTurn(line);
  };
  const early = await at(butterbur, `/${proven}/accept`);
  assert.equal(early.status, 409, "the judge shared out the worth read before the valuation, which is nothing, so the accept is refused and the judge accepts again");
  assert.deepEqual(await tally(), { unit: "pints", cellar: 15, set_aside: 5, balances: {} }, "the pints set aside by the valuation still wait for the work to be judged");

  assert.equal((await at(butterbur, `/${proven}/accept`)).status, 200);
  assert.deepEqual(await tally(), { unit: "pints", cellar: 15, set_aside: 0, balances: { samwise: 5 } }, "accepted again at its worth, the work is paid in full and nothing stays set aside for finished work");
});
