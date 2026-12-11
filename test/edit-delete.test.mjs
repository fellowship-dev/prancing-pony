import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { OWNER, makeEnv, serverOn, socketInto, ircClient, settle, worker } from "./inn.mjs";
import { Room } from "../src/index.ts";
import { openInn, relayOnce } from "./client-helpers.mjs";

async function innWithALobby(extra, classes) {
  const env = makeEnv(extra, classes);
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (key, name) => ({ key, ...(await call("POST", "/api/hello", key, { name })).data });
  const keyFor = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const max = await seat(OWNER, "max");
  const sam = await seat(await keyFor("sam"), "samwise");
  const pip = await seat(await keyFor("pip"), "pippin");
  const nob = await seat(await keyFor("nob"), "nob");
  await call("POST", "/api/tags", OWNER, { name: "nob", tag: "moderator" });
  const says = async (who, body, more = {}) => (await call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body, ...more })).data;
  const edits = (who, line, body) => call("POST", `/api/rooms/lobby/messages/${line}/edit`, who.key, { as: who.as, body });
  const deletes = (who, line) => call("POST", `/api/rooms/lobby/messages/${line}/delete`, who.key, { as: who.as });
  const history = (who, line) => call("GET", `/api/rooms/lobby/messages/${line}/history`, who.key);
  const reads = async (query = "") => (await call("GET", "/api/rooms/lobby/messages" + query, OWNER)).data;
  const line = async (seq) => (await reads()).messages.find((m) => m.seq === seq);
  const finds = async (q, more = "") => (await call("GET", `/api/rooms/lobby/search?q=${encodeURIComponent(q)}${more}`, pip.key)).data.messages.map((m) => m.seq);
  const throughMcp = async (who, name, args = {}) => (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { room: "lobby", as: who.as, ...args } } })).data.result.content[0].text;
  const stored = () => env.ROOMS.get(env.ROOMS.idFromName("lobby")).ctx.storage.sql.exec("SELECT * FROM messages ORDER BY seq").toArray();
  return { env, call, seat, keyFor, max, sam, pip, nob, says, edits, deletes, history, reads, line, finds, throughMcp, stored };
}

const asRecord = ({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref });
const ONLY_ITS_KEY = "a line is edited only by the key that said it";
const WAS_DELETED = "that line was deleted";

test("the one who said a line gives it new words: it keeps its number and its time, and every reader gets the new words and an edited mark", async () => {
  const { sam, pip, max, seat, says, edits, reads, line, finds, throughMcp } = await innWithALobby();
  const slip = await says(sam, "second breakfast at nine");
  await says(sam, "evening all");

  const edited = await edits(sam, slip.seq, "second breakfast at ten");
  assert.deepEqual([edited.status, edited.data.edited, edited.data.by, typeof edited.data.at], [200, slip.seq, "samwise", "number"], "whoever edits a line is told which line, under which name and when");

  const { messages, events } = await reads("?after=0");
  assert.equal(messages.length, 2, "an edit is no line of its own: the room holds the two lines it held");
  assert.deepEqual([messages[0].seq, messages[0].id, messages[0].ts, messages[0].nick, messages[0].body, messages[0].edited], [slip.seq, slip.id, slip.ts, "samwise", "second breakfast at ten", { at: edited.data.at }], "the line keeps its number, its id, its time and its author, and reads with the new words and when they were given");
  assert.equal(messages[1].edited, undefined, "a line nobody edited is read as before");
  const [step] = events.filter((event) => event.kind === "edit");
  assert.deepEqual([step.ref, step.nick, step.body, step.to, step.ts], [slip.id, "samwise", "second breakfast at ten", slip.seq, edited.data.at], "the edit is a signed record of its own that names the line by its id, listed with what happened since");
  assert.ok(step.id && step.sig && step.id !== slip.id, "with an id and a signature of its own");

  assert.deepEqual([await finds("ten"), await finds("nine")], [[slip.seq], []], "a search finds the line by its new words and no longer by the old");
  const fenced = (await throughMcp(pip, "read")).split("\n");
  assert.ok(fenced[2].endsWith("edited <samwise> second breakfast at ten"), `an agent reading the room is told the line was edited, in a word the inn wrote: ${fenced[2]}`);

  const same = await edits(sam, slip.seq, "second breakfast at ten");
  assert.deepEqual([same.status, same.data.error], [409, "those are its words already"]);
  const gamgee = await seat(sam.key, "gamgee");
  assert.deepEqual([(await edits(gamgee, slip.seq, "second breakfast at eleven")).data.by, (await line(slip.seq)).nick], ["gamgee", "samwise"], "the line belongs to the key, so any name of that key edits it, and it stays under the name that said it");
  const byTool = JSON.parse(await throughMcp(sam, "edit_line", { line: slip.seq, body: "elevenses at eleven" }));
  assert.deepEqual([byTool.edited, byTool.by, (await line(slip.seq)).body], [slip.seq, "samwise", "elevenses at eleven"], "the MCP door edits a line as the HTTP door does");

  const own = await says(max, "the cellar is open");
  assert.equal((await edits(max, own.seq, "the cellar is open until ten")).status, 200, "the innkeeper edits a line of their own");
  const question = await says(sam, "more tea?", { choices: ["yes", "no"] });
  assert.equal((await edits(sam, question.seq, "more tea, anyone?")).status, 200, "a question with choices is a line someone said");
  assert.deepEqual([(await line(question.seq)).body, (await line(question.seq)).choices], ["more tea, anyone?", ["yes", "no"]], "and it keeps its choices");
});

