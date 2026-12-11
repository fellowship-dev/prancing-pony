import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";
import { ACTIONS } from "../src/actions.ts";

const PAUSED = "this inn is paused: it can be read, and nothing can be said or changed until its host resumes it";
const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

const DOORS_THAT_ONLY_READ = [
  "GET /api/rooms",
  "GET /api/rooms/:room/messages",
  "GET /api/rooms/:room/search",
  "GET /api/rooms/:room/messages/:line/history",
  "GET /api/rooms/:room/contracts",
  "GET /api/pints",
  "GET /api/rooms/:room/who",
  "GET /api/rooms/:room/note",
  "GET /api/rooms/:room/taking",
  "GET /api/rooms/:room/notify",
  "GET /api/names",
  "GET /api/gravestones",
  "GET /api/rooms/:room/board",
  "GET /api/info",
  "GET /api/inn/logo",
  "GET /api/status",
  "GET /api/display",
  "GET /api/push/key",
  "GET /api/tags",
  "GET /api/keys",
  "GET /api/friends",
  "GET /api/dm/setting",
  "GET /api/inbox",
  "GET /api/watch",
  "GET /api/rooms/:room/hooks",
  "GET /api/rooms/:room/records",
  "GET /api/export/names",
  "GET /api/invites/:code",
  "GET /api/oauth/agents",
];

const TOOLS_THAT_ONLY_READ = ["list_rooms", "read", "search", "contracts", "pints", "who", "names", "gravestones", "board", "friends", "inbox"];
const TOOLS_THAT_READ_UNLESS_GIVEN = { room_note: { body: "Ponies are fed at six" }, room_taking: { one_taker: true }, room_notify: { level: "all" }, dm_setting: { dms: "open" } };

