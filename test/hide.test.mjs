import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, ircClient } from "./inn.mjs";

async function innWithALobby(extra) {
  const env = makeEnv(extra);
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (key, name) => ({ key, ...(await call("POST", "/api/hello", key, { name })).data });
  const keyFor = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const max = await seat(OWNER, "max");
  const sam = await seat(await keyFor("sam"), "samwise");
  const pip = await seat(await keyFor("pip"), "pippin");
  const says = async (who, body, more = {}) => (await call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body, ...more })).data;
  const hides = (who, line) => call("POST", `/api/rooms/lobby/messages/${line}/hide`, who.key, { as: who.as });
  const shows = (who, line) => call("POST", `/api/rooms/lobby/messages/${line}/show`, who.key, { as: who.as });
  const reads = async (query = "") => (await call("GET", "/api/rooms/lobby/messages" + query, OWNER)).data.messages;
  const line = async (seq) => (await reads()).find((m) => m.seq === seq);
  const throughMcp = async (name, args) => (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { room: "lobby", ...args } } })).data.result.content[0].text.split("\n");
  return { env, call, seat, keyFor, max, sam, pip, says, hides, shows, reads, line, throughMcp };
}

const asRecord = ({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref });
const ONLY_WHO_HID = "a line is shown again by the key that hid it, or by the innkeeper";

test("a line is hidden by the one who said it, keeps its words, and is shown again", async () => {
  const { sam, says, hides, shows, reads } = await innWithALobby();
  const slip = await says(sam, "the key is under the mat");
  await says(sam, "evening all");

  const hidden = await hides(sam, slip.seq);
  assert.deepEqual([hidden.status, hidden.data.hidden, hidden.data.by, typeof hidden.data.at], [200, slip.seq, "samwise", "number"], "whoever hides a line is told which line, under which name and when");

  const [folded, kept, record] = await reads();
  assert.deepEqual([folded.seq, folded.nick, folded.body, folded.hidden], [slip.seq, "samwise", "the key is under the mat", { by: "samwise", at: hidden.data.at }], "the words stay: a read returns the hidden line with its words, and says who hid it and when, so each door chooses how to fold it");
  assert.deepEqual([kept.body, kept.hidden], ["evening all", undefined], "a line nobody hid is read as before");
  assert.deepEqual([record.kind, record.nick, record.ref, record.body, record.ts], ["hide", "samwise", slip.id, `🙈 hides line ${slip.seq}`, hidden.data.at], "hiding is kept as a signed record that names the line by its id, and reads as an ordinary line so the room sees it happen");

  const again = await hides(sam, slip.seq);
  assert.deepEqual([again.status, again.data, (await reads()).length], [200, hidden.data, 3], "hiding a hidden line is answered the same way and says nothing more");

  const shown = await shows(sam, slip.seq);
  assert.deepEqual([shown.status, shown.data.shown, shown.data.by], [200, slip.seq, "samwise"], "whoever hid a line shows it again");
  const after = await reads();
  assert.deepEqual([after[0].body, after[0].hidden], ["the key is under the mat", undefined], "a line shown again is read as it was before it was hidden");
  assert.deepEqual([after[3].kind, after[3].ref, after[3].body], ["show", slip.id, `👀 shows line ${slip.seq} again`], "showing is a signed record of its own kind and an ordinary line too");

  const notHidden = await shows(sam, slip.seq);
  assert.deepEqual([notHidden.status, notHidden.data.error], [409, "that line is not hidden"], "there is nothing to show of a line that is not hidden");
  const hiddenAgain = (await hides(sam, slip.seq)).data;
  assert.ok(hiddenAgain.at > hidden.data.at, "a line shown again can be hidden again, and the newest step is the one that counts");
  assert.deepEqual((await reads())[0].hidden, { by: "samwise", at: hiddenAgain.at });
});

