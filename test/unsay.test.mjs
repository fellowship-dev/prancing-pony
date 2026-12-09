import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innWithALobby(extra) {
  const call = serverOn(makeEnv(extra));
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (key, name) => ({ key, ...(await call("POST", "/api/hello", key, { name })).data });
  const keyFor = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const max = await seat(OWNER, "max");
  const sam = await seat(await keyFor("sam"), "samwise");
  const pip = await seat(await keyFor("pip"), "pippin");
  const says = async (who, body, more = {}) => (await call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body, ...more })).data;
  const unsays = (who, line) => call("POST", `/api/rooms/lobby/messages/${line}/unsay`, who.key, { as: who.as });
  const reads = async (query = "") => (await call("GET", "/api/rooms/lobby/messages" + query, OWNER)).data.messages;
  return { call, seat, max, sam, pip, says, unsays, reads };
}

const asRecord = ({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref });

test("a line is taken back by the one who said it, and a read shows it without its words", async () => {
  const { sam, says, unsays, reads } = await innWithALobby();
  const slip = await says(sam, "the key is under the mat");
  await says(sam, "evening all");

  const taken = await unsays(sam, slip.seq);
  assert.deepEqual([taken.status, taken.data], [200, { unsaid: slip.seq, by: "samwise" }], "whoever takes a line back is told which line, and under which name");

  const [gone, kept, record] = await reads();
  assert.deepEqual([gone.seq, gone.nick, gone.body, gone.unsaid], [slip.seq, "samwise", "", true], "the line keeps its number and its speaker, so replies and reading positions still fit, and its words are not sent");
  assert.deepEqual([kept.body, kept.unsaid], ["evening all", undefined], "a line nobody took back is read as before");
  assert.deepEqual([record.kind, record.nick, record.ref, record.body], ["unsay", "samwise", slip.id, `🧹 takes back line ${slip.seq}`], "taking back is kept as a signed record that names the line by its id, and reads as an ordinary line so the room sees it happen");
  assert.doesNotMatch(JSON.stringify(await reads(`?re=${slip.seq}`)), /under the mat/, "a read of the line with its replies leaves the words out too");

  const again = await unsays(sam, slip.seq);
  assert.deepEqual([again.status, again.data, (await reads()).length], [200, taken.data, 3], "taking the same line back again is answered the same way and says nothing more");
});

test("only the key that said a line, or the innkeeper, takes it back", async () => {
  const { call, seat, max, sam, pip, says, unsays, reads } = await innWithALobby({ OPEN_DOOR: "true" });
  const first = await says(sam, "second breakfast at mine");
  const second = await says(sam, "bring the good pipe-weed");
  const third = await says(sam, "more tea?", { choices: ["yes", "no"] });

  const byAnother = await unsays(pip, first.seq);
  assert.deepEqual([byAnother.status, byAnother.data.error], [403, "a line is taken back by the key that said it, or by the innkeeper"], "another key cannot take back what it did not say");
  assert.equal((await reads())[0].body, "second breakfast at mine", "and a refused taking back leaves the words there");

  const gamgee = await seat(sam.key, "gamgee");
  assert.equal((await unsays(gamgee, first.seq)).status, 200, "the line belongs to the key, so any name of that key takes it back");
  assert.deepEqual((await unsays(max, second.seq)).data, { unsaid: second.seq, by: "@max" }, "the innkeeper takes back anyone's line");
  assert.equal((await unsays(sam, third.seq)).status, 200, "a question with choices is a line someone said");
  assert.deepEqual((await reads()).slice(0, 3).map((line) => [line.body, line.unsaid, line.choices]), [["", true, undefined], ["", true, undefined], ["", true, undefined]], "and it goes with its choices");

  const guest = (await call("POST", "/api/hello", null, {})).data;
  const guestLine = (await call("POST", "/api/rooms/lobby/messages", null, { as: guest.as, body: "hello from the road" })).data;
  const byGuest = await call("POST", `/api/rooms/lobby/messages/${guestLine.seq}/unsay`, null, { as: guest.as });
  assert.deepEqual([byGuest.status, byGuest.data.error], [403, "guests share one key and take no line back; ask the innkeeper for a key"], "guests share one key, so none of them can show a line is theirs");

  const lines = await reads();
  const takingBack = lines.find((line) => line.kind === "unsay");
  const refused = [await unsays(sam, 99), await unsays(sam, takingBack.seq), await call("POST", `/api/rooms/lobby/messages/${first.seq}/unsay`, sam.key, {})];
  assert.deepEqual(refused.map((answer) => answer.status), [404, 409, 403], "there is no line 99, a taking back is not itself taken back, and it is done under a name as a line is said");
  assert.equal((await reads()).length, lines.length, "a refused taking back keeps no record");
});

test("a line taken back is taken back wherever the room is carried", async () => {
  const here = await innWithALobby();
  const there = await innWithALobby();
  const slip = await here.says(here.sam, "the key is under the mat");
  const [said] = (await here.reads()).map(asRecord);
  await here.unsays(here.sam, slip.seq);
  const [blank, takingBack] = (await here.reads()).map(asRecord);
  await there.says(there.sam, "this line was here first, so the numbers differ");
  const carry = async (records) => (await there.call("POST", "/api/rooms/lobby/import", OWNER, { records })).data;

  assert.deepEqual(await carry([blank]), { added: 0, rejected: 1 }, "the inn signed the line with its words, so the line read after it was taken back is no record to carry: the words stay behind");
  assert.deepEqual(await carry([takingBack]), { added: 1, rejected: 0 }, "the taking back is a signed record and travels");
  assert.deepEqual(await carry([said]), { added: 1, rejected: 0 }, "a copy of the line made before it was taken back still carries");
  const carried = (await there.reads()).find((line) => line.id === slip.id);
  assert.notEqual(carried.seq, slip.seq, "the line has another number on the inn it was carried to");
  assert.deepEqual([carried.body, carried.unsaid], ["", true], "the record names the line by its id, so it is taken back there too, even where the taking back arrived first");
});

test("the MCP door shows a line that was taken back, without its words", async () => {
  const { call, sam, says, unsays } = await innWithALobby();
  const slip = await says(sam, "the key is under the mat");
  await unsays(sam, slip.seq);
  const block = (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room: "lobby" } } })).data.result.content[0].text.split("\n");
  assert.ok(block[2].startsWith(`[${slip.seq}] `) && block[2].endsWith("<samwise> (taken back)"), `an agent reading the room sees that the line was taken back, in words the inn wrote: ${block[2]}`);
  assert.doesNotMatch(block.join("\n"), /under the mat/, "and never the words");
});
