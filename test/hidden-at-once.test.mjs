import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innWithALine() {
  const env = makeEnv();
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const slip = (await call("POST", "/api/rooms/lobby/messages", sam.key, { as: sam.as, body: "the key is under the mat" })).data.seq;
  const hides = (who) => call("POST", `/api/rooms/lobby/messages/${slip}/hide`, who.key, { as: who.as });
  const shows = (who) => call("POST", `/api/rooms/lobby/messages/${slip}/show`, who.key, { as: who.as });
  const lines = async () => (await call("GET", "/api/rooms/lobby/messages", OWNER)).data.messages;
  const room = env.ROOMS.get(env.ROOMS.idFromName("lobby"));
  const justBeforeItsStep = (crossing) => {
    const inItsTurn = room.hideOrShow.bind(room);
    room.hideOrShow = async (step) => {
      room.hideOrShow = inItsTurn;
      await crossing();
      return inItsTurn(step);
    };
  };
  return { max, nob, sam, slip, hides, shows, lines, justBeforeItsStep };
}

const ONLY_WHO_HID = "a line is shown again by the key that hid it, or by the innkeeper";

test("a line a moderator hides while its author hides it is hidden once, by whoever was first", async () => {
  const { nob, sam, slip, hides, shows, lines, justBeforeItsStep } = await innWithALine();
  let first;
  justBeforeItsStep(async () => { first = await hides(nob); });
  const second = await hides(sam);
  assert.deepEqual([second.status, second.data], [200, first.data], "the hide that comes second finds the line hidden and is answered as any hide of a hidden line is: with the hide that stands");
  assert.deepEqual((await lines()).filter((line) => line.kind === "hide").map((line) => line.nick), ["nob"], "and says nothing more in the room");
  const shown = await shows(sam);
  assert.deepEqual([shown.status, shown.data.error], [403, ONLY_WHO_HID], "so an author cannot take over a moderator's hide by hiding at the same moment, and then show the line again");
});

test("a line hidden again by someone else while it is being shown stays hidden", async () => {
  const { max, nob, sam, slip, hides, shows, lines, justBeforeItsStep } = await innWithALine();
  await hides(sam);
  justBeforeItsStep(async () => {
    assert.equal((await shows(max)).status, 200);
    assert.equal((await hides(nob)).status, 200, "between the author's reading and the author's step, the line is shown and a moderator hides it");
  });
  const early = await shows(sam);
  assert.deepEqual([early.status, early.data.error], [409, "that line was hidden again as you showed it; show it again"], "the author was allowed to show a line the author hid, not the one a moderator has hidden since");
  assert.equal((await lines()).find((line) => line.seq === slip).hidden.by, "nob", "the moderator's hide stands");
  assert.deepEqual([(await shows(sam)).status, (await shows(sam)).data.error], [403, ONLY_WHO_HID], "asked again, the author is told the rule");
});

test("a line shown by someone else while it is being shown is shown once", async () => {
  const { max, sam, shows, hides, lines, justBeforeItsStep } = await innWithALine();
  await hides(sam);
  justBeforeItsStep(async () => { assert.equal((await shows(max)).status, 200); });
  const second = await shows(sam);
  assert.deepEqual([second.status, second.data.error], [409, "that line is not hidden"], "the show that comes second finds nothing to show");
  assert.equal((await lines()).filter((line) => line.kind === "show").length, 1, "and the room is told once that the line is shown again");
});
