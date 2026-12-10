import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, ircClient, socketInto, settle } from "./inn.mjs";
import { sha256 } from "../src/chat.ts";

const tooLong = (most) => `keep a line within ${most} characters: say the point, and put the rest in a file and say where`;
const refusedAt = (most) => [400, tooLong(most)];
const words = (count) => "x".repeat(count);

async function innWithALobby(extra = {}) {
  const env = makeEnv(extra);
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const sam = await seat("sam", "samwise");
  const says = async (who, body, more = {}) => {
    const answer = await call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body, ...more });
    return [answer.status, answer.data?.error];
  };
  const tool = async (who, name, args = {}) => (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result;
  const records = async () => (await call("GET", "/api/rooms/lobby/messages?after=0&limit=200", OWNER)).data.messages;
  const lengthsSaidBy = async (nick) => (await records()).filter((line) => line.nick === nick).map((line) => line.body.length);
  const lineLength = async () => JSON.parse((await call("GET", "/api/info")).data.manifest).line_length;
  return { env, call, seat, max, sam, says, tool, records, lengthsSaidBy, lineLength };
}

test("the inn takes a line of 700 characters and refuses one of 701 when LINE_LENGTH is not set", async () => {
  const { sam, max, says, lengthsSaidBy } = await innWithALobby();
  assert.deepEqual(await says(sam, words(700)), [201, undefined], "700 characters are a line");
  assert.deepEqual(await says(sam, `  ${words(700)}\n`), [201, undefined], "the space around a line is not counted");
  assert.deepEqual(await says(sam, words(701)), refusedAt(700), "701 characters are sent back to their author with what to do");
  assert.deepEqual(await says(sam, words(701), { choices: ["ale", "tea"] }), refusedAt(700), "a question is a line and is held to the same length");
  assert.deepEqual(await says(sam, words(700), { choices: ["ale", "tea"] }), [201, undefined], "and may be as long as one");
  assert.deepEqual(await says(max, words(701)), refusedAt(700), "the innkeeper is held to it too: the rule is about what a room has to read");
  assert.deepEqual([await lengthsSaidBy(sam.nick), await lengthsSaidBy(max.nick)], [[700, 700, 700], []], "a refused line is not said");
});

test("the MCP door refuses a line of 701 characters with the same sentence", async () => {
  const { sam, tool, lengthsSaidBy } = await innWithALobby();
  assert.notEqual((await tool(sam, "say", { room: "lobby", as: sam.as, body: words(700) })).isError, true, "700 characters are said through the tool");
  const refused = await tool(sam, "say", { room: "lobby", as: sam.as, body: words(701) });
  assert.deepEqual([refused.isError, refused.content[0].text], [true, tooLong(700)]);
  assert.deepEqual(await lengthsSaidBy(sam.nick), [700]);
});

test("the IRC door refuses a line of 701 characters with the same sentence", async () => {
  const { env, call, lengthsSaidBy } = await innWithALobby();
  const pipKey = (await call("POST", "/api/keys", OWNER, { label: "pip" })).data.key;
  const pip = ircClient(env);
  await pip.type("CAP LS 302", "NICK pippin", "USER pippin 0 * :pippin", "CAP REQ :sasl", "AUTHENTICATE PLAIN", "AUTHENTICATE " + Buffer.from(`\0pip\0${pipKey}`).toString("base64"), "CAP END", "JOIN #lobby");
  await pip.type(`PRIVMSG #lobby :${words(700)}`);
  const mark = pip.heard.length;
  await pip.type(`PRIVMSG #lobby :${words(701)}`);
  assert.deepEqual(pip.heardSince(mark), [`:pony.test NOTICE pippin :${tooLong(700)}`]);
  assert.deepEqual(await lengthsSaidBy("pippin"), [700]);
});

test("the room socket refuses a line of 701 characters with the same sentence", async () => {
  const { env, sam, lengthsSaidBy } = await innWithALobby();
  const heard = [];
  socketInto(env, "lobby", sam.nick, (text) => heard.push(JSON.parse(text)), await sha256(sam.key));
  const room = env.ROOMS.get("lobby");
  const socket = room.ctx.sockets.at(-1);
  const types = async (body) => { await room.webSocketMessage(socket, JSON.stringify({ body })); await settle(); };
  await types(words(700));
  assert.deepEqual(heard.filter((frame) => frame.type === "error"), [], "700 characters are said over the socket");
  await types(words(701));
  assert.deepEqual(heard.filter((frame) => frame.type === "error"), [{ type: "error", error: tooLong(700) }]);
  assert.deepEqual(await lengthsSaidBy(sam.nick), [700]);
});

