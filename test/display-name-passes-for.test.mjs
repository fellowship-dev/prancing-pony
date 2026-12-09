import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

// A display name is free text shown beside a username. The inn refuses one that
// copies another's username; these are the ways one can still pass for someone else.

async function inn() {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    await call("GET", "/api/rooms/lobby/messages?as=" + encodeURIComponent(me.as), key);
    return { key, ...me };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const shown = async () => Object.fromEntries((await call("GET", "/api/rooms/lobby/who", pip.key)).data.here.map((person) => [person.nick, person.display]));
  const set = (who, display) => call("POST", "/api/display", who.key, { as: who.as, display });
  return { call, seat, sam, pip, shown, set };
}

test("a display name carries nothing that turns its letters around or hides in it", async () => {
  const { sam, set, shown } = await inn();
  for (const [what, display] of [["right-to-left override", "‮nippip"], ["right-to-left mark", "‏nippip"], ["isolate", "⁧nippip⁩"], ["zero-width space", "Sam​ the Gardener"]]) {
    const answer = await set(sam, display);
    const kept = answer.status === 200 ? (await shown()).samwise : "";
    assert.equal(/[؜​-‏‪-‮⁠-⁩﻿]/.test(kept || ""), false, `${what}: refused or removed, but who returned ${JSON.stringify(kept)}; a page that honours it shows "pippin"`);
  }
});

test("a display name does not start with the mark of the innkeeper or of the board", async () => {
  const { sam, set } = await inn();
  for (const display of ["@innkeeper", "@gandalf", "#board"]) {
    assert.notEqual((await set(sam, display)).status, 200, `${display}: an @ name is the innkeeper's and #board is the inn's own voice`);
  }
});

test("a username taken after a display name was set does not leave the two side by side", async () => {
  const { seat, sam, set, shown } = await inn();
  assert.equal((await set(sam, "Gandalf")).status, 200, "nobody is called gandalf yet");
  const late = await call_hello(seat);
  const now = await shown();
  assert.ok(!(late && now.samwise === "Gandalf"), "gandalf sat down and samwise is still shown as Gandalf: the inn refuses that copy when it is made in the other order");
});

async function call_hello(seat) {
  try { return (await seat("gan", "gandalf")).nick === "gandalf"; } catch { return false; }
}

test("a display name spelled with look-alike letters does not pass for another's username", async () => {
  const { sam, set } = await inn();
  for (const [what, display] of [["Cyrillic р", "рippin"], ["fullwidth letters", "ｐｉｐｐｉｎ"], ["Cyrillic і", "pіppіn"]]) {
    assert.notEqual((await set(sam, display)).status, 200, `${what}: ${display} reads as pippin`);
  }
});
