import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

async function room() {
  const call = serverOn(makeEnv({}));
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  await call("POST", "/api/rooms", sam.key, HUNT);
  const work = (who, path = "", body = {}) => call("POST", "/api/rooms/hunt/contracts" + path, who.key, { as: who.as, ...body });
  const board = async () => (await call("GET", "/api/rooms/hunt/board", pip.key)).data;
  const lines = async () => (await call("GET", "/api/rooms/hunt/messages", sam.key)).data.messages;
  const proven = async (who, title) => {
    const n = (await work(sam, "", { title })).data.contract;
    await work(nob, `/${n}/value`, { pints: 2 });
    await work(who, `/${n}/claim`);
    await work(who, `/${n}/proof`, { body: "done" });
    return n;
  };
  return { call, nob, sam, pip, work, board, lines, proven };
}

test("a board shows proven pieces per name even when nobody has won any reward", async () => {
  const { sam, pip, board, proven } = await room();
  assert.deepEqual((await board()).proven, [], "no work, nothing proven");
  await proven(pip, "Bring down a boar");
  await proven(pip, "Skin a rabbit");
  await proven(sam, "Gather firewood");
  const shown = await board();
  assert.deepEqual(shown.tally, [], "nothing is accepted, so no reward is won");
  assert.deepEqual(shown.proven, [{ name: "pippin", pieces: 2 }, { name: "samwise", pieces: 1 }], "proven pieces are counted per taker, most first");
});

test("a cancelled piece does not count as proven", async () => {
  const { nob, pip, work, board, proven } = await room();
  await work(nob, "", { title: "Keeps the room open" });
  const cancelled = await proven(pip, "Bring down a boar");
  await work(nob, `/${cancelled}/cancel`);
  assert.deepEqual((await board()).proven, [], "cancelled work was proven but is not counted");
  await proven(pip, "Skin a rabbit");
  assert.deepEqual((await board()).proven, [{ name: "pippin", pieces: 1 }]);
});

test("the closing line names who proved what when proven work was left unaccepted", async () => {
  const { call, sam, pip, nob, work, lines, proven } = await room();
  await proven(pip, "Bring down a boar");
  await proven(sam, "Gather firewood");
  await work(nob, "", { title: "Never started" });
  assert.equal((await call("POST", "/api/rooms/hunt/close", OWNER)).status, 200);
  const last = (await lines()).at(-1);
  assert.deepEqual([last.nick, last.body], ["#board", "🏁 the room was closed early and this room is closed. Final tally: nobody won any meat. Proven: pippin 1, samwise 1"]);
});
