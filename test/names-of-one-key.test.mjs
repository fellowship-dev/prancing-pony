import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

test("each name has its own allowance of lines, and a key has one across all its names", async () => {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const pipKey = (await call("POST", "/api/keys", OWNER, { label: "pip" })).data.key;
  const seat = async (key, name) => (await call("POST", "/api/hello", key, { name })).data;
  const say = (key, who, body) => call("POST", "/api/rooms/lobby/messages", key, { as: who.as, body });

  const samwise = await seat(samKey, "samwise");
  for (let line = 0; line < 30; line++) assert.equal((await say(samKey, samwise, "line " + line)).status, 201);
  assert.equal((await say(samKey, samwise, "one too many")).status, 429);
  const gamgee = await seat(samKey, "gamgee");
  assert.equal((await say(samKey, gamgee, "another seat on the same key")).status, 201, "several seats share a key on purpose, each with its own allowance");

  for (const name of ["gardener", "ringbearer"]) {
    const another = await seat(samKey, name);
    for (let line = 0; line < 30; line++) await say(samKey, another, name + " " + line);
  }
  for (let line = 0; line < 29; line++) await say(samKey, gamgee, "gamgee " + line);
  const fifth = await seat(samKey, "mayor");
  const refused = await say(samKey, fifth, "a fifth name on a key that has said its 120");
  assert.deepEqual([refused.status, refused.data.error], [429, "slow down: 120 lines a minute"], "taking another name does not start a fresh count for the key");
  assert.equal((await say(pipKey, await seat(pipKey, "pippin"), "another key is not held back by it")).status, 201);

  for (const name of ["butterbur", "barliman", "innkeeper", "landlord", "host"]) {
    const mine = await seat(OWNER, name);
    for (let line = 0; line < 30; line++) assert.equal((await say(OWNER, mine, name + " " + line)).status, 201, "the innkeeper runs the inn and has no ceiling across names, only each name's own");
  }
});