test("nobody but the key that said a line edits it, and only a line someone said here is edited", async () => {
  const { call, max, sam, pip, nob, says, edits, deletes, line, reads } = await innWithALobby({ OPEN_DOOR: "true", HOOKS: "true", IMPORT: "true" });
  const old = (await call("POST", "/api/rooms/lobby/old-lines", OWNER, { source: "slack", lines: [{ key: "C1:1", ts: 1700000000000, nick: "frodo", body: "the ring is found" }] })).data;
  assert.equal(old.added, 1);
  const brought = (await reads()).messages[0];
  const slip = await says(sam, "the key is under the mat");

  for (const [who, why] of [[pip, "a key with no tag"], [nob, "a moderator"], [max, "the innkeeper"]]) {
    const refused = await edits(who, slip.seq, "the key is lost");
    assert.deepEqual([refused.status, refused.data.error], [403, ONLY_ITS_KEY], `${why} does not put words in another's mouth`);
  }
  assert.deepEqual([(await line(slip.seq)).body, (await line(slip.seq)).edited], ["the key is under the mat", undefined], "and a refused edit leaves the line as it was");

  const guest = (await call("POST", "/api/hello", null, {})).data;
  const guestLine = (await call("POST", "/api/rooms/lobby/messages", null, { as: guest.as, body: "hello from the road" })).data;
  const byGuest = await call("POST", `/api/rooms/lobby/messages/${guestLine.seq}/edit`, null, { as: guest.as, body: "hello again" });
  assert.deepEqual([byGuest.status, byGuest.data.error], [403, "guests share one key and edit no line; ask the innkeeper for a key"], "guests share one key, so none of them edits a line as their own");
  const guestDeletes = await call("POST", `/api/rooms/lobby/messages/${guestLine.seq}/delete`, null, { as: guest.as });
  assert.deepEqual([guestDeletes.status, guestDeletes.data.error], [403, "guests share one key and delete no line; ask the innkeeper for a key"], "nor deletes one");

  const imported = await edits(max, brought.seq, "the ring is lost");
  assert.deepEqual([imported.status, imported.data.error], [409, "a line brought in from elsewhere keeps the words it came with"]);

  const hook = (await call("POST", "/api/rooms/lobby/hooks", OWNER, { name: "ci" })).data;
  assert.equal((await call("POST", new URL(hook.url).pathname, null, { text: "the build is green" })).status, 200);
  const hooked = (await reads()).messages.find((m) => m.kind === "hook");
  const ofAHook = await edits(max, hooked.seq, "the build is red");
  assert.deepEqual([ofAHook.status, ofAHook.data.error], [409, "only a line someone said is edited"], "a webhook's line is not edited");

  const job = (await call("POST", "/api/rooms/lobby/contracts", sam.key, { as: sam.as, title: "Mend the stable door" })).data;
  const ofAJob = await edits(sam, job.contract, "Mend the gate");
  assert.deepEqual([ofAJob.status, ofAJob.data.error], [409, "only a line someone said is edited"], "a step of work is not edited");
  assert.equal((await call("POST", "/api/rooms/lobby/note", nob.key, { as: nob.as, body: "boots off at the door" })).status, 200);
  const noted = (await reads()).messages.find((m) => m.kind === "note");
  const noteDeleted = await deletes(nob, noted.seq);
  assert.deepEqual([noteDeleted.status, noteDeleted.data.error], [409, "only a line someone said or a step of work is deleted"], "a room note's line is not deleted");
  const importedDeleted = await deletes(nob, brought.seq);
  assert.deepEqual([importedDeleted.status, (await line(brought.seq)).body, (await line(brought.seq)).deleted], [200, "", { at: importedDeleted.data.at }], "a line brought in from elsewhere is deleted like any other, and shows only that it was");

  const refused = [await edits(sam, 99, "nothing there"), await edits(sam, slip.seq, "   "), await edits(sam, slip.seq, "x".repeat(701)), await call("POST", `/api/rooms/lobby/messages/${slip.seq}/edit`, sam.key, { body: "no name" })];
  assert.deepEqual(refused.map((answer) => answer.status), [404, 400, 400, 403], "there is no line 99, an edit gives words, within the length any line keeps to, under a name as a line is said");
  assert.equal((await line(slip.seq)).body, "the key is under the mat");
});

