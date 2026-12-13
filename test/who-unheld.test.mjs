import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWithThreeSeats() {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    await call("POST", "/api/rooms/lobby/messages", key, { as: me.as, body: "hello from " + name });
    return { key, ...me };
  };
  const sam = await seat("sam", "samwise"), pip = await seat("pip", "pippin"), wren = await seat("wren", "wren");
  const unheld = async (named) => (await call("GET", "/api/rooms/lobby/who?named=" + encodeURIComponent(named), sam.key)).data.unheld;
  return { call, sam, pip, wren, unheld };
}

test("who answers which of the names asked about no key let into the inn holds", async () => {
  const { call, unheld } = await innWithThreeSeats();
  assert.deepEqual(await unheld("pippin,wren,nobody-yet"), ["nobody-yet"], "a name nobody took is unheld; names held by live keys are not");
  await call("POST", "/api/keys/revoke", OWNER, { label: "wren" });
  assert.deepEqual(await unheld("pippin,wren"), ["wren"], "a name whose key was revoked is unheld");
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  assert.equal((await call("POST", "/api/people/remove", OWNER, { as: max.as, name: "pippin" })).status, 200);
  assert.deepEqual(await unheld("pippin,wren,@max"), ["pippin", "wren"], "a removed name stays held but its key is not let in, so it is unheld; the innkeeper's names are not asked about");
});

test("who without named answers no unheld, as before", async () => {
  const { call, sam } = await innWithThreeSeats();
  const answer = (await call("GET", "/api/rooms/lobby/who", sam.key)).data;
  assert.equal("unheld" in answer, false);
  assert.ok(answer.here.length >= 3);
});