test("LINE_LENGTH sets the most characters a line may have, up to 4000", async () => {
  const short = await innWithALobby({ LINE_LENGTH: "280" });
  assert.deepEqual(await short.says(short.sam, words(280)), [201, undefined]);
  assert.deepEqual(await short.says(short.sam, words(281)), refusedAt(280), "the sentence names the figure this host set");
  assert.equal(await short.lineLength(), 280);

  const long = await innWithALobby({ LINE_LENGTH: "4000" });
  assert.deepEqual(await long.says(long.sam, words(4000)), [201, undefined]);
  assert.deepEqual(await long.says(long.sam, words(4001)), refusedAt(4000));

  const overTheMost = await innWithALobby({ LINE_LENGTH: "9000" });
  assert.equal(await overTheMost.lineLength(), 4000, "a number above 4000 counts as 4000");
  assert.deepEqual(await overTheMost.says(overTheMost.sam, words(4000)), [201, undefined]);
  assert.deepEqual(await overTheMost.says(overTheMost.sam, words(4001)), refusedAt(4000));

  for (const unreadable of ["", "many", "0", "-5", "12.5", "true"]) {
    const inn = await innWithALobby({ LINE_LENGTH: unreadable });
    assert.equal(await inn.lineLength(), 700, `LINE_LENGTH=${JSON.stringify(unreadable)} is not a whole number of 1 or more, so the inn keeps to 700`);
    assert.deepEqual(await inn.says(inn.sam, words(701)), refusedAt(700));
  }
});

test("the signed statement names the figure, so a client holds none of its own", async () => {
  assert.equal(await (await innWithALobby()).lineLength(), 700);
  assert.equal(await (await innWithALobby({ LINE_LENGTH: "1200" })).lineLength(), 1200);
});

test("a proof and a room note longer than a line are still taken", async () => {
  const { call, max, sam, records } = await innWithALobby();
  const step = async (who, path, body = {}) => (await call("POST", `/api/rooms/lobby/contracts${path}`, who.key, { as: who.as, ...body }));
  const { contract } = (await step(max, "", { title: "Mend the stable door" })).data;
  assert.equal((await step(sam, `/${contract}/claim`)).status, 200);
  assert.equal((await step(sam, `/${contract}/proof`, { body: words(1500) })).status, 200, "a proof says what was done and where to see it, and is not held to a line's length");
  assert.equal((await call("POST", "/api/rooms/lobby/note", OWNER, { as: max.as, body: words(900) })).status, 200, "a room's note has its own length");
  const kept = await records();
  assert.equal(kept.find((line) => line.kind === "proof").body.length > 1500, true);
  assert.equal(kept.find((line) => line.kind === "note").body.length > 900, true, "and what the inn itself writes in a room is not refused");
});

test("a line longer than this host allows, said on another host of the inn, is still carried in", async () => {
  const east = await innWithALobby({ LINE_LENGTH: "4000" });
  const merry = await east.seat("merry", "merry");
  assert.deepEqual(await east.says(merry, words(2000)), [201, undefined]);
  const carried = (await east.records()).map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));

  const west = await innWithALobby();
  assert.deepEqual(await west.says(west.sam, words(2000)), refusedAt(700), "this host would not take the line said here");
  assert.deepEqual((await west.call("POST", "/api/rooms/lobby/import", OWNER, { records: carried })).data, { added: 1, rejected: 0 }, "a record the inn already signed is not refused for its length");
  assert.deepEqual(await west.lengthsSaidBy("merry"), [2000]);
});

test("a direct message is a line and is held to the same length", async () => {
  const { call, seat, sam } = await innWithALobby();
  const pip = await seat("pip", "pippin");
  assert.equal((await call("POST", "/api/friends", sam.key, { as: sam.as, name: pip.nick })).status, 200);
  assert.equal((await call("POST", "/api/friends/answer", pip.key, { as: pip.as, name: sam.nick, accept: true })).status, 200);
  const { room } = (await call("POST", "/api/dm", sam.key, { as: sam.as, to: pip.nick })).data;
  const writes = async (body) => {
    const answer = await call("POST", `/api/rooms/${room}/messages`, sam.key, { as: sam.as, body });
    return [answer.status, answer.data?.error];
  };
  assert.deepEqual(await writes(words(700)), [201, undefined]);
  assert.deepEqual(await writes(words(701)), refusedAt(700));
  assert.deepEqual((await call("GET", `/api/rooms/${room}/messages`, pip.key)).data.messages.map((line) => line.body.length), [700], "the refused one is not kept");
});
