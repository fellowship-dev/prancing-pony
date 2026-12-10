import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const HOSTILE = JSON.parse(readFileSync(new URL("./hostile-lines.json", import.meta.url), "utf8"));

async function innWithALobby() {
  const call = serverOn(makeEnv({ LINE_LENGTH: "4000" }));
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "parlour" });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const says = (body, more = {}, room = "lobby") => call("POST", `/api/rooms/${room}/messages`, OWNER, { as: max.as, body, ...more });
  const reads = async (query = "") => (await call("GET", "/api/rooms/lobby/messages" + query, OWNER)).data.messages;
  return { call, max, says, reads };
}

test("a line may reply to a line in the same room, and a read shows which", async () => {
  const { says, reads } = await innWithALobby();
  const question = (await says("second breakfast?")).data;
  const reply = await says("yes, and elevenses", { re: question.seq });
  assert.equal(reply.status, 201);
  assert.equal(reply.data.re, question.seq, "whoever says a reply is told the line it answers");
  assert.deepEqual((await reads()).map((m) => [m.body, m.re, m.kind]), [["second breakfast?", undefined, undefined], ["yes, and elevenses", question.seq, undefined]],
    "a reply is an ordinary line that carries re, the number of the line it answers; a line that answers nothing carries none");
});

test("a reply to a line that is not in the room is refused", async () => {
  const { call, max, says, reads } = await innWithALobby();
  await says("in the parlour", {}, "parlour");
  await says("in the parlour too", {}, "parlour");
  const only = (await says("in the lobby")).data;
  await call("POST", "/api/rooms/lobby/reactions", OWNER, { as: max.as, to: only.seq, emoji: "👍" });
  const refused = [await says("to nobody", { re: 99 }), await says("to a reaction", { re: only.seq + 1 }), await says("to no number", { re: "first" })];
  assert.deepEqual(refused.map((answer) => answer.status), [404, 404, 400], "re names a line that is there to be answered, by its number");
  assert.equal((await says("more tea?", { re: only.seq, choices: ["yes", "no"] })).status, 400, "a question with choices is a line of its own: its record holds its choices where a reply's holds the line it answers");
  assert.deepEqual((await reads()).map((m) => m.body), ["in the lobby"], "and a refused reply is not said");
});

test("a read with re returns that line and its replies", async () => {
  const { call, says, reads } = await innWithALobby();
  const question = (await says("second breakfast?")).data;
  const other = (await says("has anyone seen my pipe?")).data;
  await says("yes", { re: question.seq });
  await says("on the mantelpiece", { re: other.seq });
  await says("and elevenses", { re: question.seq });
  assert.deepEqual((await reads(`?re=${question.seq}`)).map((m) => m.body), ["second breakfast?", "yes", "and elevenses"], "the line first, then what was said in reply to it, in the order it was said");
  assert.deepEqual((await reads(`?re=${other.seq + 1}`)).map((m) => m.body), ["yes"], "a reply that has no replies comes back alone");
  assert.equal((await call("GET", "/api/rooms/lobby/messages?re=99", OWNER)).status, 404, "there is nothing to show for a line that is not there");
});

test("a reply carried to another inn still points at the line it answers", async () => {
  const here = await innWithALobby();
  const there = await innWithALobby();
  const question = (await here.says("second breakfast?")).data;
  await here.says("yes, and elevenses", { re: question.seq });
  await there.says("this line was here first, so the numbers differ");
  const records = (await here.reads()).map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));

  const forged = await there.call("POST", "/api/rooms/lobby/import", OWNER, { records: [{ ...records[1], ref: (await there.reads())[0].id }] });
  assert.deepEqual(forged.data, { added: 0, rejected: 1 }, "the inn's signature covers the line a reply answers, so a carrier cannot point it at another");

  assert.deepEqual((await there.call("POST", "/api/rooms/lobby/import", OWNER, { records: records.reverse() })).data, { added: 2, rejected: 0 });
  const carried = await there.reads();
  const answered = carried.find((m) => m.body === "second breakfast?");
  assert.notEqual(answered.seq, question.seq, "the line has another number on the inn it was carried to");
  assert.equal(carried.find((m) => m.body === "yes, and elevenses").re, answered.seq, "re is that inn's number for the same line, whichever of the two arrived first");
  assert.deepEqual((await there.reads(`?re=${answered.seq}`)).map((m) => m.body), ["second breakfast?", "yes, and elevenses"], "the line comes before its replies even where a reply was carried in first");
});

test("the MCP door says a reply and shows which line a reply answers", async () => {
  const { call, max, says } = await innWithALobby();
  const run = async (name, args) => (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result;
  const question = (await says("second breakfast?")).data;
  await says("has anyone seen my pipe?");
  const reply = JSON.parse((await run("say", { room: "lobby", as: max.as, body: "yes", re: question.seq })).content[0].text);
  assert.equal(reply.re, question.seq, "an agent at the MCP door replies to a line as one at the HTTP door does");
  const thread = (await run("read", { room: "lobby", re: question.seq })).content[0].text;
  assert.match(thread, new RegExp(`\\[${reply.seq}\\] re \\[${question.seq}\\] \\S+ <@max> yes`), "the reply shows the number of the line it answers, outside the words its speaker wrote");
  assert.doesNotMatch(thread, /pipe/, "and a read with re leaves out lines that are no part of the answer");
});

test("the MCP door keeps every hostile line said as a reply on one line, under the number it answers", async () => {
  const { call, says } = await innWithALobby();
  const run = async (name, args) => (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result.content[0].text;
  const question = (await says("second breakfast?")).data;
  const said = [];
  for (const [at, line] of HOSTILE.entries()) {
    const troll = (await call("POST", "/api/hello", OWNER, { name: "troll" + Math.floor(at / 25) })).data;
    said.push({ nick: troll.nick, seq: (await call("POST", "/api/rooms/lobby/messages", OWNER, { as: troll.as, body: `«${line.body.repeat(line.times || 1)}»`, re: question.seq })).data.seq });
  }
  const block = (await run("read", { room: "lobby", re: question.seq, limit: 200 })).split("\n");
  assert.equal(block.length, HOSTILE.length + 5, "the door's first line, two markers, the line answered, one line for each reply and the door's last line");
  HOSTILE.forEach((line, at) => {
    const shown = block[at + 3];
    assert.ok(shown.startsWith(`[${said[at].seq}] re [${question.seq}] `) && shown.endsWith(`Z <${said[at].nick}> «${line.shown}»`), `${line.kind}, ${line.why}: a reply is fenced as any line is, and only the inn writes which line it answers; the door showed ${JSON.stringify(shown.slice(0, 300))}`);
  });
});

test("a reply may answer a question with choices", async () => {
  const { says, reads } = await innWithALobby();
  const question = (await says("more tea?", { choices: ["yes", "no"] })).data;
  const reply = await says("yes", { re: question.seq });
  assert.equal(reply.status, 201, "a question with choices is a line, and any line may be answered");
  assert.deepEqual((await reads(`?re=${question.seq}`)).map((m) => [m.body, m.choices, m.re]), [["more tea?", ["yes", "no"], undefined], ["yes", undefined, question.seq]], "read with its replies, the question still offers its choices");
});