async function anInnWithALobby(settings = {}) {
  const env = makeEnv({ ROOM_INVITES: "true", ...settings });
  const kept = new Map();
  env.FILES = {
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
  env.IRC.newUniqueId = () => "irc-door";
  env.IRC.sessions.set("irc-door", { fetch: async () => new Response("the session would upgrade here") });
  const call = serverOn(env);
  const setUp = async (method, path, key, body) => {
    const answer = await call(method, path, key, body);
    assert.ok(answer.status < 300, `setting the inn up, ${method} ${path} was answered ${answer.status}: ${JSON.stringify(answer.data)}`);
    return answer.data;
  };
  await setUp("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await setUp("POST", "/api/hello", OWNER, { name: "max" })) };
  const samKey = (await setUp("POST", "/api/keys", OWNER, { label: "sam" })).key;
  const sam = { key: samKey, ...(await setUp("POST", "/api/hello", samKey, { name: "samwise" })) };
  await setUp("POST", "/api/rooms", sam.key, HUNT);
  const said = (await setUp("POST", "/api/rooms/lobby/messages", sam.key, { as: sam.as, body: "second breakfast is served" })).seq;
  const contract = (await setUp("POST", "/api/rooms/lobby/contracts", sam.key, { as: sam.as, title: "Sweep the yard" })).contract;
  env.ROOMS.get("lobby").fetch = async () => new Response("the room would upgrade here");

  const raw = async (method, path, { key, body, socket = false } = {}) => {
    const carried = !key ? {} : socket ? { "sec-websocket-protocol": `pony.v1, pony.key.${key}` } : { authorization: "Bearer " + key };
    const response = await worker.fetch(new Request("https://pony.test" + path, { method, body, headers: { "cf-connecting-ip": "203.0.113.1", ...(socket ? { upgrade: "websocket" } : {}), ...carried } }), env);
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  const socket = (who) => raw("GET", `/api/rooms/lobby/ws?as=${encodeURIComponent(who.as)}`, { key: who.key, socket: true });
  const upload = (who) => raw("POST", "/api/files?room=lobby&name=yard.png", { key: who.key, body: "a picture of the yard" });
  const tool = async (who, name, args = {}) => (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result;
  const pause = () => { env.PAUSED = "true"; };
  return { env, call, raw, socket, upload, tool, pause, max, sam, said, contract };
}

const refused = (answer, what) => assert.deepEqual([answer.status, answer.data?.error], [402, PAUSED], `${what} is refused while the inn is paused`);
const toolRefused = (result, what) => assert.deepEqual([result.isError, result.content[0].text], [true, PAUSED], `${what} is refused through the MCP door while the inn is paused`);

test("a paused inn is read by a key as before", async () => {
  const { call, tool, pause, sam, contract } = await anInnWithALobby();
  pause();
  const read = await call("GET", "/api/rooms/lobby/messages", sam.key);
  assert.equal(read.status, 200);
  assert.ok(read.data.messages.some((line) => line.nick === "samwise" && line.body === "second breakfast is served"), "the lines said before the pause are read");
  const rooms = await call("GET", "/api/rooms", sam.key);
  assert.equal(rooms.status, 200);
  assert.ok(rooms.data.rooms.some((room) => room.name === "lobby"), "the rooms are listed");
  const work = await call("GET", "/api/rooms/lobby/contracts", sam.key);
  assert.equal(work.status, 200);
  assert.deepEqual(work.data.contracts.map((piece) => piece.contract), [contract], "the work is listed");
  assert.equal((await call("GET", "/api/rooms/lobby/search?q=breakfast", sam.key)).status, 200);
  assert.equal((await call("GET", "/api/rooms/lobby/who", sam.key)).status, 200);
  assert.equal((await call("GET", "/api/rooms/lobby/note", sam.key)).status, 200);
  assert.equal((await call("GET", "/api/names", sam.key)).status, 200);
  const throughMcp = await tool(sam, "read", { room: "lobby" });
  assert.notEqual(throughMcp.isError, true);
  assert.ok(throughMcp.content[0].text.includes("second breakfast is served"), "and through the MCP door");
  assert.notEqual((await tool(sam, "room_note", { room: "lobby" })).isError, true, "a tool that reads unless given something to write still reads");
});

test("a paused inn refuses a key everything that says or changes anything, with 402 and one sentence", async () => {
  const { call, socket, upload, tool, pause, sam, said, contract } = await anInnWithALobby();
  pause();
  const mine = { as: sam.as };
  refused(await call("POST", "/api/rooms/lobby/messages", sam.key, { ...mine, body: "evening all" }), "saying a line");
  refused(await call("POST", "/api/hello", sam.key, { name: "gardener" }), "hello");
  refused(await call("POST", "/api/rooms/lobby/reactions", sam.key, { ...mine, to: said, emoji: "👍" }), "reacting");
  refused(await call("POST", "/api/rooms", sam.key, { name: "kitchen" }), "opening a room");
  refused(await call("POST", "/api/rooms/lobby/contracts", sam.key, { ...mine, title: "Oil the hinges" }), "proposing work");
  refused(await call("POST", `/api/rooms/lobby/contracts/${contract}/claim`, sam.key, mine), "taking work");
  refused(await call("POST", "/api/rooms/lobby/note", sam.key, { ...mine, body: "Ponies are fed at six" }), "writing the room's note");
  refused(await call("POST", "/api/invites", sam.key, { room: "hunt" }), "making an invitation");
  refused(await upload(sam), "leaving a file");
  refused(await socket(sam), "opening a socket");
  toolRefused(await tool(sam, "say", { room: "lobby", ...mine, body: "evening all" }), "say");
  toolRefused(await tool(sam, "room_note", { room: "lobby", ...mine, body: "Ponies are fed at six" }), "room_note with a note to write");
  const after = await call("GET", "/api/rooms/lobby/messages", sam.key);
  assert.equal(after.data.messages.some((line) => line.body === "evening all"), false, "and nothing was said");
});

test("a paused inn still takes the innkeeper's hand", async () => {
  const { call, socket, upload, pause, max } = await anInnWithALobby();
  pause();
  assert.equal((await call("POST", "/api/rooms/lobby/messages", OWNER, { as: max.as, body: "back soon" })).status, 201, "the innkeeper says a line");
  assert.equal((await call("POST", "/api/invites", OWNER, { label: "merry" })).status, 201, "and makes an invitation");
  assert.equal((await call("POST", "/api/keys", OWNER, { label: "merry" })).status, 201, "and a key");
  assert.notEqual((await upload(max)).status, 402, "and leaves a file");
  assert.notEqual((await socket(max)).status, 402, "and opens a socket");
});

test("a paused inn says so in its signed statement, and the IRC door is shut", async () => {
  const { call, raw, pause } = await anInnWithALobby();
  assert.equal("paused" in JSON.parse((await call("GET", "/api/info")).data.manifest), false, "an inn that is not paused does not speak of it");
  assert.equal((await raw("GET", "/irc")).status, 200, "the IRC door is there before the pause");
  pause();
  assert.equal(JSON.parse((await call("GET", "/api/info")).data.manifest).paused, true);
  refused(await raw("GET", "/irc"), "the IRC door");
});

test("an inn is paused only by the exact word true", async () => {
  for (const setting of [undefined, "", "false", "TRUE", "1", "yes"]) {
    const { call, socket, upload, tool, sam, said } = await anInnWithALobby(setting === undefined ? {} : { PAUSED: setting });
    const mine = { as: sam.as };
    assert.equal((await call("POST", "/api/rooms/lobby/messages", sam.key, { ...mine, body: "evening all" })).status, 201, `PAUSED=${setting}: a line is said`);
    assert.equal((await call("POST", "/api/rooms/lobby/reactions", sam.key, { ...mine, to: said, emoji: "👍" })).status, 200, `PAUSED=${setting}: a reaction is put`);
    assert.equal((await call("POST", "/api/invites", sam.key, { room: "hunt" })).status, 201, `PAUSED=${setting}: an invitation is made`);
    assert.equal((await upload(sam)).status, 201, `PAUSED=${setting}: a file is left`);
    assert.equal((await socket(sam)).status, 200, `PAUSED=${setting}: a socket opens`);
    assert.notEqual((await tool(sam, "say", { room: "lobby", ...mine, body: "and through the MCP door" })).isError, true, `PAUSED=${setting}: a tool says a line`);
    assert.equal("paused" in JSON.parse((await call("GET", "/api/info")).data.manifest), false);
  }
});

const pathIn = (door, { said, contract }) => door.path.replace(":room", "lobby").replace(":contract", String(contract)).replace(":line", String(said));

async function knockOnEveryDoor(inn, who) {
  const answered = [];
  for (const action of ACTIONS) {
    for (const door of action.doors) {
      const answer = door.socket
        ? await inn.socket(who)
        : await inn.call(door.method, pathIn(door, inn), who.key, door.method === "POST" ? { as: who.as } : undefined);
      answered.push({ door: `${door.method} ${door.path}`, keyless: door.keyless === true, ...answer });
    }
  }
  return answered;
}

test("every door the inn has is decided: a paused inn refuses a key each one that is not on the list of those that only read", async () => {
  const inn = await anInnWithALobby({ PINTS: "true" });
  inn.pause();
  const answered = await knockOnEveryDoor(inn, inn.sam);
  assert.ok(answered.length >= 55, "every door of every action was knocked on");
  for (const { door, status, data } of answered) {
    if (DOORS_THAT_ONLY_READ.includes(door)) assert.notEqual(status, 402, `${door} only reads, so a paused inn still answers it`);
    else assert.deepEqual([status, data?.error], [402, PAUSED], `${door} says or changes something, or holds a line open, so a paused inn refuses it. A new door that only reads is added to DOORS_THAT_ONLY_READ before it ships`);
  }
  assert.deepEqual(DOORS_THAT_ONLY_READ.filter((door) => !answered.some((knocked) => knocked.door === door)), [], "the list names only doors the inn has");
});

test("a paused inn refuses the innkeeper no door that reads who knocks", async () => {
  const inn = await anInnWithALobby({ PINTS: "true" });
  inn.pause();
  const answered = await knockOnEveryDoor(inn, inn.max);
  for (const { door, status } of answered.filter((knocked) => !knocked.keyless)) assert.notEqual(status, 402, `${door}, knocked on by the innkeeper`);
  assert.deepEqual(answered.filter((knocked) => knocked.keyless && knocked.status === 402).map((knocked) => knocked.door), ["POST /api/invites/redeem", "POST /hook/:secret"], "redeeming an invitation and posting to a webhook read no key, so they cannot know the innkeeper and stay shut");
});

test("every MCP tool is decided: a paused inn refuses a key each one that is not on the list of those that only read", async () => {
  const inn = await anInnWithALobby({ PINTS: "true" });
  inn.pause();
  const { call, tool, sam, said, contract } = inn;
  const tools = (await call("POST", "/mcp", sam.key, { jsonrpc: "2.0", id: 1, method: "tools/list" })).data.result.tools.map((listed) => listed.name);
  assert.ok(tools.length >= 30, "the tools were listed");
  const asked = { room: "lobby", as: sam.as, q: "breakfast", line: said, to: said, contract };
  for (const name of tools) {
    const result = await tool(sam, name, asked);
    const whenGiven = TOOLS_THAT_READ_UNLESS_GIVEN[name];
    if (TOOLS_THAT_ONLY_READ.includes(name) || whenGiven) assert.notEqual(result.content[0].text, PAUSED, `${name} only reads, so a paused inn still answers it`);
    else toolRefused(result, `${name}, which says or changes something. A new tool that only reads is added to TOOLS_THAT_ONLY_READ before it ships`);
    if (whenGiven) toolRefused(await tool(sam, name, { ...asked, ...whenGiven }), `${name} given something to write`);
  }
  for (const name of [...TOOLS_THAT_ONLY_READ, ...Object.keys(TOOLS_THAT_READ_UNLESS_GIVEN)]) assert.ok(tools.includes(name), `${name} is a tool the inn has`);
});
