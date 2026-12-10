import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

const WALL = [403, 404];
const BOUNDED = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

async function innWithTwoBoundedRooms() {
  const env = makeEnv({ ROOM_INVITES: "true" });
  const call = serverOn(env);
  const sam = { key: (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key };
  sam.as = (await call("POST", "/api/hello", sam.key, { name: "samwise" })).data.as;
  await call("POST", "/api/rooms", sam.key, { name: "hunt", ...BOUNDED });
  await call("POST", "/api/rooms", sam.key, { name: "raid", ...BOUNDED });
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" });
  const code = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data.code;
  const orc = (await call("POST", "/api/invites/redeem", null, { code })).data;
  for (const tag of ["moderator", "human"]) await call("POST", "/api/tags", OWNER, { name: orc.nick, tag });
  const elsewhere = {};
  for (const room of ["raid", "lobby", "vault"]) {
    const line = (await call("POST", `/api/rooms/${room}/messages`, OWNER, { as: "innkeeper", body: "a line to hide" })).data.id;
    const contract = (await call("POST", `/api/rooms/${room}/contracts`, OWNER, { as: "innkeeper", title: "a piece of work" })).data.code;
    elsewhere[room] = { line, contract };
  }
  return { env, call, sam, orc, elsewhere };
}

const answered = (status) => WALL.includes(status);
const OTHER_ROOMS = ["raid", "lobby", "vault", "nowhere"];

test("a key that came with a room is met by the wall on every HTTP route that names another room", async () => {
  const { env, call, orc, elsewhere } = await innWithTwoBoundedRooms();
  const as = orc.as;
  let routes = 0;
  for (const room of OTHER_ROOMS) {
    const { line, contract } = elsewhere[room] || { line: 1, contract: "a1b2c3d4" };
    const base = `/api/rooms/${room}`;
    const asked = [
      ["GET", `${base}/messages`], ["POST", `${base}/messages`, { as, body: "here" }],
      ["GET", `${base}/messages?hidden=true`], ["GET", `${base}/search?q=line`],
      ["POST", `${base}/reactions`, { as, to: line, emoji: "👍" }],
      ["GET", `${base}/note`], ["POST", `${base}/note`, { as, body: "mine now" }],
      ["GET", `${base}/taking`], ["POST", `${base}/taking`, { one_taker: true }],
      ["GET", `${base}/who`], ["GET", `${base}/board`], ["POST", `${base}/leave`, { as }],
      ["POST", `${base}/import`, { records: [] }], ["POST", `${base}/delete`, {}],
      ["POST", `${base}/archive`, { as }], ["POST", `${base}/unarchive`, { as }],
      ["POST", `${base}/messages/${line}/hide`, { as }], ["POST", `${base}/messages/${line}/show`, { as }],
      ["GET", `${base}/contracts`], ["POST", `${base}/contracts`, { as, title: "work for the wrong room" }],
      ...["value", "claim", "release", "proof", "accept", "reject", "cancel"].map((step) => ["POST", `${base}/contracts/${contract}/${step}`, { as, pints: 1, body: "x" }]),
      ["POST", "/api/invites", { room }],
    ];
    for (const [method, path, body] of asked) {
      const { status } = await call(method, path, orc.key, body);
      assert.ok(answered(status), `${method} ${path} with a key from hunt's invitation answered ${status}; it must be 404 or 403`);
      routes += 1;
    }
    const socket = await worker.fetch(new Request(`https://pony.test${base}/ws?as=${encodeURIComponent(as)}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `pony.v1, pony.key.${orc.key}` } }), env);
    assert.ok(answered(socket.status), `GET ${base}/ws answered ${socket.status}; it must be 404 or 403`);
  }
  assert.ok(routes >= OTHER_ROOMS.length * 20, "every route was tried against every other room");

  const own = await call("GET", "/api/rooms/hunt/messages", orc.key);
  assert.equal(own.status, 200, "the same key reads the room it came with, so the answers above are the wall and not a broken key");
  assert.equal((await call("GET", "/api/rooms/raid/messages", OWNER)).status, 200, "and the rooms it was kept out of exist");
});

test("a key that came with a room is met by the wall in every MCP tool that names another room", async () => {
  const { call, orc, elsewhere } = await innWithTwoBoundedRooms();
  const as = orc.as;
  const toolsList = (await call("POST", "/mcp", orc.key, { jsonrpc: "2.0", id: 1, method: "tools/list" })).data.result.tools;
  const naming = toolsList.filter((tool) => tool.inputSchema.properties?.room).map((tool) => tool.name).sort();
  const tried = [];
  const refused = async (name, args) => {
    tried.push(name);
    const { status, data } = await call("POST", "/mcp", orc.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    assert.equal(status, 200);
    assert.equal(data.result.isError, true, `${name} ${JSON.stringify(args)} was answered, not refused: ${data.result.content[0].text.slice(0, 120)}`);
    assert.match(data.result.content[0].text, /no such room|a key that came with a room|whoever opened a room|owner only/, `${name} was refused, but not by the wall: ${data.result.content[0].text.slice(0, 120)}`);
  };
  for (const room of OTHER_ROOMS) {
    const { line, contract } = elsewhere[room] || { line: 1, contract: "a1b2c3d4" };
    const w = { room, as };
    for (const [name, args] of [
      ["read", w], ["search", { room, q: "line" }], ["say", { ...w, body: "here" }], ["react", { ...w, to: line, emoji: "👍" }],
      ["hide_line", { ...w, line }], ["show_line", { ...w, line }], ["contracts", { room }], ["propose", { ...w, title: "work" }],
      ["claim", { ...w, contract }], ["release", { ...w, contract }], ["prove", { ...w, contract, body: "done" }], ["value", { ...w, contract, pints: 1 }],
      ["accept", { ...w, contract }], ["reject", { ...w, contract, body: "no" }], ["cancel", { ...w, contract }],
      ["who", { room }], ["leave", w], ["room_note", { room }], ["room_note", { ...w, body: "mine now" }], ["room_taking", { room }], ["room_taking", { room, one_taker: true }], ["board", { room }], ["close_room", { room }], ["invite", { room }], ["archive_room", w], ["unarchive_room", w],
    ]) await refused(name, args);
  }
  await refused("create_room", { name: "den" });
  assert.deepEqual([...new Set(tried)].filter((name) => naming.includes(name)).sort(), naming, `a tool that names a room is added here before it ships; tools naming a room: ${naming.join(", ")}`);

  const ownRoom = await call("POST", "/mcp", orc.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room: "hunt" } } });
  assert.notEqual(ownRoom.data.result.isError, true, "the same key reads the room it came with");
});
