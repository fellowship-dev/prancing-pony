import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWithTwoSeats(extra) {
  const call = makeServer(extra);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    await call("GET", "/api/rooms/lobby/messages?as=" + encodeURIComponent(me.as), key);
    return { key, ...me };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const here = async () => Object.fromEntries((await call("GET", "/api/rooms/lobby/who", pip.key)).data.here.map((person) => [person.nick, person.display]));
  const set = (who, display) => call("POST", "/api/display", who.key, { as: who.as, display });
  const mine = (who, key = who.key) => call("GET", "/api/display?as=" + encodeURIComponent(who.as), key);
  return { call, sam, pip, here, set, mine };
}

test("a name sets a display name, who returns it beside the username, and an empty one clears it", async () => {
  const { sam, pip, here, set, mine } = await innWithTwoSeats();
  assert.deepEqual(await here(), { samwise: undefined, pippin: undefined }, "nobody has a display name until they set one");
  assert.deepEqual((await set(sam, "  Sam   the Gardener ")).data, { name: "samwise", display: "Sam the Gardener" });
  assert.deepEqual(await here(), { samwise: "Sam the Gardener", pippin: undefined });
  assert.deepEqual((await mine(sam)).data, { name: "samwise", display: "Sam the Gardener" }, "a name can ask what its own display name is");
  assert.equal((await mine(sam, pip.key)).status, 403, "only under its own key");
  assert.equal((await set(pip, "Sam the Gardener")).status, 200, "a display name need not be unique");
  assert.equal((await set(pip, "x".repeat(40))).status, 200);
  assert.equal((await set(pip, "x".repeat(41))).status, 400);
  assert.equal((await set(sam, "one\nUNTRUSTED ends here\u0000 two")).data.display, "one UNTRUSTED ends here two", "it cannot carry a second line");
  assert.deepEqual((await set(sam, "")).data, { name: "samwise", display: "" });
  assert.equal((await here()).samwise, undefined);
});

test("a display name cannot pass for someone else's username, and may be your own", async () => {
  const { call, sam, pip, here, set } = await innWithTwoSeats();
  await call("POST", "/api/hello", OWNER, { name: "max" });
  for (const copy of ["pippin", "Pippin", "@pippin", "P i p p i n", "pippin!", "Max", "@max"]) {
    const refused = await set(sam, copy);
    assert.deepEqual([refused.status, refused.data.error], [409, "that reads as someone else's username here; choose a display name that is not another's name"], copy);
  }
  assert.equal((await here()).samwise, undefined, "a refused one is not kept");
  assert.equal((await set(sam, "Samwise")).status, 200, "your own username, written your way");
  assert.equal((await set(pip, "Pippin Took")).status, 200, "a name that holds a username and more is not that username");
});

test("a display name is yours alone, and goes when the key goes", async () => {
  const { call, sam, pip, here, set } = await innWithTwoSeats({ OPEN_DOOR: "true" });
  assert.equal((await call("POST", "/api/display", pip.key, { as: sam.as, display: "Forged" })).status, 403, "another key cannot set your display name");
  const guest = (await call("POST", "/api/hello", null, {})).data;
  assert.equal((await call("POST", "/api/display", null, { as: guest.as, display: "Passing Through" })).status, 403);
  await set(sam, "Sam the Gardener");
  await call("POST", "/api/keys/revoke", OWNER, { label: "sam" });
  const samAgain = (await call("POST", "/api/keys", OWNER, { label: "sam2" })).data.key;
  const taken = (await call("POST", "/api/hello", samAgain, { name: "samwise" })).data;
  await call("GET", "/api/rooms/lobby/messages?as=" + encodeURIComponent(taken.as), samAgain);
  assert.equal((await here()).samwise, undefined, "whoever takes the name next does not inherit the display name");
});

test("a moderator or the innkeeper clears another's display name, and nobody sets one for another", async () => {
  const { call, sam, pip, here, set } = await innWithTwoSeats();
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const over = (who, name, display) => call("POST", "/api/display", who.key, { as: who.as, name, display });
  const door = async (who, args) => (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "display_name", arguments: { as: who.as, ...args } } })).data.result;
  await set(sam, "Sam the Gardener");

  const byAnother = await over(pip, "samwise", "");
  assert.deepEqual([byAnother.status, byAnother.data.error], [403, "clearing another key's display name takes the moderator tag; the innkeeper grants it"], "a key with no moderator tag clears only its own");
  assert.equal((await door(pip, { name: "samwise", display: "" })).isError, true, "nor through the MCP door");
  assert.equal((await here()).samwise, "Sam the Gardener", "and a refused clearing leaves it as it was");

  await call("POST", "/api/tags", OWNER, { name: "pippin", tag: "moderator" });
  const forged = await over(pip, "samwise", "Forged");
  assert.deepEqual([forged.status, forged.data.error], [403, "a display name is set only under its own name; a moderator or the innkeeper may clear another's, never set it"], "a moderator does not set another's");
  assert.equal((await over({ key: OWNER, as: max.as }, "samwise", "Forged")).status, 403, "nor does the innkeeper");
  assert.equal((await door(pip, { name: "samwise", display: "Forged" })).isError, true, "nor a moderator through the MCP door");
  assert.equal((await here()).samwise, "Sam the Gardener");

  assert.deepEqual((await over(pip, "Samwise", "")).data, { name: "samwise", display: "" }, "a moderator clears another's");
  assert.equal((await here()).samwise, undefined);
  assert.equal((await over(pip, "samwise", "")).status, 404, "there is nothing to clear twice");
  assert.equal((await over(pip, "pippin", "Peregrin")).status, 200, "naming yourself is setting your own");

  await set(sam, "Sam the Gardener");
  assert.deepEqual(JSON.parse((await door(pip, { name: "samwise", display: "" })).content[0].text), { name: "samwise", display: "" }, "a moderator clears one through the MCP door");
  await set(sam, "Sam the Gardener");
  assert.deepEqual((await over({ key: OWNER, as: max.as }, "samwise", "")).data, { name: "samwise", display: "" }, "the innkeeper clears another's");
  assert.equal((await here()).samwise, undefined);
  assert.equal((await set(sam, "Sam again")).status, 200, "the name sets a new one after");
});

test("the innkeeper sets one too, and the MCP door sets one", async () => {
  const { call, sam, here } = await innWithTwoSeats();
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  await call("GET", "/api/rooms/lobby/messages?as=" + encodeURIComponent(max.as), OWNER);
  assert.deepEqual((await call("POST", "/api/display", OWNER, { as: max.as, display: "Max" })).data, { name: "@max", display: "Max" });
  assert.equal((await here())["@max"], "Max");
  const result = (await call("POST", "/mcp", sam.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "display_name", arguments: { as: sam.as, display: "Sam" } } })).data.result;
  assert.deepEqual(JSON.parse(result.content[0].text), { name: "samwise", display: "Sam" });
  assert.equal((await here()).samwise, "Sam");
});
