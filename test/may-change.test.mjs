import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const HUNT = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

async function inn(extra = {}) {
  const call = makeServer(extra);
  const seat = async (label, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: label })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: label, tag });
    return { key, as: me.as };
  };
  const sam = await seat("sam");
  const pip = await seat("pip");
  const nob = await seat("nob", ["moderator"]);
  const max = { key: OWNER, as: (await call("POST", "/api/hello", OWNER, { name: "max" })).data.as };
  const guest = { key: null, as: "" };
  await call("POST", "/api/rooms", OWNER, { name: "plain" });
  await call("POST", "/api/rooms", sam.key, { name: "den" });
  await call("POST", "/api/rooms", sam.key, { name: "hunt", ...HUNT });
  const said = async (room, who, what) => (await call("GET", `/api/rooms/${room}/${what}`, who.key)).data.may_change;
  const done = async (room, who, what) => (await call("POST", `/api/rooms/${room}/${what}`, who.key, what === "note" ? { as: who.as, body: "Ponies are fed at six" } : { one_taker: false })).status === 200;
  const saidAndDone = async (room, who, what) => [await said(room, who, what), await done(room, who, what)];
  return { call, sam, pip, nob, max, guest, said, saidAndDone };
}

for (const what of ["taking", "note"]) {
  test(`reading a room's ${what} says whether this caller may change it, and the door that changes it agrees`, async () => {
    const { sam, pip, nob, max, saidAndDone } = await inn();
    assert.deepEqual(await saidAndDone("hunt", sam, what), [true, true], "whoever opened the bounded room");
    assert.deepEqual(await saidAndDone("hunt", pip, what), [false, false], "another key in that room");
    assert.deepEqual(await saidAndDone("den", sam, what), [false, false], "whoever opened a room that is not bounded");
    assert.deepEqual(await saidAndDone("plain", pip, what), [false, false], "a plain key");
    for (const room of ["plain", "den", "hunt"]) {
      assert.deepEqual(await saidAndDone(room, nob, what), [true, true], `a moderator in ${room}`);
      assert.deepEqual(await saidAndDone(room, max, what), [true, true], `the innkeeper in ${room}`);
    }
  });

  test(`a guest is told they may not change a room's ${what}`, async () => {
    const { guest, nob, saidAndDone } = await inn({ OPEN_DOOR: "true" });
    assert.deepEqual(await saidAndDone("plain", guest, what), [false, false]);
    assert.deepEqual(await saidAndDone("plain", nob, what), [true, true], "and a moderator of the same inn may");
  });

  test(`nobody may change the ${what} of an archived room, and they are told so`, async () => {
    const { call, sam, nob, max, saidAndDone } = await inn();
    assert.equal((await call("POST", "/api/rooms/hunt/archive", nob.key, { as: nob.as })).status, 200);
    for (const who of [sam, nob, max]) assert.deepEqual(await saidAndDone("hunt", who, what), [false, false]);
    assert.equal((await call("POST", "/api/rooms/hunt/unarchive", nob.key, { as: nob.as })).status, 200);
    assert.deepEqual(await saidAndDone("hunt", sam, what), [true, true], "brought back, its opener may again");
  });
}

test("a bounded room that has closed takes no new note and still says how its work is taken", async () => {
  const { call, sam, nob, max, saidAndDone } = await inn();
  assert.equal((await call("POST", "/api/rooms/hunt/close", sam.key, {})).status, 200);
  for (const who of [sam, nob, max]) {
    assert.deepEqual(await saidAndDone("hunt", who, "note"), [false, false]);
    assert.deepEqual(await saidAndDone("hunt", who, "taking"), [true, true]);
  }
});

test("the MCP room_taking tool says it as HTTP does", async () => {
  const { call, sam, pip, nob } = await inn();
  const read = async (who, room) => JSON.parse((await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "room_taking", arguments: { room } } })).data.result.content[0].text).may_change;
  assert.deepEqual([await read(sam, "hunt"), await read(pip, "hunt"), await read(nob, "plain"), await read(sam, "plain")], [true, false, true, false]);
});