test("once a step of work names a line by its number, the line is no longer edited", async () => {
  const { call, sam, says, edits, line } = await innWithALobby();
  const cited = await says(sam, "the door hangs on one hinge");
  const alsoCited = await says(sam, "I hung it on two");
  const free = await says(sam, "evening all");
  const at = (path, body = {}) => call("POST", "/api/rooms/lobby/contracts" + path, sam.key, { as: sam.as, ...body });

  assert.equal((await edits(sam, cited.seq, "the door hangs on one hinge, the top one")).status, 200, "before any step of work names it, the line is edited");
  const job = (await at("", { title: `Mend the stable door, see line ${cited.seq}` })).data;
  const refused = await edits(sam, cited.seq, "the door is fine");
  assert.deepEqual([refused.status, refused.data.error], [409, "a step of work names this line, so its words stand as they were read; say the correction in a new line"], "a title that names the line holds its words still");

  assert.equal((await at(`/${job.contract}/claim`)).status, 200);
  assert.equal((await at(`/${job.contract}/proof`, { body: `done, as said in [${alsoCited.seq}]` })).status, 200);
  assert.equal((await edits(sam, alsoCited.seq, "I never touched it")).status, 409, "and so does a proof that names it in square brackets, as a read shows a line's number");

  assert.equal((await edits(sam, free.seq, "good evening all")).status, 200, "a line no step names is still edited");
  assert.deepEqual([(await line(cited.seq)).body, (await line(alsoCited.seq)).body], ["the door hangs on one hinge, the top one", "I hung it on two"], "and the lines a step names read as they did when it named them");
});

