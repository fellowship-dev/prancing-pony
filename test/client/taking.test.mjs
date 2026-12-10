import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

test("pony taking shows how work is taken in a room, and a moderator turns one taker on and off there", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "forge" });
  await inn.asOwner("POST", "/api/rooms", { name: "kitchen" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);

  assert.equal((await pony(["taking", "forge"])).out, "#forge: several may take one piece of work and share it");
  const refused = await pony(["taking", "forge", "one"]);
  assert.equal(refused.code, 8, "a plain key is refused for want of a tag, and the client reports it so");
  assert.match(refused.err, /changing how a room's work is taken takes the moderator tag/);

  await inn.asOwner("POST", "/api/tags", { name: "frodo", tag: "moderator" });
  assert.equal((await pony(["taking", "#forge", "one", "--minutes", "30"])).out, "#forge: one taker a piece of work; a claim with no proof goes stale after 30m");
  assert.equal((await pony(["taking", "forge"])).out, "#forge: one taker a piece of work; a claim with no proof goes stale after 30m");
  assert.equal((await pony(["taking", "kitchen"])).out, "#kitchen: several may take one piece of work and share it", "the other room is as it was");
  assert.deepEqual(await inn.asOwner("GET", "/api/rooms/forge/taking"), { room: "forge", one_taker: true, claim_minutes: 30, may_change: true }, "the inn holds what the client asked for");

  const max = await inn.asOwner("POST", "/api/hello", { name: "Max" });
  const pieces = {};
  for (const room of ["forge", "kitchen"]) {
    pieces[room] = (await pony(["work", room, "propose", "Mend", "the", "stable", "door"])).out.match(/\d+/)[0];
    await inn.asOwner("POST", `/api/rooms/${room}/contracts/${pieces[room]}/claim`, { as: max.as });
  }
  const second = await pony(["work", "forge", "claim", pieces.forge]);
  assert.notEqual(second.code, 0);
  assert.match(second.err, /has taken it; here one piece of work has one taker/, "a second claim is refused in the room that has one taker");
  assert.equal((await pony(["work", "kitchen", "claim", pieces.kitchen])).out.replace(/ \(code [0-9a-f]{8}\)/, ""), `contract ${pieces.kitchen} is now claimed`, "and only there");

  assert.equal((await pony(["taking", "forge", "one"])).out, "#forge: one taker a piece of work; a claim stands until let go");
  assert.equal((await pony(["taking", "forge", "shared"])).out, "#forge: several may take one piece of work and share it");
  assert.equal((await pony(["work", "forge", "claim", pieces.forge])).out.replace(/ \(code [0-9a-f]{8}\)/, ""), `contract ${pieces.forge} is now claimed`, "shared again, the piece takes a second taker");

  for (const unclear of [["taking"], ["taking", "forge", "sometimes"], ["taking", "forge", "one", "--minutes", "soon"], ["taking", "forge", "one", "--minutes", "1.5"], ["taking", "forge", "one", "--minutes", ""]]) {
    const unknown = await pony(unclear);
    assert.deepEqual([unknown.code, unknown.err], [2, "pony: usage: pony taking <room> [one [--minutes N] | shared]"], `pony ${unclear.join(" ")}`);
  }
  assert.match((await pony(["help"])).out, /^  pony taking <room> \[one \| shared\]/m, "help names the command");
});