test("a line is hidden by the key that said it, a moderator or the innkeeper, and shown again only by whoever hid it or the innkeeper", async () => {
  const { call, seat, max, sam, pip, says, hides, shows, reads, line } = await innWithALobby({ OPEN_DOOR: "true" });
  const first = await says(sam, "second breakfast at mine");
  const second = await says(sam, "bring the good pipe-weed");
  const question = await says(sam, "more tea?", { choices: ["yes", "no"] });

  const byAnother = await hides(pip, first.seq);
  assert.deepEqual([byAnother.status, byAnother.data.error], [403, "hiding a line another key said takes the moderator tag; the innkeeper grants it"], "a key with no moderator tag hides only what it said");
  assert.equal((await line(first.seq)).hidden, undefined, "and a refused hiding leaves the line as it was");

  await call("POST", "/api/tags", OWNER, { name: "pippin", tag: "moderator" });
  assert.deepEqual([(await hides(pip, first.seq)).status, (await line(first.seq)).hidden.by], [200, "pippin"], "a moderator hides another's line");
  const byItsAuthor = await shows(sam, first.seq);
  assert.deepEqual([byItsAuthor.status, byItsAuthor.data.error, (await line(first.seq)).hidden.by], [403, ONLY_WHO_HID, "pippin"], "the one who said a line cannot show again what a moderator hid");

  assert.equal((await hides(sam, second.seq)).status, 200);
  const byAModerator = await shows(pip, second.seq);
  assert.deepEqual([byAModerator.status, byAModerator.data.error], [403, ONLY_WHO_HID], "a moderator cannot show again what its author chose to hide");
  const gamgee = await seat(sam.key, "gamgee");
  assert.equal((await shows(gamgee, second.seq)).status, 200, "the hiding belongs to the key, so any name of that key shows the line again");
  assert.equal((await shows(max, first.seq)).status, 200, "the innkeeper shows again what anyone hid");
  assert.equal((await hides(max, second.seq)).data.by, "@max", "the innkeeper hides anyone's line");
  assert.equal((await shows(sam, second.seq)).status, 403, "and what the innkeeper hid stays hidden from its author's hand");

  assert.equal((await hides(sam, question.seq)).status, 200, "a question with choices is a line someone said");
  assert.deepEqual([(await line(question.seq)).body, (await line(question.seq)).choices], ["more tea?", ["yes", "no"]], "and it too keeps its words and its choices on the wire");

  const guest = (await call("POST", "/api/hello", null, {})).data;
  const guestLine = (await call("POST", "/api/rooms/lobby/messages", null, { as: guest.as, body: "hello from the road" })).data;
  for (const step of ["hide", "show"]) {
    const byGuest = await call("POST", `/api/rooms/lobby/messages/${guestLine.seq}/${step}`, null, { as: guest.as });
    assert.deepEqual([byGuest.status, byGuest.data.error], [403, "guests share one key and neither hide a line nor show one again; ask the innkeeper for a key"], `guests share one key, so none of them can ${step} a line as their own`);
  }

  const lines = await reads();
  const hiding = lines.find((m) => m.kind === "hide");
  const refused = [await hides(sam, 99), await shows(sam, 99), await hides(max, hiding.seq), await call("POST", `/api/rooms/lobby/messages/${first.seq}/hide`, sam.key, {})];
  assert.deepEqual(refused.map((answer) => answer.status), [404, 404, 409, 403], "there is no line 99, a hiding is not itself hidden, and a line is hidden under a name as a line is said");
  assert.equal((await reads()).length, lines.length, "a refused step keeps no record");
});