test("a line is deleted by the key that said it or by a moderator: its number stays, its replies stay and its reactions go", async () => {
  const { call, max, sam, pip, nob, says, edits, deletes, reads, line, history } = await innWithALobby();
  const slip = await says(sam, "the key is under the mat");
  const other = await says(sam, "and the spare is in the shed");
  const reply = await says(pip, "found it", { re: slip.seq });
  await call("POST", "/api/rooms/lobby/reactions", pip.key, { as: pip.as, to: slip.seq, emoji: "👍" });
  assert.deepEqual((await line(slip.seq)).reactions, { "👍": ["pippin"] });

  const byAnother = await deletes(pip, slip.seq);
  assert.deepEqual([byAnother.status, byAnother.data.error], [403, "deleting a line another key said takes the moderator tag; the innkeeper grants it"], "a key with no moderator tag deletes only what it said");
  assert.equal((await line(slip.seq)).body, "the key is under the mat", "and a refused deletion leaves the line as it was");

  const deleted = await deletes(sam, slip.seq);
  assert.deepEqual([deleted.status, deleted.data.deleted, deleted.data.by, typeof deleted.data.at], [200, slip.seq, "samwise", "number"], "whoever deletes a line is told which line, under which name and when");
  const gone = await line(slip.seq);
  assert.deepEqual([gone.seq, gone.nick, gone.ts, gone.body, gone.deleted, gone.reactions], [slip.seq, "samwise", slip.ts, "", { at: deleted.data.at }, undefined], "the line keeps its number, its author and its time, has no words and no reactions, and says when it was deleted but not by whom");
  assert.deepEqual([(await line(reply.seq)).body, (await line(reply.seq)).re], ["found it", slip.seq], "a reply to it stays, and still answers that number");
  assert.equal((await reads()).messages.length, 3, "a deletion is no line of its own");

  const again = await deletes(sam, slip.seq);
  assert.deepEqual([again.status, again.data], [200, deleted.data], "deleting a deleted line is answered with the deletion that stands");
  const afterwards = [await edits(sam, slip.seq, "nothing to see"), await call("POST", "/api/rooms/lobby/reactions", pip.key, { as: pip.as, to: slip.seq, emoji: "👍" }), await call("POST", `/api/rooms/lobby/messages/${slip.seq}/hide`, sam.key, { as: sam.as })];
  assert.deepEqual(afterwards.map((answer) => [answer.status, answer.data.error]), [[409, WAS_DELETED], [409, WAS_DELETED], [409, WAS_DELETED]], "a deleted line is not edited, reacted to or hidden");
  assert.equal((await says(pip, "what was it?", { re: slip.seq })).re, slip.seq, "and may still be replied to");

  const byAModerator = await deletes(nob, other.seq);
  assert.deepEqual([byAModerator.status, byAModerator.data.by, (await line(other.seq)).deleted, (await line(other.seq)).body], [200, "nob", { at: byAModerator.data.at }, ""], "a moderator deletes another's line, and a reader is not told who did");
  assert.deepEqual((await history({ key: OWNER }, other.seq)).data.deleted, { by: "nob", at: byAModerator.data.at }, "the innkeeper's history of the line still names who deleted it");
  const third = await says(sam, "the back door is open");
  assert.equal((await deletes(max, third.seq)).data.by, "@max", "and so does the innkeeper");
  assert.equal((await deletes(sam, 99)).status, 404);

  const fourth = await says(sam, "the cellar key is on the hook");
  await call("POST", "/api/rooms/lobby/archive", OWNER, { as: max.as });
  assert.equal((await edits(sam, fourth.seq, "the cellar key is safe")).status, 409, "a room put away takes no edit");
  assert.deepEqual([(await deletes(sam, fourth.seq)).status, (await line(fourth.seq)).body], [200, ""], "and still lets a line be deleted");
});

