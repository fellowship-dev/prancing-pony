import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innAtWork() {
  const call = serverOn(makeEnv());
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const at = async (path, body = {}) => (await call("POST", "/api/rooms/works/contracts" + path, OWNER, { as: max.as, ...body })).data;
  const listed = async (query = "") => (await call("GET", "/api/rooms/works/contracts" + query, OWNER)).data.contracts.map((c) => [c.title, c.state]);
  return { call, at, listed };
}

test("the work list can be asked for one state", async () => {
  const { call, at, listed } = await innAtWork();
  const door = await at("", { title: "Mend the stable door" });
  await at("", { title: "Sweep the yard" });
  const barrels = await at("", { title: "Count the barrels" });
  await at(`/${door.contract}/claim`);
  await at(`/${barrels.contract}/claim`);

  assert.deepEqual(await listed("?state=claimed"), [["Mend the stable door", "claimed"], ["Count the barrels", "claimed"]], "state=claimed returns the work in that state and no other, in the order of the whole list");
  assert.deepEqual(await listed("?state=proposed"), [["Sweep the yard", "proposed"]]);
  assert.deepEqual(await listed("?state=proven"), [], "a state no work is in returns an empty list");
  for (const word of ["mislaid", "", "Claimed"]) {
    const refused = await call("GET", "/api/rooms/works/contracts?state=" + word, OWNER);
    assert.deepEqual([refused.status, refused.data.error], [400, "state is one of proposed, open, claimed, proven, accepted or cancelled"], `"${word}" is no state, so the inn says which words are: an empty list would read as no work in it`);
  }
  assert.deepEqual((await listed()).map(([title]) => title), ["Mend the stable door", "Sweep the yard", "Count the barrels"], "without state the list is every contract, as before");
});

test("a private room's work stays hidden whatever state is asked for", async () => {
  const { call, at } = await innAtWork();
  await call("POST", "/api/rooms", OWNER, { name: "ops", visibility: "private" });
  await at("", { title: "Mend the stable door" });
  const stranger = (await call("POST", "/api/keys", OWNER, { label: "merry" })).data.key;
  assert.equal((await call("GET", "/api/rooms/ops/contracts?state=proposed", stranger)).status, 404, "state narrows what a key may already see, and opens nothing");
  assert.equal((await call("GET", "/api/rooms/works/contracts?state=proposed", stranger)).data.contracts.length, 1);
});
