import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

test("pony say, work claim, prove, release and propose to a room that has closed all say so and exit with the same typed code", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const max = await inn.asOwner("POST", "/api/hello", { name: "Max" });
  const contractAt = async (title) => {
    const { contract } = await inn.asOwner("POST", "/api/rooms/hunt/contracts", { as: max.as, title });
    await inn.asOwner("POST", `/api/rooms/hunt/contracts/${contract}/value`, { as: max.as, pints: 1 });
    return String(contract);
  };
  const held = await contractAt("Bring down a boar");
  const free = await contractAt("Dress the boar");
  assert.equal((await pony(["work", "hunt", "claim", held])).code, 0, "work is taken while the room is open");

  await inn.asOwner("POST", "/api/rooms/hunt/close");

  const closed = [2, `pony: ${inn.url} said 409: this room has closed: its work is finished or its time is up; it can still be read`];
  const refused = async (...args) => { const answer = await pony(args); return [answer.code, answer.err]; };
  assert.deepEqual(await refused("say", "hunt", "one", "more", "thing"), closed, "say");
  assert.deepEqual(await refused("work", "hunt", "claim", free), closed, "work claim");
  assert.deepEqual(await refused("work", "hunt", "prove", held, "on", "the", "spit"), closed, "work prove");
  assert.deepEqual(await refused("work", "hunt", "release", held), closed, "work release");
  assert.deepEqual(await refused("work", "hunt", "propose", "Smoke", "the", "meat"), closed, "work propose");

  assert.match((await pony(["read", "hunt", "--all"])).out, /this room is closed\./, "and the room can still be read");
  assert.match((await pony(["work", "hunt"])).out, new RegExp(`^${held}  [0-9a-f]{8}  claimed  worth 1  Bring down a boar  \\(taken by frodo\\)`, "m"), "and its work can still be listed");
});