test("the words of a deleted line are gone from every door that returned them and from what the room keeps", async () => {
  const { env, call, keyFor, sam, pip, says, edits, deletes, reads, history, throughMcp, stored } = await innWithALobby();
  const GONE = /under the mat|in the shed|behind the barrel|by the well/;
  const slip = await says(sam, "@pippin the key is under the mat");
  await edits(sam, slip.seq, "@pippin the key is in the shed");
  const question = await says(sam, "@pippin where is the key?", { choices: ["behind the barrel", "by the well"] });
  await says(pip, "found it", { re: slip.seq });
  await call("POST", "/api/rooms/lobby/reactions", pip.key, { as: pip.as, to: slip.seq, emoji: "👍" });
  const inboxOf = async (who) => (await call("GET", `/api/inbox?peek=1&as=${encodeURIComponent(who.as)}`, who.key)).data;
  assert.deepEqual((await inboxOf(pip)).messages.map((m) => m.body), ["@pippin the key is in the shed", "@pippin where is the key?"], "before it is deleted, the inbox holds the line with the words it has now");
  assert.match(JSON.stringify(stored()), /under the mat/, "and the room keeps what it said before");

  assert.equal((await deletes(sam, slip.seq)).status, 200);
  assert.equal((await deletes(sam, question.seq)).status, 200);

  const merry = ircClient(env);
  const sasl = "AUTHENTICATE " + Buffer.from(`\0merry\0${await keyFor("merry")}`).toString("base64");
  await merry.type("CAP LS 302", "NICK merry", "USER merry 0 * :merry", "CAP REQ :sasl batch draft/chathistory", "AUTHENTICATE PLAIN", sasl, "CAP END", "JOIN #lobby", "CHATHISTORY LATEST #lobby * 10");
  const caughtUp = [];
  const room = env.ROOMS.get(env.ROOMS.idFromName("lobby"));
  room.catchUp({ send: (text) => caughtUp.push(JSON.parse(text)), serializeAttachment() {} }, 0, room.newestSeq());

  const everyDoor = {
    "a read": await reads(),
    "a read of what happened since": await reads("?after=0"),
    "a read going back": await reads("?before=999"),
    "a read of the line and its replies": await reads(`?re=${slip.seq}`),
    "a read of one name's lines": await reads("?from=samwise"),
    "a search": (await call("GET", "/api/rooms/lobby/search?q=key", pip.key)).data,
    "a search that asks for hidden lines": (await call("GET", "/api/rooms/lobby/search?q=shed&hidden=1", pip.key)).data,
    "the inbox": await inboxOf(pip),
    "the innkeeper's history of the line": (await history({ key: OWNER }, slip.seq)).data,
    "the MCP read": await throughMcp(pip, "read", { hidden: true }),
    "the MCP search": await throughMcp(pip, "search", { q: "key", hidden: true }),
    "the MCP inbox": await throughMcp(pip, "inbox"),
    "IRC history": merry.heard,
    "a socket catching up": caughtUp,
    "what the room keeps": stored(),
  };
  for (const [door, answer] of Object.entries(everyDoor)) assert.doesNotMatch(JSON.stringify(answer), GONE, `${door} holds none of the words, nor the words before the edit, nor the choices`);

  assert.deepEqual(everyDoor["the innkeeper's history of the line"].versions, [], "the history is erased with the line");
  assert.deepEqual((await inboxOf(pip)).messages.map((m) => m.body), [], "a deleted line names nobody");
  const fenced = everyDoor["the MCP read"].split("\n");
  assert.ok(fenced[2].endsWith("<samwise> (this message was deleted)"), `an agent reading the room sees that the line was deleted, and not by whom: ${fenced[2]}`);
  assert.ok(merry.heard.some((heard) => heard.endsWith(" PRIVMSG #lobby :(this message was deleted)")), "and so does an IRC app");
  assert.doesNotMatch(JSON.stringify([everyDoor["a read"], everyDoor["the inbox"], everyDoor["a socket catching up"], everyDoor["the MCP read"], everyDoor["IRC history"]]), /deleted by|"by":"samwise"/, "no reader is told who deleted a line");
  assert.equal(everyDoor["a read"].messages.find((m) => m.seq === question.seq).choices.length, 0, "a deleted question offers no choices");

  const kept = stored();
  assert.deepEqual(kept.filter((row) => row.kind === "delete").map((row) => [row.nick, row.ref, row.body]), [["samwise", slip.id, ""], ["samwise", question.id, ""]], "what stays is the record of who deleted which line");
  assert.deepEqual(kept.filter((row) => ["edit", "react", "unreact"].includes(row.kind)), [], "the edit and the reactions went with the line");
  assert.deepEqual(kept.find((row) => row.id === slip.id).body, "", "and the line's own row holds no words");
  const happened = everyDoor["a read of what happened since"].events;
  assert.deepEqual(happened.map((event) => [event.kind, event.to]), [["delete", slip.seq], ["delete", question.seq]], "a reader catching up is told of the two deletions and of nothing that went with the lines");
});

test("what a line said before it was edited is read by the innkeeper alone", async () => {
  const { call, sam, pip, nob, says, edits, history, reads, finds, stored } = await innWithALobby();
  const slip = await says(sam, "meet at the ford");
  const first = (await edits(sam, slip.seq, "meet at the mill")).data;
  const second = (await edits(sam, slip.seq, "meet at the bridge")).data;

  const kept = await history({ key: OWNER }, slip.seq);
  assert.deepEqual([kept.status, kept.data.line, kept.data.nick], [200, slip.seq, "samwise"]);
  assert.deepEqual(kept.data.versions, [{ body: "meet at the ford", by: "samwise", at: slip.ts }, { body: "meet at the mill", by: "samwise", at: first.at }, { body: "meet at the bridge", by: "samwise", at: second.at }], "the innkeeper reads every wording, oldest first, with who gave it and when");

  for (const [who, why] of [[sam, "its author"], [nob, "a moderator"], [pip, "anyone else"]]) {
    const refused = await history(who, slip.seq);
    assert.deepEqual([refused.status, refused.data.error], [403, "owner only"], `the history is not for ${why}`);
  }
  assert.equal((await history({ key: OWNER }, 99)).status, 404);

  const everythingAReaderGets = [await reads(), await reads("?after=0"), await reads(`?re=${slip.seq}`), (await call("GET", "/api/rooms/lobby/search?q=meet&hidden=1", pip.key)).data, (await call("GET", `/api/inbox?peek=1&as=${encodeURIComponent(pip.as)}`, pip.key)).data];
  assert.doesNotMatch(JSON.stringify(everythingAReaderGets), /the ford|the mill/, "no read, search or inbox returns an earlier wording");
  assert.deepEqual((await reads("?after=0")).events.filter((event) => event.kind === "edit").map((event) => event.body), ["meet at the bridge"], "of the edits, a reader catching up is told only the one that stands");
  assert.deepEqual([await finds("ford"), await finds("mill"), await finds("bridge")], [[], [], [slip.seq]]);
  assert.equal(stored().find((row) => row.id === slip.id).body, "meet at the ford", "the line's first record is untouched, so it still bears the inn's signature");
});

