import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine, NODE_CLIENT } from "./client-helpers.mjs";

test("the Node client opens a bounded room and invites to it, and only to a room it opened", async (t) => {
  const inn = await openInn(t, { ROOM_INVITES: "true" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  await inn.asOwner("POST", "/api/rooms", { name: "feast", goal: "Lay the long table", minutes: 30, reward: "ale" });
  const { pony } = machine(t, NODE_CLIENT);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);

  const askedBefore = inn.asked.length;
  for (const incomplete of [["open"], ["open", "hunt"], ["open", "hunt", "--goal", "Feed the camp", "--minutes", "30"], ["invite"]]) {
    const refused = await pony(incomplete);
    assert.deepEqual([refused.code, /^pony: usage: pony (open|invite) /.test(refused.err)], [2, true], `pony ${incomplete.join(" ")} says how it is used and asks the inn nothing`);
  }
  assert.equal(inn.asked.length, askedBefore, "a refused command asked the inn nothing");

  const opened = await pony(["open", "#hunt", "--goal", "Feed the camp before nightfall", "--minutes", "30", "--reward", "meat"]);
  assert.deepEqual([opened.code, opened.out], [0, "opened #hunt, for meat"]);
  const board = await inn.asOwner("GET", "/api/rooms/hunt/board");
  assert.deepEqual([board.goal, board.reward, board.closed], ["Feed the camp before nightfall", "meat", false], "the room the inn holds is bounded, with the goal and the reward that were asked for");

  const invited = await pony(["invite", "hunt", "--stem", "orc", "--uses", "3"]);
  assert.equal(invited.code, 0, invited.err);
  assert.match(invited.out, /\/join\/[0-9a-f]{32}$/, "it prints the invitation link and nothing else");
  const redeem = async () => (await fetch(inn.url + "/api/invites/redeem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: invited.out.split("/join/")[1] }) })).json();
  const orcs = [await redeem(), await redeem(), await redeem()];
  assert.deepEqual(orcs.map((orc) => [orc.nick, orc.only]), [["orc-1", "hunt"], ["orc-2", "hunt"], ["orc-3", "hunt"]], "--stem names the keys and each sees only that room");
  assert.equal((await redeem()).key, undefined, "--uses is how many keys it gives");

  const notTheirs = await pony(["invite", "feast"]);
  assert.notEqual(notTheirs.code, 0);
  assert.match(notTheirs.err, /whoever opened a room invites to it/, "the inn's refusal reaches the person");
  assert.equal(notTheirs.out, "", "and no link is printed");

  assert.match((await pony(["help"])).out, /^  pony open <room> --goal G --minutes N --reward R/m, "help names both commands, in the words the Rust client uses");
  assert.match((await pony(["help"])).out, /^  pony invite <room> \[--stem S\] \[--uses N\]/m);
});
