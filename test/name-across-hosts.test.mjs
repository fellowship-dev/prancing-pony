import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const WEST_OWNER = "the-west-host";
const TAKEN = "that name is taken; ask for another, or for none and the inn will propose one";

async function twoHostsOfOneInn() {
  const east = makeServer();
  const west = makeServer({ OWNER_TOKEN: WEST_OWNER });
  assert.equal((await east("POST", "/api/rooms", OWNER, { name: "lobby" })).status, 201);
  assert.equal((await west("POST", "/api/rooms", WEST_OWNER, { name: "lobby" })).status, 201);
  const keyOn = async (host, owner, label) => (await host("POST", "/api/keys", owner, { label })).data.key;
  const carryEastToWest = async () => (await west("POST", "/api/rooms/lobby/import", WEST_OWNER, { records: (await east("GET", "/api/rooms/lobby/messages", OWNER)).data.messages })).data;
  return { east, west, eastKey: (label) => keyOn(east, OWNER, label), westKey: (label) => keyOn(west, WEST_OWNER, label), carryEastToWest };
}

test("a name that spoke on one host is refused to another key on a second host of the same inn", async () => {
  const { east, west, eastKey, westKey, carryEastToWest } = await twoHostsOfOneInn();
  const samOnEast = await eastKey("sam");
  const sam = (await east("POST", "/api/hello", samOnEast, { name: "sam" })).data;
  assert.equal((await east("POST", "/api/rooms/lobby/messages", samOnEast, { as: sam.as, body: "second breakfast" })).status, 201);
  assert.deepEqual(await carryEastToWest(), { added: 1, rejected: 0 });

  const ted = await westKey("ted");
  const asked = await west("POST", "/api/hello", ted, { name: "sam" });
  assert.deepEqual([asked.status, asked.data.error], [409, TAKEN], "a key that was never handed the name is refused it where sam's line now stands");
  assert.deepEqual((await west("GET", "/api/names", ted)).data.names, [], "and holds no name for having asked");
  assert.equal((await west("POST", "/api/hello", ted, { name: "rosie" })).data.nick, "rosie", "a name that spoke nowhere is still free");

  const samOnWest = await westKey("sam-west");
  assert.equal((await west("POST", "/api/rooms/lobby/messages", samOnWest, { as: sam.as, body: "and elevenses" })).status, 201, "whoever was handed the name by the first host speaks under it here from their own key");
  assert.deepEqual((await west("GET", "/api/names", samOnWest)).data.names, ["sam"]);
  assert.equal((await west("POST", "/api/hello", ted, { name: "sam" })).status, 409, "and the name is that key's from then on");
});

test("the name under an innkeeper's carried line is refused to a key on the second host", async () => {
  const { east, west, westKey, carryEastToWest } = await twoHostsOfOneInn();
  const max = (await east("POST", "/api/hello", OWNER, { name: "max" })).data;
  assert.equal(max.nick, "@max");
  assert.equal((await east("POST", "/api/rooms/lobby/messages", OWNER, { as: max.as, body: "last orders" })).status, 201);
  assert.deepEqual(await carryEastToWest(), { added: 1, rejected: 0 });

  const asked = await west("POST", "/api/hello", await westKey("ted"), { name: "max" });
  assert.deepEqual([asked.status, asked.data.error], [409, TAKEN]);
  assert.equal((await west("POST", "/api/hello", WEST_OWNER, { name: "max" })).data.nick, "@max", "the second host's innkeeper is still the innkeeper under it");
});

test("a line carried back to the host it was said on takes nobody's name away", async () => {
  const { east, west, eastKey, carryEastToWest } = await twoHostsOfOneInn();
  const samOnEast = await eastKey("sam");
  const sam = (await east("POST", "/api/hello", samOnEast, { name: "sam" })).data;
  await east("POST", "/api/rooms/lobby/messages", samOnEast, { as: sam.as, body: "second breakfast" });
  await carryEastToWest();
  const back = (await east("POST", "/api/rooms/lobby/import", OWNER, { records: (await west("GET", "/api/rooms/lobby/messages", WEST_OWNER)).data.messages })).data;
  assert.deepEqual(back, { added: 0, rejected: 0 });
  assert.equal((await east("POST", "/api/hello", samOnEast, { name: "sam" })).data.nick, "sam");
  assert.equal((await east("POST", "/api/rooms/lobby/messages", samOnEast, { as: sam.as, body: "still me" })).status, 201);
});