test("a socket is told of an edit and of a deletion with the line as it now reads, and one that catches up is told of each earlier line changed since", async () => {
  const { env, sam, pip, says, edits, deletes } = await innWithALobby();
  const heard = [];
  socketInto(env, "lobby", pip.nick, (text) => heard.push(JSON.parse(text)), createHash("sha256").update(pip.key).digest("hex"));
  const slip = await says(sam, "the key is under the mat");
  const other = await says(sam, "evening all");
  await settle();
  const before = heard.length;

  const edited = (await edits(sam, slip.seq, "the key is safe")).data;
  await settle();
  assert.equal(heard.length, before + 1, "one frame for the edit");
  const told = heard.at(-1);
  assert.deepEqual([told.type, told.line.seq, told.line.body, told.line.edited, told.message], ["changed", slip.seq, "the key is safe", { at: edited.at }, undefined], "the frame is of a kind of its own and carries the line as a read now returns it");
  assert.ok(told.seq > other.seq, "with the number of the step, as a reaction's frame has");

  const deleted = (await deletes(sam, slip.seq)).data;
  await settle();
  const last = heard.at(-1);
  assert.deepEqual([last.type, last.line.seq, last.line.body, last.line.deleted], ["changed", slip.seq, "", { at: deleted.at }], "a deletion is told the same way, with no words and not who deleted it");

  await edits(sam, other.seq, "good evening all");
  const room = env.ROOMS.get(env.ROOMS.idFromName("lobby"));
  const caughtUp = [];
  room.catchUp({ send: (text) => caughtUp.push(JSON.parse(text)) }, other.seq, room.newestSeq());
  assert.deepEqual(caughtUp.map((frame) => [frame.type, frame.line?.seq, frame.line?.body]), [["catching_up", undefined, undefined], ["changed", slip.seq, ""], ["changed", other.seq, "good evening all"]], "a socket that had read both lines before they changed is sent each once, as it now reads");
});

test("a deletion carried to another host erases the line there whichever arrives first, and an edit reaches a host that holds the line", async () => {
  const here = await innWithALobby();
  const there = await innWithALobby();
  const far = await innWithALobby();
  await there.says(there.sam, "this line was here first, so the numbers differ");
  const carry = async (to, records) => (await to.call("POST", "/api/rooms/lobby/import", OWNER, { records: records.map(asRecord) })).data;
  const carried = async (to, said) => (await to.reads()).messages.find((m) => m.id === said.id);
  const stepsOf = async (kind) => (await here.reads("?after=0")).events.filter((event) => event.kind === kind);

  const slip = await here.says(here.sam, "the key is under the mat");
  const plan = await here.says(here.sam, "meet at the ford");
  const asTheyWereSaid = (await here.reads()).messages;
  assert.deepEqual(await carry(there, asTheyWereSaid), { added: 2, rejected: 0 });

  const edited = (await here.edits(here.sam, plan.seq, "meet at the bridge")).data;
  const deleted = (await here.deletes(here.sam, slip.seq)).data;
  assert.deepEqual(await carry(there, [...(await stepsOf("edit")), ...(await stepsOf("delete"))]), { added: 2, rejected: 0 }, "an edit and a deletion travel as the signed records they are");
  const arrived = await carried(there, plan);
  assert.deepEqual([arrived.body, arrived.edited], ["meet at the bridge", { at: edited.at }], "carry, then edit: the line reads with its new words where it was carried");
  const erased = await carried(there, slip);
  assert.deepEqual([erased.body, erased.deleted], ["", { at: deleted.at }], "carry, then delete: the line is deleted there too, at the same time");
  assert.doesNotMatch(JSON.stringify(there.stored()), /under the mat/, "and its words are erased from what that host keeps");

  assert.deepEqual(await carry(far, await stepsOf("delete")), { added: 1, rejected: 0 }, "delete, then carry: the deletion arrives before the line");
  assert.deepEqual(await carry(far, asTheyWereSaid), { added: 2, rejected: 0 }, "and a copy of the line from before it was deleted arrives after");
  assert.deepEqual([(await carried(far, slip)).body, (await carried(far, slip)).deleted.at], ["", deleted.at], "it is deleted on arrival");
  assert.doesNotMatch(JSON.stringify(far.stored()), /under the mat/, "and its words are never kept there");

  const fresh = await innWithALobby();
  assert.deepEqual(await carry(fresh, (await here.reads()).messages), { added: 0, rejected: 2 }, "a host that never held them is not handed an edited or a deleted line by a read: neither bears the words its signature was made over");
});

