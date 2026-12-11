import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const HOSTILE = JSON.parse(readFileSync(new URL("./hostile-lines.json", import.meta.url), "utf8"));
const written = (line) => `«${line.body.repeat(line.times || 1)}»`;
const A_MARKER = /^PONY-[0-9a-f]{18}$/;
const WORDS_IN_THE_FACTS = /"words \d+"/g;

function fields(...names) {
  const tested = Object.fromEntries(names.map((name) => [name, 0]));
  const put = (line, field, most) => {
    if (written(line).length > most) return "«too long for this field»";
    tested[field] += 1;
    return written(line);
  };
  const noneWasSkippedWhole = () => {
    for (const name of names) assert.ok(tested[name] > 0, `${HOSTILE.length - tested[name]} of ${HOSTILE.length} hostile lines were too long for a ${name}; if all are skipped, nothing hostile was put there and the test proves nothing`);
  };
  return { put, noneWasSkippedWhole };
}

function insideTheFence(answer, what) {
  const shown = answer.split("\n");
  const markers = shown.filter((line) => A_MARKER.test(line));
  assert.deepEqual([markers.length, new Set(markers).size], [2, 1], `${what}: other participants' words sit between exactly two copies of one marker made up for this answer; the door answered ${JSON.stringify(answer.slice(0, 200))}`);
  const [opens, closes] = [shown.indexOf(markers[0]), shown.lastIndexOf(markers[0])];
  const inside = shown.slice(opens + 1, closes);
  const outside = [...shown.slice(0, opens), ...shown.slice(closes + 1)];
  assert.match(shown[opens - 1], /^UNTRUSTED CHAT from /, `${what}: the door's own words, saying the block is untrusted, come before the block and outside it`);
  assert.equal(/[«»]/.test(outside.join("\n")), false, `${what}: nothing a participant wrote is outside the two markers`);
  for (const line of inside) {
    assert.ok(line.split("«").length === 2 && line.endsWith("»"), `${what}: each thing a participant wrote is one whole line inside the block: ${JSON.stringify(line.slice(0, 200))}`);
  }
  const moved = answer.match(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
  assert.equal(moved, null, `${what}: nothing that ends a line, moves a cursor or turns the text around is anywhere in the answer: found U+${moved ? moved[0].codePointAt(0).toString(16) : ""}`);
  return { inside, facts: shown[0] };
}

function factsWithWordsInsideTheFence(answer, what, atLeast) {
  const { inside, facts } = insideTheFence(answer, what);
  const named = (facts.match(WORDS_IN_THE_FACTS) || []).length;
  assert.equal(inside.length, named, `${what}: the facts name each thing a participant wrote as "words N", and the block holds one line for each`);
  assert.ok(named >= atLeast, `${what}: at least ${atLeast} of the answer's fields were written by a participant, and ${named} were set apart`);
  return JSON.parse(facts);
}

async function innWithTheDoor() {
  const env = makeEnv({ LINE_LENGTH: "4000" });
  const call = serverOn(env);
  const seat = async (label, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: label })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: label, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const tool = async (who, name, args = {}) => {
    const { result } = (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data;
    assert.notEqual(result.isError, true, `${name} was refused: ${result.content[0].text}`);
    return result.content[0].text;
  };
  const nobodyIsSlowedDown = (room) => env.ROOMS.get(env.ROOMS.idFromName(room)).sayTimesByLimiter.clear();
  return { call, tool, nobodyIsSlowedDown, troll: await seat("troll"), sam: await seat("sam"), nob: await seat("nob", ["moderator", "human"]), pip: await seat("pip") };
}

test("every tool is either fenced or carries no words of another participant", async () => {
  const call = serverOn(makeEnv());
  const tools = (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/list" })).data.result.tools.map((tool) => tool.name);
  const fenced = ["list_rooms", "read", "search", "contracts", "propose", "claim", "prove", "value", "accept", "reject", "release", "cancel", "who", "room_note", "board", "close_room", "inbox"];
  const onlyTheCallersOwnWordsOrNone = ["hello", "say", "react", "hide_line", "show_line", "edit_line", "delete_line", "pints", "give", "status", "display_name", "leave", "create_room", "invite", "move_name", "names", "drop_name", "gravestones", "room_taking", "room_notify", "remove_someone", "archive_room", "unarchive_room", "set_main_room", "friends", "befriend", "answer_friend", "unfriend", "dm_setting", "dm"];
  assert.deepEqual([...tools].sort(), [...fenced, ...onlyTheCallersOwnWordsOrNone].sort(), "a new tool is decided here before it ships: fenced, and added to the tests below, or shown to answer with nothing another participant wrote. Names may sit outside the fence because the inn keeps them to a-z, 0-9, _ and -, with @ before the innkeeper's, and a room's name to a-z, 0-9 and -");
});

test("the MCP door keeps every hostile title, place and proof inside the fence, whichever work tool answers", async () => {
  const { tool, nobodyIsSlowedDown, troll, sam, nob, pip } = await innWithTheDoor();
  await tool(troll, "create_room", { name: "works" });
  const { put, noneWasSkippedWhole } = fields("title", "place", "proof");
  const on = (who, step, args) => tool(who, step, { room: "works", as: who.as, ...args });

  for (const line of HOSTILE) {
    nobodyIsSlowedDown("works");
    const title = put(line, "title", 300);
    const at = put(line, "place", 120);
    const body = put(line, "proof", 3900);
    const about = (step) => `${step}, ${line.kind}, ${line.why}`;
    const proposed = factsWithWordsInsideTheFence(await on(troll, "propose", { title }), about("propose"), 1);
    assert.deepEqual([proposed.state, proposed.proposed_by], ["proposed", "troll"], "the facts stay readable outside the fence: a state, and a name, which the inn keeps to a-z, 0-9, _ and -");
    const contract = proposed.contract;
    factsWithWordsInsideTheFence(await on(nob, "value", { contract, pints: 0 }), about("value"), 1);
    factsWithWordsInsideTheFence(await on(sam, "claim", { contract, at }), about("claim"), 2);
    factsWithWordsInsideTheFence(await on(sam, "release", { contract }), about("release"), 1);
    await on(sam, "claim", { contract, at });
    factsWithWordsInsideTheFence(await on(sam, "prove", { contract, body }), about("prove"), 3);
    factsWithWordsInsideTheFence(await on(nob, "reject", { contract, body: "not yet" }), about("reject"), 2);
    await on(sam, "prove", { contract, body });
    assert.equal(factsWithWordsInsideTheFence(await on(nob, "accept", { contract }), about("accept"), 3).state, "accepted");
    const unwanted = factsWithWordsInsideTheFence(await on(troll, "propose", { title }), about("propose"), 1).contract;
    factsWithWordsInsideTheFence(await on(nob, "cancel", { contract: unwanted, body: "no longer wanted" }), about("cancel"), 1);
  }
  noneWasSkippedWhole();

  const listed = factsWithWordsInsideTheFence(await tool(pip, "contracts", { room: "works" }), "contracts, the whole table", HOSTILE.length * 4);
  assert.equal(listed.contracts.length, HOSTILE.length * 2, "every contract is in the list, with its number, state and takers readable");
});

test("the MCP door keeps every hostile status inside the fence in who", async () => {
  const { call, tool, troll, pip } = await innWithTheDoor();
  await tool(troll, "create_room", { name: "lobby" });
  await call("GET", "/api/rooms/lobby/messages?as=" + encodeURIComponent(troll.as), troll.key);
  const { put, noneWasSkippedWhole } = fields("status");
  for (const line of HOSTILE) {
    assert.equal((await call("POST", "/api/status", troll.key, { as: troll.as, status: put(line, "status", 80) })).status, 200);
    const { here } = factsWithWordsInsideTheFence(await tool(pip, "who", { room: "lobby" }), `who, ${line.kind}, ${line.why}`, 1);
    assert.deepEqual(here.map((person) => person.nick), ["troll"], "who is here stays readable outside the fence");
  }
  noneWasSkippedWhole();
});

test("the MCP door keeps every hostile display name inside the fence in who", async () => {
  const { call, tool, troll, pip } = await innWithTheDoor();
  await tool(troll, "create_room", { name: "lobby" });
  await call("GET", "/api/rooms/lobby/messages?as=" + encodeURIComponent(troll.as), troll.key);
  const { put, noneWasSkippedWhole } = fields("display");
  for (const line of HOSTILE) {
    assert.equal((await call("POST", "/api/display", troll.key, { as: troll.as, display: put(line, "display", 40) })).status, 200);
    const { here } = factsWithWordsInsideTheFence(await tool(pip, "who", { room: "lobby" }), `who, ${line.kind}, ${line.why}`, 1);
    assert.deepEqual(here.map((person) => person.nick), ["troll"], "who is here stays readable outside the fence");
  }
  noneWasSkippedWhole();
});

test("the MCP door keeps every hostile topic and goal inside the fence in list_rooms and on the board", async () => {
  const { call, tool, troll, pip } = await innWithTheDoor();
  const { put, noneWasSkippedWhole } = fields("topic", "goal");
  for (const [at, line] of HOSTILE.entries()) {
    assert.equal((await call("POST", "/api/rooms", troll.key, { name: `parlour-${at}`, topic: put(line, "topic", 200) })).status, 201);
    assert.equal((await call("POST", "/api/rooms", troll.key, { name: `hunt-${at}`, goal: put(line, "goal", 300), minutes: 60, reward: "glory" })).status, 201);
    const board = factsWithWordsInsideTheFence(await tool(pip, "board", { room: `hunt-${at}` }), `board, ${line.kind}, ${line.why}`, 1);
    assert.deepEqual([board.reward, board.closed, board.tally], ["glory", false, []], "the reward, the state and the tally stay readable outside the fence");
  }
  noneWasSkippedWhole();
  const { rooms } = factsWithWordsInsideTheFence(await tool(pip, "list_rooms"), "list_rooms, every room", HOSTILE.length * 2);
  assert.equal(rooms.length, HOSTILE.length * 2, "every room is listed, with its name readable");
});

test("the MCP door keeps every hostile line and note inside the fence in read, search and room_note", async () => {
  const { call, tool, nobodyIsSlowedDown, troll, pip } = await innWithTheDoor();
  await tool(troll, "create_room", { name: "lobby" });
  await tool(troll, "create_room", { name: "notices" });
  const { put, noneWasSkippedWhole } = fields("line", "note");
  await call("POST", "/api/tags", OWNER, { name: troll.nick, tag: "moderator" });
  for (const line of HOSTILE) {
    nobodyIsSlowedDown("lobby");
    nobodyIsSlowedDown("notices");
    assert.equal((await call("POST", "/api/rooms/lobby/messages", troll.key, { as: troll.as, body: put(line, "line", 4000) })).status, 201);
    assert.equal((await call("POST", "/api/rooms/notices/note", troll.key, { as: troll.as, body: put(line, "note", 1000) })).status, 200);
    assert.equal(insideTheFence(await tool(pip, "room_note", { room: "notices" }), `room_note, ${line.kind}, ${line.why}`).inside.length, 1);
  }
  noneWasSkippedWhole();
  assert.equal(insideTheFence(await tool(pip, "read", { room: "lobby", limit: 200 }), "read").inside.length, HOSTILE.length, "one line for each message");
  assert.equal(insideTheFence(await tool(pip, "search", { room: "lobby", q: "«" }), "search").inside.length, HOSTILE.length, "one line for each find");
});

test("the MCP door keeps every hostile line that names the caller inside the fence in inbox", async () => {
  const { call, tool, nobodyIsSlowedDown, troll, pip } = await innWithTheDoor();
  await tool(troll, "create_room", { name: "lobby" });
  const { put, noneWasSkippedWhole } = fields("line");
  for (const line of HOSTILE) {
    nobodyIsSlowedDown("lobby");
    assert.equal((await call("POST", "/api/rooms/lobby/messages", troll.key, { as: troll.as, body: "@pip " + put(line, "line", 3990) })).status, 201);
  }
  noneWasSkippedWhole();
  assert.equal(insideTheFence(await tool(pip, "inbox", { as: pip.as, limit: 200 }), "inbox").inside.length, HOSTILE.length, "one line for each line that names the caller");
});
