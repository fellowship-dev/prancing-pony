import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innWithProposedWork() {
  const env = makeEnv({ PINTS: "true" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const at = (path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, max.key, { as: max.as, ...body });
  await call("POST", "/api/pints/brew", OWNER, { pints: 20 });
  const proposed = (await at("", { title: "Mend the stable door" })).data.contract;
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  const contract = async () => (await call("GET", "/api/rooms/works/contracts", OWNER)).data.contracts.find((c) => c.contract === proposed);
  const room = env.ROOMS.get(env.ROOMS.idFromName("works"));
  return { at, proposed, tally, contract, room };
}

test("work valued twice at the same moment has one sum set aside", async () => {
  const { at, proposed, tally, contract } = await innWithProposedWork();
  const answers = await Promise.all([at(`/${proposed}/value`, { pints: 4 }), at(`/${proposed}/value`, { pints: 6 })]);
  assert.deepEqual(answers.map((answer) => answer.status), [200, 200], "a contract may be valued again, so both valuations pass");
  const worth = (await contract()).pints;
  assert.deepEqual(await tally(), { unit: "pints", cellar: 20 - worth, set_aside: worth, balances: {} }, "only the worth the contract ends with is set aside; the other sum would be lost to the cellar for good");
});

test("work revalued while it is being cancelled gives back all that was set aside for it", async () => {
  const { at, proposed, tally, contract, room } = await innWithProposedWork();
  await at(`/${proposed}/value`, { pints: 4 });
  const cancelInItsTurn = room.cancel.bind(room);
  room.cancel = async (line) => {
    await at(`/${proposed}/value`, { pints: 9 });
    return cancelInItsTurn(line);
  };
  assert.equal((await at(`/${proposed}/cancel`)).status, 200, "the cancel passes after the new valuation");
  assert.equal((await contract()).state, "cancelled");
  assert.deepEqual(await tally(), { unit: "pints", cellar: 20, set_aside: 0, balances: {} }, "a cancel gives back the worth the contract had at its own step, not the worth read before it");
});
