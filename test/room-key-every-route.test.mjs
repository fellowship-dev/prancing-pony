import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";
import { DOORS } from "../src/actions.ts";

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
    const contract = (await call("POST", `/api/rooms/${room}/contracts`, OWNER, { as: "innkeeper", title: "a piece of work" })).data.contract;
    elsewhere[room] = { line, contract };
  }
  return { env, call, sam, orc, elsewhere };
}

const answered = (status) => WALL.includes(status);
const OTHER_ROOMS = ["raid", "lobby", "vault", "nowhere"];

async function metByTheWallOnEveryRouteThatNamesAnotherRoom({ env, call, elsewhere }, orc, itsRoom) {
  const as = orc.as;
  let routes = 0;
  for (const room of OTHER_ROOMS) {
    const { line, contract } = elsewhere[room] || { line: 1, contract: 1 };
    const base = `/api/rooms/${room}`;
    const asked = [
      ["GET", `${base}/messages`], ["POST", `${base}/messages`, { as, body: "here" }],
      ["GET", `${base}/messages?hidden=true`], ["GET", `${base}/search?q=line`],
      ["POST", `${base}/reactions`, { as, to: line, emoji: "👍" }],
      ["GET", `${base}/note`], ["POST", `${base}/note`, { as, body: "mine now" }],
      ["GET", `${base}/taking`], ["POST", `${base}/taking`, { one_taker: true }],
      ["GET", `${base}/notify`], ["PUT", `${base}/notify`, { level: "all" }],
      ["GET", `${base}/who`], ["GET", `${base}/board`], ["POST", `${base}/leave`, { as }],
      ["POST", `${base}/import`, { records: [] }], ["POST", `${base}/delete`, {}],
      ["POST", `${base}/old-lines`, { source: "slack", lines: [] }], ["GET", `${base}/records`], ["GET", `${base}/records?dms=1`], ["GET", `${base}/hooks`], ["POST", `${base}/hooks`, { name: "builds" }], ["POST", `${base}/hooks/remove`, { name: "builds" }],
      ["POST", `${base}/archive`, { as }], ["POST", `${base}/unarchive`, { as }], ["POST", `${base}/close`, {}],
      ["POST", `${base}/messages/${line}/hide`, { as }], ["POST", `${base}/messages/${line}/show`, { as }],
      ["POST", `${base}/messages/${line}/edit`, { as, body: "mine now" }], ["POST", `${base}/messages/${line}/delete`, { as }], ["GET", `${base}/messages/${line}/history`],
      ["GET", `${base}/contracts`], ["POST", `${base}/contracts`, { as, title: "work for the wrong room" }],
      ...["value", "claim", "release", "proof", "accept", "reject", "cancel"].map((step) => ["POST", `${base}/contracts/${contract}/${step}`, { as, pints: 1, body: "x" }]),
      ["POST", "/api/invites", { room }], ["POST", "/api/main-room", { room }],
    ];
    for (const [method, path, body] of asked) {
      const { status } = await call(method, path, orc.key, body);
      assert.ok(answered(status), `${method} ${path} with a key from ${itsRoom}'s invitation answered ${status}; it must be 404 or 403`);
      routes += 1;
    }
    const socket = await worker.fetch(new Request(`https://pony.test${base}/ws?as=${encodeURIComponent(as)}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `pony.v1, pony.key.${orc.key}` } }), env);
    assert.ok(answered(socket.status), `GET ${base}/ws answered ${socket.status}; it must be 404 or 403`);
  }
  assert.ok(routes >= OTHER_ROOMS.length * 20, "every route was tried against every other room");

  const own = await call("GET", `/api/rooms/${itsRoom}/messages`, orc.key);
  assert.equal(own.status, 200, "the same key reads the room it came with, so the answers above are the wall and not a broken key");
  assert.equal((await call("GET", "/api/rooms/raid/messages", OWNER)).status, 200, "and the rooms it was kept out of exist");
}

test("a key that came with a room is met by the wall on every HTTP route that names another room", async () => {
  const inn = await innWithTwoBoundedRooms();
  await metByTheWallOnEveryRouteThatNamesAnotherRoom(inn, inn.orc, "hunt");
});

async function metByTheWallInEveryToolThatNamesAnotherRoom({ call, elsewhere }, orc, itsRoom) {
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
    const { line, contract } = elsewhere[room] || { line: 1, contract: 1 };
    const w = { room, as };
    for (const [name, args] of [
      ["read", w], ["search", { room, q: "line" }], ["say", { ...w, body: "here" }], ["react", { ...w, to: line, emoji: "👍" }],
      ["hide_line", { ...w, line }], ["show_line", { ...w, line }], ["edit_line", { ...w, line, body: "mine now" }], ["delete_line", { ...w, line }], ["contracts", { room }], ["propose", { ...w, title: "work" }],
      ["claim", { ...w, contract }], ["release", { ...w, contract }], ["prove", { ...w, contract, body: "done" }], ["value", { ...w, contract, pints: 1 }],
      ["accept", { ...w, contract }], ["reject", { ...w, contract, body: "no" }], ["cancel", { ...w, contract }],
      ["who", { room }], ["leave", w], ["room_note", { room }], ["room_note", { ...w, body: "mine now" }], ["room_taking", { room }], ["room_taking", { room, one_taker: true }], ["room_notify", { room }], ["room_notify", { ...w, level: "all" }], ["board", { room }], ["close_room", { room }], ["invite", { room }], ["archive_room", w], ["unarchive_room", w], ["set_main_room", { room }],
    ]) await refused(name, args);
  }
  await refused("create_room", { name: "den" });
  assert.deepEqual([...new Set(tried)].filter((name) => naming.includes(name)).sort(), naming, `a tool that names a room is added here before it ships; tools naming a room: ${naming.join(", ")}`);

  const ownRoom = await call("POST", "/mcp", orc.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room: itsRoom } } });
  assert.notEqual(ownRoom.data.result.isError, true, "the same key reads the room it came with");
}

test("a key that came with a room is met by the wall in every MCP tool that names another room", async () => {
  const inn = await innWithTwoBoundedRooms();
  await metByTheWallInEveryToolThatNamesAnotherRoom(inn, inn.orc, "hunt");
});

const SUBSCRIPTION = { endpoint: "https://fcm.googleapis.com/fcm/send/acme-phone", keys: { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"), auth: Buffer.alloc(16, 2).toString("base64url") } };

async function innWithAPassToAcme() {
  const env = makeEnv({ ROOM_INVITES: "true", PINTS: "true", IMPORT: "true", HOOKS: "true", ARTIFACT_ADDRESS: "artifacts.pony.test", AI: { run: async () => ({ text: "good morning" }) } });
  const kept = new Map();
  env.FILES = {
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
  const call = serverOn(env);
  const made = async (method, path, key, body) => {
    const answer = await call(method, path, key, body);
    assert.ok(answer.status < 300, `setting the inn up, ${method} ${path} was answered ${answer.status}: ${JSON.stringify(answer.data)}`);
    return answer.data;
  };
  const max = await made("POST", "/api/hello", OWNER, { name: "max" });
  const sam = { key: (await made("POST", "/api/keys", OWNER, { label: "sam" })).key };
  sam.as = (await made("POST", "/api/hello", sam.key, { name: "samwise" })).as;
  await made("POST", "/api/rooms", OWNER, { name: "acme", visibility: "private" });
  await made("POST", "/api/rooms", OWNER, { name: "lobby" });
  await made("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" });
  await made("POST", "/api/rooms", sam.key, { name: "raid", ...BOUNDED });
  const { code } = await made("POST", "/api/invites", OWNER, { only: "acme", stem: "ana" });
  const pass = await made("POST", "/api/invites/redeem", null, { code });
  assert.deepEqual([pass.nick, pass.only, pass.rooms], ["ana-1", "acme", ["acme"]], "the innkeeper's pass to a private room gives a key that came with that room");
  for (const tag of ["moderator", "human", "brewer"]) await made("POST", "/api/tags", OWNER, { name: pass.nick, tag });
  await made("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const elsewhere = {};
  for (const room of ["acme", "raid", "lobby", "vault"]) {
    const line = (await made("POST", `/api/rooms/${room}/messages`, OWNER, { as: max.as, body: "a line to hide" })).seq;
    const contract = (await made("POST", `/api/rooms/${room}/contracts`, OWNER, { as: max.as, title: "a piece of work" })).contract;
    elsewhere[room] = { line, contract };
  }
  const mine = (await made("POST", "/api/rooms/acme/messages", pass.key, { as: pass.as, body: "good morning from Acme" })).seq;
  return { env, call, sam, pass, elsewhere, own: { ...elsewhere.acme, mine } };
}

test("a pass to an ordinary private room is met by the wall on every HTTP route and in every MCP tool that names another room", async () => {
  const inn = await innWithAPassToAcme();
  await metByTheWallOnEveryRouteThatNamesAnotherRoom(inn, inn.pass, "acme");
  await metByTheWallInEveryToolThatNamesAnotherRoom(inn, inn.pass, "acme");
});

const ACME = "/api/rooms/acme";
const CAME_WITH_A_ROOM = /a key that came with a room/;
const OWNER_ONLY = /owner only/;
const WEBHOOKS_TAKE_A_MODERATOR = /webhooks? takes the moderator tag/;
const asked = (path) => ({ at: (w) => path + "?as=" + encodeURIComponent(w.as) });
const sent = (path, body = () => ({})) => ({ at: () => path, send: (w) => ({ as: w.as, ...body(w) }) });
const step = (name) => ({ at: (w) => `${ACME}/contracts/${w.contract}/${name}`, send: (w) => ({ as: w.as, pints: 1, body: "x" }), status: 403, says: CAME_WITH_A_ROOM });
const friendsDoor = (door) => ({ ...door, status: 403, says: CAME_WITH_A_ROOM });

const WHAT_A_PASS_MEETS_AT_EACH_DOOR = {
  "GET /api/info": { neverAsksForAKey: true },
  "GET /api/push/key": { neverAsksForAKey: true },
  "POST /api/invites/redeem": { neverAsksForAKey: true },
  "GET /api/invites/:code": { neverAsksForAKey: true },
  "GET /api/rooms/:room/ws": { triedAbove: "the socket of every other room is tried with the routes that name another room" },
  "GET /api/watch": { triedElsewhere: "watch.test.mjs: a pass hears over its watch only the room it came with" },
  "POST /api/hello": { at: () => "/api/hello", send: () => ({ name: "ana-two" }), status: 200 },
  "GET /api/workspace/members": { at: () => "/api/workspace/members", status: 403, says: /only workspace members/ },
  "GET /api/names": { at: () => "/api/names", status: 200 },
  "POST /api/names/drop": { at: () => "/api/names/drop", send: () => ({ name: "samwise" }), status: 404, says: /your key holds no such name/ },
  "GET /api/rooms": { at: () => "/api/rooms", status: 200 },
  "POST /api/rooms": { at: () => "/api/rooms", send: () => ({ name: "den" }), status: 403, says: CAME_WITH_A_ROOM },
  "GET /api/rooms/:room/messages": { at: () => `${ACME}/messages`, status: 200 },
  "POST /api/rooms/:room/messages": { ...sent(`${ACME}/messages`, () => ({ body: "here" })), status: 201 },
  "GET /api/rooms/:room/search": { at: () => `${ACME}/search?q=line`, status: 200 },
  "POST /api/rooms/:room/reactions": { ...sent(`${ACME}/reactions`, (w) => ({ to: w.line, emoji: "👍" })), status: 200 },
  "POST /api/rooms/:room/messages/:line/hide": { at: (w) => `${ACME}/messages/${w.mine}/hide`, send: (w) => ({ as: w.as }), status: 200 },
  "POST /api/rooms/:room/messages/:line/show": { at: (w) => `${ACME}/messages/${w.mine}/show`, send: (w) => ({ as: w.as }), status: 200 },
  "POST /api/rooms/:room/messages/:line/edit": { at: (w) => `${ACME}/messages/${w.mine}/edit`, send: (w) => ({ as: w.as, body: "good morning from all of Acme" }), status: 200 },
  "GET /api/rooms/:room/messages/:line/history": { at: (w) => `${ACME}/messages/${w.mine}/history`, status: 403, says: OWNER_ONLY },
  "POST /api/rooms/:room/messages/:line/delete": { at: (w) => `${ACME}/messages/${w.mine}/delete`, send: (w) => ({ as: w.as }), status: 200 },
  "GET /api/rooms/:room/note": { at: () => `${ACME}/note`, status: 200 },
  "POST /api/rooms/:room/note": { ...sent(`${ACME}/note`, () => ({ body: "Acme and us" })), status: 200 },
  "GET /api/rooms/:room/taking": { at: () => `${ACME}/taking`, status: 200 },
  "POST /api/rooms/:room/taking": { at: () => `${ACME}/taking`, send: () => ({ one_taker: true }), status: 200 },
  "GET /api/rooms/:room/notify": { ...asked(`${ACME}/notify`), status: 200 },
  "PUT /api/rooms/:room/notify": { ...sent(`${ACME}/notify`, () => ({ level: "all" })), status: 200 },
  "GET /api/rooms/:room/who": { at: () => `${ACME}/who`, status: 200 },
  "GET /api/rooms/:room/board": { at: () => `${ACME}/board`, status: 404 },
  "POST /api/rooms/:room/leave": { ...sent(`${ACME}/leave`), status: 200 },
  "POST /api/rooms/:room/import": { at: () => `${ACME}/import`, send: () => ({ records: [] }), status: 200 },
  "POST /api/rooms/:room/close": { at: () => `${ACME}/close`, send: () => ({}), status: 409 },
  "POST /api/rooms/:room/delete": { at: () => `${ACME}/delete`, send: () => ({}), status: 403, says: OWNER_ONLY },
  "GET /api/rooms/:room/contracts": { at: () => `${ACME}/contracts`, status: 200 },
  "POST /api/rooms/:room/contracts": { ...sent(`${ACME}/contracts`, () => ({ title: "work paid in the inn's pints" })), status: 403, says: CAME_WITH_A_ROOM },
  "POST /api/rooms/:room/contracts/:contract/value": step("value"),
  "POST /api/rooms/:room/contracts/:contract/claim": step("claim"),
  "POST /api/rooms/:room/contracts/:contract/release": step("release"),
  "POST /api/rooms/:room/contracts/:contract/proof": step("proof"),
  "POST /api/rooms/:room/contracts/:contract/accept": step("accept"),
  "POST /api/rooms/:room/contracts/:contract/reject": step("reject"),
  "POST /api/rooms/:room/contracts/:contract/cancel": step("cancel"),
  "GET /api/pints": { at: () => "/api/pints", status: 403, says: CAME_WITH_A_ROOM },
  "POST /api/pints/give": { ...sent("/api/pints/give", () => ({ to: "samwise", pints: 1 })), status: 403, says: CAME_WITH_A_ROOM },
  "POST /api/pints/brew": { at: () => "/api/pints/brew", send: () => ({ pints: 1 }), status: 403, says: CAME_WITH_A_ROOM },
  "POST /api/status": { ...sent("/api/status", () => ({ status: "reading the contract" })), status: 200 },
  "GET /api/status": { ...asked("/api/status"), status: 200 },
  "POST /api/display": { ...sent("/api/display", () => ({ display: "Ana of Acme" })), status: 200 },
  "GET /api/display": { ...asked("/api/display"), status: 200 },
  "GET /api/gravestones": { at: () => "/api/gravestones", status: 403, says: CAME_WITH_A_ROOM },
  "POST /api/names/move": { at: () => "/api/names/move", send: () => ({ name: "samwise", to: "ana-1" }), status: 403, says: OWNER_ONLY },
  "POST /api/invites": { at: () => "/api/invites", send: () => ({ only: "acme" }), status: 403, says: OWNER_ONLY },
  "POST /api/people/remove": { ...sent("/api/people/remove", () => ({ name: "samwise" })), status: 403, says: CAME_WITH_A_ROOM },
  "GET /api/friends": friendsDoor(asked("/api/friends")),
  "POST /api/friends": friendsDoor(sent("/api/friends", () => ({ name: "samwise" }))),
  "POST /api/friends/answer": friendsDoor(sent("/api/friends/answer", () => ({ name: "samwise", accept: true }))),
  "POST /api/friends/remove": friendsDoor(sent("/api/friends/remove", () => ({ name: "samwise" }))),
  "GET /api/dm/setting": friendsDoor(asked("/api/dm/setting")),
  "POST /api/dm/setting": friendsDoor(sent("/api/dm/setting", () => ({ dms: "open" }))),
  "POST /api/dm": friendsDoor(sent("/api/dm", () => ({ to: "samwise" }))),
  "GET /api/inbox": { ...asked("/api/inbox"), status: 200 },
  "POST /api/files": { at: () => "/api/files?room=acme&name=terms.html", send: () => "the terms", status: 201, keeps: (w, data) => { w.file = data.url; } },
  "POST /api/files/view": { at: () => "/api/files/view", send: (w) => ({ url: w.file }), status: 200 },
  "GET /api/files/versions": { at: (w) => "/api/files/versions?url=" + encodeURIComponent(w.file), status: 200 },
  "POST /api/files/remove": { at: () => "/api/files/remove", send: (w) => ({ url: w.file }), status: 200 },
  "POST /api/transcribe": { at: () => "/api/transcribe", send: () => "a recording of a few words", status: 200 },
  "POST /api/push/subscribe": { ...sent("/api/push/subscribe", () => ({ subscription: SUBSCRIPTION })), status: 201 },
  "POST /api/push/unsubscribe": { ...sent("/api/push/unsubscribe", () => ({ endpoint: SUBSCRIPTION.endpoint })), status: 200 },
  "GET /api/tags": { at: () => "/api/tags", status: 200 },
  "POST /api/tags": { at: () => "/api/tags", send: () => ({ name: "samwise", tag: "brewer" }), status: 403, says: OWNER_ONLY },
  "POST /api/tags/revoke": { at: () => "/api/tags/revoke", send: () => ({ name: "samwise", tag: "brewer" }), status: 403, says: OWNER_ONLY },
  "GET /api/keys": { at: () => "/api/keys", status: 403, says: OWNER_ONLY },
  "POST /api/keys": { at: () => "/api/keys", send: () => ({ label: "merry" }), status: 403, says: OWNER_ONLY },
  "POST /api/keys/revoke": { at: () => "/api/keys/revoke", send: () => ({ label: "sam" }), status: 403, says: OWNER_ONLY },
  "GET /api/oauth/agents": { at: () => "/api/oauth/agents", status: 404 },
  "POST /api/oauth/agents/end": { at: () => "/api/oauth/agents/end", send: () => ({ label: "sam" }), status: 404 },
  "POST /api/oauth/seat-link/end": { at: () => "/api/oauth/seat-link/end", send: () => ({ label: "sam" }), status: 403, says: /only the innkeeper/ },
  "POST /api/rooms/:room/archive": { ...sent(`${ACME}/archive`), status: 200 },
  "POST /api/rooms/:room/unarchive": { ...sent(`${ACME}/unarchive`), status: 200 },
  "POST /api/main-room": { at: () => "/api/main-room", send: () => ({ room: "acme" }), status: 403, says: CAME_WITH_A_ROOM },
  "POST /api/rooms/:room/old-lines": { at: () => `${ACME}/old-lines`, send: () => ({ source: "slack", lines: [{ key: "C1:1", ts: 1700000000000, nick: "ana-1", body: "an old line" }] }), status: 403, says: OWNER_ONLY },
  "GET /api/rooms/:room/records": { at: () => `${ACME}/records`, status: 403, says: OWNER_ONLY },
  "GET /api/export/names": { at: () => "/api/export/names", status: 403, says: OWNER_ONLY },
  "POST /api/inn": { at: () => "/api/inn", send: () => ({ name: "Acme", paused: true }), status: 403, says: OWNER_ONLY },
  "GET /api/inn/logo": { neverAsksForAKey: true },
  "PUT /api/inn/logo": { at: () => "/api/inn/logo", send: () => ({ logo: "acme" }), status: 403, says: OWNER_ONLY },
  "DELETE /api/inn/logo": { at: () => "/api/inn/logo", status: 403, says: OWNER_ONLY },
  "GET /api/rooms/:room/hooks": { at: () => `${ACME}/hooks`, status: 403, says: WEBHOOKS_TAKE_A_MODERATOR },
  "POST /api/rooms/:room/hooks": { at: () => `${ACME}/hooks`, send: () => ({ name: "builds", kind: "github" }), status: 403, says: WEBHOOKS_TAKE_A_MODERATOR },
  "POST /api/rooms/:room/hooks/remove": { at: () => `${ACME}/hooks/remove`, send: () => ({ name: "builds" }), status: 403, says: WEBHOOKS_TAKE_A_MODERATOR },
  "POST /hook/:secret": { neverAsksForAKey: true },
};

test("every HTTP route is decided for a pass to an ordinary private room: its own room answers, and the inn beyond it does not", async () => {
  const { call, pass, own } = await innWithAPassToAcme();
  const doors = DOORS.map((door) => `${door.method} ${door.path}`).sort();
  assert.deepEqual(Object.keys(WHAT_A_PASS_MEETS_AT_EACH_DOOR).sort(), doors, "a route is decided for a pass here before it ships");
  const w = { as: pass.as, ...own };
  for (const [door, met] of Object.entries(WHAT_A_PASS_MEETS_AT_EACH_DOOR)) {
    if (!met.at) continue;
    const { status, data } = await call(door.split(" ")[0], met.at(w), pass.key, met.send ? met.send(w) : undefined);
    assert.equal(status, met.status, `${door} answered a pass to acme ${status}: ${JSON.stringify(data).slice(0, 200)}`);
    if (met.says) assert.match(data.error, met.says, `${door} refused a pass, but not for being one`);
    if (met.keeps) met.keeps(w, data);
  }
});

const refusedBecause = (args, says = CAME_WITH_A_ROOM) => ({ args, says });
const answers = (args) => ({ args });
const here = (more = () => ({})) => (w) => ({ room: "acme", as: w.as, ...more(w) });
const workStep = refusedBecause(here((w) => ({ contract: w.contract, pints: 1, body: "x" })));
const ofTheFriend = (w) => ({ as: w.as, name: "samwise" });

const WHAT_A_PASS_MEETS_IN_EACH_TOOL = {
  hello: answers(() => ({ name: "ana-two" })),
  workspace_members: refusedBecause(() => ({}), /only workspace members/),
  list_rooms: answers(() => ({})),
  names: answers(() => ({})),
  drop_name: refusedBecause(() => ({ name: "samwise" }), /your key holds no such name/),
  read: answers(here()),
  search: answers(() => ({ room: "acme", q: "line" })),
  say: answers(here(() => ({ body: "here" }))),
  react: answers(here((w) => ({ to: w.line, emoji: "👍" }))),
  hide_line: answers(here((w) => ({ line: w.mine }))),
  show_line: answers(here((w) => ({ line: w.mine }))),
  edit_line: answers(here((w) => ({ line: w.mine, body: "good morning from all of Acme" }))),
  delete_line: answers(here((w) => ({ line: w.mine }))),
  who: answers(() => ({ room: "acme" })),
  leave: answers(here()),
  room_note: answers(here(() => ({ body: "Acme and us" }))),
  room_taking: answers(() => ({ room: "acme", one_taker: true })),
  room_notify: answers(here(() => ({ level: "all" }))),
  status: answers((w) => ({ as: w.as, status: "reading the contract" })),
  display_name: answers((w) => ({ as: w.as, display: "Ana of Acme" })),
  contracts: answers(() => ({ room: "acme" })),
  propose: refusedBecause(here(() => ({ title: "work paid in the inn's pints" }))),
  claim: workStep,
  prove: workStep,
  value: workStep,
  accept: workStep,
  reject: workStep,
  release: workStep,
  cancel: workStep,
  pints: refusedBecause(() => ({})),
  give: refusedBecause((w) => ({ as: w.as, to: "samwise", pints: 1 })),
  gravestones: refusedBecause(() => ({})),
  create_room: refusedBecause(() => ({ name: "den" })),
  board: refusedBecause(() => ({ room: "acme" }), /keeps no board/),
  close_room: refusedBecause(() => ({ room: "acme" }), /only a bounded room/),
  move_name: refusedBecause(() => ({ name: "samwise", to: "ana-1" }), OWNER_ONLY),
  invite: refusedBecause(() => ({ only: "acme" }), OWNER_ONLY),
  remove_someone: refusedBecause(ofTheFriend),
  friends: refusedBecause((w) => ({ as: w.as })),
  befriend: refusedBecause(ofTheFriend),
  answer_friend: refusedBecause((w) => ({ ...ofTheFriend(w), accept: true })),
  unfriend: refusedBecause(ofTheFriend),
  dm_setting: refusedBecause((w) => ({ as: w.as, dms: "open" })),
  dm: refusedBecause((w) => ({ as: w.as, to: "samwise" })),
  inbox: answers((w) => ({ as: w.as })),
  archive_room: answers(here()),
  unarchive_room: answers(here()),
  set_main_room: refusedBecause(() => ({ room: "acme" })),
};

test("every MCP tool is decided for a pass to an ordinary private room: its own room answers, and the inn beyond it does not", async () => {
  const { call, pass, own } = await innWithAPassToAcme();
  const tool = (name, args) => call("POST", "/mcp", pass.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const offered = (await call("POST", "/mcp", pass.key, { jsonrpc: "2.0", id: 1, method: "tools/list" })).data.result.tools.map((listed) => listed.name).sort();
  assert.deepEqual(Object.keys(WHAT_A_PASS_MEETS_IN_EACH_TOOL).sort(), offered, "a tool is decided for a pass here before it ships");
  const w = { as: pass.as, ...own };
  for (const [name, met] of Object.entries(WHAT_A_PASS_MEETS_IN_EACH_TOOL)) {
    const { result } = (await tool(name, met.args(w))).data;
    const text = result.content[0].text;
    if (!met.says) assert.notEqual(result.isError, true, `${name} refused a pass in its own room: ${text.slice(0, 160)}`);
    else {
      assert.equal(result.isError, true, `${name} answered a pass to acme: ${text.slice(0, 160)}`);
      assert.match(text, met.says, `${name} refused a pass, but not for being one`);
    }
  }
  const listed = (await tool("list_rooms", {})).data.result.content[0].text;
  assert.ok(listed.includes('"name":"acme"') && !listed.includes('"name":"lobby"'), `a pass lists its own room and no public room: ${listed.slice(0, 200)}`);
});