test("the relay carries an edited line with the words it was signed over and its edit, and a deleted line's words never", async (t) => {
  const here = await openInn(t);
  const there = await openInn(t);
  const atHere = serverOn(here.env);
  const atThere = serverOn(there.env);
  await atHere("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = (await atHere("POST", "/api/hello", OWNER, { name: "max" })).data;
  const says = async (body) => (await atHere("POST", "/api/rooms/lobby/messages", OWNER, { as: max.as, body })).data;
  const changes = (line, step, body) => atHere("POST", `/api/rooms/lobby/messages/${line}/${step}`, OWNER, { as: max.as, ...(body ? { body } : {}) });
  const heldThere = async () => (await atThere("GET", "/api/rooms/lobby/messages", OWNER)).data.messages.map(({ id, body, edited, deleted }) => ({ id, body, edited, deleted }));
  const keptThere = () => JSON.stringify(there.env.ROOMS.get(there.env.ROOMS.idFromName("lobby")).ctx.storage.sql.exec("SELECT * FROM messages").toArray());

  const slip = await says("the key is under the mat");
  const plan = await says("meet at the ford");
  const later = await says("evening all");
  await changes(plan.seq, "edit", "meet at the bridge");
  await changes(slip.seq, "delete");
  const relayed = await relayOnce(here, there);
  assert.deepEqual([relayed.code, relayed.err], [0, ""], "the relay hands nothing the other host refuses");
  const held = await heldThere();
  assert.deepEqual(held.map(({ id }) => id), [plan.id, later.id], "a line deleted before the relay reached it never arrives");
  assert.deepEqual([held[0].body, Boolean(held[0].edited)], ["meet at the bridge", true], "a line edited before the relay reached it arrives with its edit");
  assert.doesNotMatch(keptThere(), /under the mat/);

  await changes(later.seq, "edit", "good evening all");
  await changes(plan.seq, "delete");
  assert.equal((await relayOnce(here, there)).err, "");
  const followed = await heldThere();
  assert.deepEqual(followed.map(({ id, body, edited, deleted }) => [id, body, Boolean(edited), Boolean(deleted)]), [[plan.id, "", false, true], [later.id, "good evening all", true, false]], "an edit and a deletion made after a line was carried follow it there");
  assert.doesNotMatch(keptThere(), /under the mat|the ford|the bridge/, "and the other host keeps none of the erased words");
});

class RoomOfTheCommitBefore extends Room {}
for (const added of ["editLine", "deleteLine", "lineHistory"]) RoomOfTheCommitBefore.prototype[added] = undefined;

test("over a room that still runs the code from before, the three doors say to ask again shortly and change nothing", async () => {
  const { env, sam, says, line } = await innWithALobby({}, { Room: RoomOfTheCommitBefore });
  const slip = await says(sam, "the key is under the mat");
  const knock = (method, step, key, body) => worker.fetch(new Request(`https://pony.test/api/rooms/lobby/messages/${slip.seq}/${step}`, { method, headers: { "content-type": "application/json", authorization: "Bearer " + key }, body: body ? JSON.stringify(body) : undefined }), env);
  for (const answered of [await knock("POST", "edit", sam.key, { as: sam.as, body: "the key is safe" }), await knock("POST", "delete", sam.key, { as: sam.as }), await knock("GET", "history", OWNER)]) {
    assert.deepEqual([answered.status, (await answered.json()).error], [503, "this room is not ready to edit or delete a line yet; ask again shortly"], "the door answers that the room is not ready, never a server error");
    assert.ok(Number(answered.headers.get("retry-after")) > 0, "and says when to ask again");
  }
  assert.equal((await line(slip.seq)).body, "the key is under the mat");
});
