import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const HOSTILE = JSON.parse(readFileSync(new URL("./hostile-lines.json", import.meta.url), "utf8"));

async function innWithTheDoor() {
  const env = makeEnv({ LINE_LENGTH: "4000" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (key, name, tags = []) => {
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as };
  };
  const keyFor = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const says = async (who, body) => (await call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body })).data.seq;
  const door = async (who, name, line) => {
    const { result } = (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { room: "lobby", as: who.as, line } } })).data;
    return result.isError ? { refused: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  const hiddenBy = async (line) => (await call("GET", "/api/rooms/lobby/messages", OWNER)).data.messages.find((m) => m.seq === line).hidden?.by;
  const nobodyIsSlowedDown = () => env.ROOMS.get(env.ROOMS.idFromName("lobby")).sayTimesByLimiter.clear();
  return {
    call, says, door, hiddenBy, nobodyIsSlowedDown,
    max: await seat(OWNER, "max"), sam: await seat(await keyFor("sam"), "samwise"), pip: await seat(await keyFor("pip"), "pippin"),
    nob: await seat(await keyFor("nob"), "nob", ["moderator"]),
  };
}

test("through the MCP door a line is hidden by the key that said it, a moderator or the innkeeper", async () => {
  const { says, door, hiddenBy, max, sam, pip, nob } = await innWithTheDoor();
  const [own, moderated, owners] = [await says(sam, "the key is under the mat"), await says(sam, "and the spare is in the barn"), await says(sam, "tell no one")];

  assert.match((await door(pip, "hide_line", own)).refused, /hiding a line another key said takes the moderator tag/, "a key with no moderator tag hides only what it said");
  assert.equal(await hiddenBy(own), undefined, "and the refused hide hid nothing");

  const byAuthor = await door(sam, "hide_line", own);
  assert.deepEqual([byAuthor.hidden, byAuthor.by, typeof byAuthor.at], [own, "samwise", "number"], "the answer names the line, who hid it and when");
  assert.deepEqual(await door(nob, "hide_line", own), byAuthor, "hiding a hidden line is answered with the hide that stands");
  assert.equal((await door(nob, "hide_line", moderated)).by, "nob", "a moderator hides a line another key said");
  assert.equal((await door(max, "hide_line", owners)).by, "@max", "so does the innkeeper");
  assert.deepEqual([await hiddenBy(own), await hiddenBy(moderated), await hiddenBy(owners)], ["samwise", "nob", "@max"]);

  assert.match((await door(sam, "hide_line", 999)).refused, /no such line/);
  assert.match((await door(sam, "hide_line", moderated + 2)).refused, /only a line someone said is hidden or shown again/, "the line that says a line was hidden is not itself hidden");
});

test("through the MCP door a hidden line is shown again only by whoever hid it or the innkeeper", async () => {
  const { says, door, hiddenBy, max, sam, pip, nob } = await innWithTheDoor();
  const [own, moderated] = [await says(sam, "the key is under the mat"), await says(sam, "and the spare is in the barn")];
  await door(sam, "hide_line", own);
  await door(nob, "hide_line", moderated);

  const ONLY_WHO_HID = /a line is shown again by the key that hid it, or by the innkeeper/;
  assert.match((await door(pip, "show_line", own)).refused, ONLY_WHO_HID, "another participant does not show it");
  assert.match((await door(nob, "show_line", own)).refused, ONLY_WHO_HID, "nor a moderator who did not hide it");
  assert.match((await door(sam, "show_line", moderated)).refused, ONLY_WHO_HID, "nor the author, when a moderator hid it");
  assert.deepEqual([await hiddenBy(own), await hiddenBy(moderated)], ["samwise", "nob"], "each refused show left the line hidden");

  const shown = await door(sam, "show_line", own);
  assert.deepEqual([shown.shown, shown.by, typeof shown.at], [own, "samwise", "number"]);
  assert.equal((await door(max, "show_line", moderated)).by, "@max", "the innkeeper shows a line anyone hid");
  assert.deepEqual([await hiddenBy(own), await hiddenBy(moderated)], [undefined, undefined]);
  assert.match((await door(sam, "show_line", own)).refused, /that line is not hidden/);
});

test("the answer to hide_line and show_line holds a line number, a name and a time, and none of the line's words", async () => {
  const { call, says, door, nobodyIsSlowedDown, sam, nob } = await innWithTheDoor();
  let tried = 0;
  for (const hostile of HOSTILE) {
    nobodyIsSlowedDown();
    const body = `«${hostile.body.repeat(hostile.times || 1)}»`;
    if (body.length > 4000) continue;
    tried += 1;
    const line = await says(sam, body);
    for (const [step, field] of [["hide_line", "hidden"], ["show_line", "shown"]]) {
      nobodyIsSlowedDown();
      const { result } = (await call("POST", "/mcp", nob.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: step, arguments: { room: "lobby", as: step === "hide_line" ? nob.as : nob.as, line } } })).data;
      const answer = result.content[0].text;
      assert.notEqual(result.isError, true, `${step} of a hostile line (${hostile.kind}) was refused: ${answer}`);
      assert.deepEqual(Object.keys(JSON.parse(answer)).sort(), [field, "by", "at"].sort(), `${step}, ${hostile.kind}: the answer has three fields and no room for the line's words`);
      assert.deepEqual([JSON.parse(answer)[field], JSON.parse(answer).by], [line, "nob"], "a number, and a name the inn keeps to a-z, 0-9, _ and -");
      assert.equal(/[«»\n]/.test(answer), false, `${step}, ${hostile.kind}: nothing the author wrote is in the answer, so there is nothing to fence`);
    }
  }
  assert.ok(tried > HOSTILE.length / 2, `${tried} of ${HOSTILE.length} hostile lines were short enough to say`);
});