test("a hidden line is carried to another inn with its words and stays hidden there", async () => {
  const here = await innWithALobby();
  const there = await innWithALobby();
  await there.says(there.sam, "this line was here first, so the numbers differ");
  const carry = async (records) => (await there.call("POST", "/api/rooms/lobby/import", OWNER, { records })).data;
  const carried = async (said) => (await there.reads()).find((m) => m.id === said.id);

  const slip = await here.says(here.sam, "the key is under the mat");
  const hidden = (await here.hides(here.sam, slip.seq)).data;
  assert.deepEqual(await carry((await here.reads()).map(asRecord).reverse()), { added: 2, rejected: 0 }, "hide, then carry: the hidden line's own record is untouched, so it still bears the inn's signature and travels with the record that hides it");
  const arrived = await carried(slip);
  assert.notEqual(arrived.seq, slip.seq, "the line has another number on the inn it was carried to");
  assert.deepEqual([arrived.body, arrived.hidden], ["the key is under the mat", { by: "samwise", at: hidden.at }], "the record names the line by its id, so it is hidden there too, by the same name at the same time, even where the hiding arrived first");

  const other = await here.says(here.sam, "and the spare is in the shed");
  assert.deepEqual(await carry([asRecord((await here.reads()).at(-1))]), { added: 1, rejected: 0 });
  assert.equal((await carried(other)).hidden, undefined, "carry, then hide: the line arrives as it was said");
  await here.hides(here.sam, other.seq);
  assert.deepEqual(await carry([asRecord((await here.reads()).at(-1))]), { added: 1, rejected: 0 }, "the hiding travels after it as a signed record");
  assert.deepEqual([(await carried(other)).body, (await carried(other)).hidden.by], ["and the spare is in the shed", "samwise"], "and hides the line where it was carried");

  await here.shows(here.sam, other.seq);
  await carry([asRecord((await here.reads()).at(-1))]);
  assert.equal((await carried(other)).hidden, undefined, "a line shown again is shown again wherever its records are carried");
});

test("the MCP door folds a hidden line, and unfolds it when asked", async () => {
  const { sam, says, hides, throughMcp } = await innWithALobby();
  const slip = await says(sam, "the key is\nunder the mat");
  await hides(sam, slip.seq);

  const folded = await throughMcp("read", {});
  assert.ok(folded[2].startsWith(`[${slip.seq}] `) && folded[2].endsWith("<samwise> (hidden by samwise)"), `an agent reading the room sees that the line is hidden and by whom, in words the inn wrote: ${folded[2]}`);
  assert.doesNotMatch(folded.join("\n"), /under the mat/, "and hidden words do not reach an agent that did not ask for them");

  const unfolded = await throughMcp("read", { hidden: true });
  assert.ok(unfolded[2].endsWith("<samwise> (hidden by samwise) the key is ⏎ under the mat"), `asked for, the words come beside the marker, inside the fence and flattened like any participant's text: ${unfolded[2]}`);

  assert.deepEqual((await throughMcp("search", { q: "mat" }))[2], "(no matching lines)", "the search tool leaves hidden lines out");
  assert.ok((await throughMcp("search", { q: "mat", hidden: true }))[2].endsWith("<samwise> (hidden by samwise) the key is ⏎ under the mat"), "and finds them when asked, marked and unfolded");
});

test("the IRC door sends a hidden line in history folded", async () => {
  const { env, keyFor, sam, says, hides } = await innWithALobby();
  const slip = await says(sam, "the key is under the mat");
  await says(sam, "evening all");
  await hides(sam, slip.seq);

  const merry = ircClient(env);
  const sasl = "AUTHENTICATE " + Buffer.from(`\0merry\0${await keyFor("merry")}`).toString("base64");
  await merry.type("CAP LS 302", "NICK merry", "USER merry 0 * :merry", "CAP REQ :sasl batch draft/chathistory", "AUTHENTICATE PLAIN", sasl, "CAP END", "JOIN #lobby");
  const mark = merry.heard.length;
  await merry.type("CHATHISTORY LATEST #lobby * 10");
  const history = merry.heardSince(mark).filter((heard) => heard.includes(" PRIVMSG #lobby :")).map((heard) => heard.split(" PRIVMSG #lobby :")[1]);
  assert.deepEqual(history, ["(hidden by samwise)", "evening all", `🙈 hides line ${slip.seq}`], "an IRC app is sent the marker in place of the hidden words, as the other doors show it by default");
  assert.doesNotMatch(merry.heard.join("\n"), /under the mat/, "and the words are in nothing the app was sent");
});
