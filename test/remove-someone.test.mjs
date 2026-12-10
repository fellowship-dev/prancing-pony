import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, worker, makeEnv, serverOn, socketInto, ircClient, settle } from "./inn.mjs";
import { sha256 } from "../src/chat.ts";

const SAYS_WHO_REMOVED = (by, name) => `${by}: 🚪 removes ${name} from the inn`;
const NO_LONGER_OPENS = "your key no longer opens this door";

async function anInn(extra = {}) {
  const env = makeEnv(extra);
  const call = serverOn(env);
  for (const name of ["lobby", "yard", "attic"]) await call("POST", "/api/rooms", OWNER, { name });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, label, ...me };
  };
  const says = (who, room, body) => call("POST", `/api/rooms/${room}/messages`, who.key, { as: who.as, body });
  const reads = (who, room) => call("GET", `/api/rooms/${room}/messages?as=${encodeURIComponent(who.as)}`, who.key);
  const remove = async (who, name) => {
    const answered = await call("POST", "/api/people/remove", who.key, { as: who.as, name });
    await settle();
    return answered;
  };
  const records = async (room) => (await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages;
  const lines = async (room) => (await records(room)).map((line) => `${line.nick}: ${line.body}`);
  const here = async (room) => (await call("GET", `/api/rooms/${room}/who`, OWNER)).data.here.map((person) => person.nick);
  return {
    env, call, seat, says, reads, remove, records, lines, here, max,
    nob: await seat("nob", "nob", ["moderator"]), rosie: await seat("rosie", "rosie", ["moderator"]),
    sam: await seat("sam", "samwise"), pip: await seat("pip", "pippin"),
  };
}

test("a moderator removes someone by name: the key is refused at once on every HTTP route and at the MCP door, each room they were in is told who removed whom, and what they said stays", async () => {
  const { env, call, says, reads, remove, records, lines, here, nob, pip } = await anInn();
  await says(pip, "lobby", "elevenses at eleven");
  await reads(pip, "yard");
  await says(nob, "lobby", "mind the step");
  assert.equal((await call("GET", "/api/rooms", pip.key)).status, 200, "the key opens the door before it is removed");

  const removal = await remove(nob, "pippin");
  assert.deepEqual([removal.status, removal.data.removed, removal.data.by, typeof removal.data.at], [200, "pippin", "nob", "number"], JSON.stringify(removal.data));
  assert.deepEqual(Object.keys(removal.data).sort(), ["at", "by", "removed"], "the answer names who was removed, by whom and when, and nothing else");

  const knocks = [
    ["GET", "/api/rooms"], ["GET", "/api/names"], ["POST", "/api/hello", { name: "pippin" }], ["POST", "/api/hello", { name: "peregrin" }],
    ["GET", "/api/rooms/lobby/messages"], ["POST", "/api/rooms/lobby/messages", { as: pip.as, body: "still here" }],
    ["GET", "/api/rooms/lobby/who"], ["POST", "/api/rooms/lobby/contracts", { as: pip.as, title: "Let me back in" }],
    ["POST", "/api/files?name=door.png", "a picture of the door"], ["POST", "/api/push/subscribe", { as: pip.as, subscription: {} }],
    ["POST", "/api/status", { as: pip.as, status: "back soon" }],
    ["POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }],
    ["POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room: "lobby" } } }],
  ];
  for (const [method, path, body] of knocks) {
    assert.equal((await call(method, path, pip.key, body)).status, 401, `${method} ${path} with a removed key`);
  }
  const socket = await worker.fetch(new Request(`https://pony.test/api/rooms/lobby/ws?as=${encodeURIComponent(pip.as)}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `pony.v1, pony.key.${pip.key}` } }), env);
  assert.equal(socket.status, 401, "and it opens no new socket");

  assert.deepEqual(await lines("lobby"), ["pippin: elevenses at eleven", "nob: mind the step", SAYS_WHO_REMOVED("nob", "pippin")], "the room they spoke in is told, and their line is still there to read");
  assert.deepEqual(await lines("yard"), [SAYS_WHO_REMOVED("nob", "pippin")], "a room they only read is told too");
  assert.deepEqual(await lines("attic"), [], "a room they were never in is told nothing");
  const said = (await records("lobby")).at(-1);
  assert.deepEqual([said.kind, said.ref], ["remove", JSON.stringify({ names: ["pippin"] })], "the line is a signed record of its own kind that names who was removed");
  assert.deepEqual(await here("lobby"), ["nob"], "whoever was removed is no longer shown in the room");
  assert.deepEqual(await here("yard"), [], "and saying so in a room the moderator was not in does not put the moderator there");
});

test("who may remove whom: a key without the moderator tag and a guest are refused, nobody removes the innkeeper or themselves, a moderator removes a moderator, an unknown name is not found, and twice is once", async () => {
  const { call, reads, remove, lines, max, nob, rosie, sam, pip } = await anInn();
  for (const who of [pip, rosie]) await reads(who, "lobby");
  const refused = async (who, name, status, why) => {
    const answered = await remove(who, name);
    assert.deepEqual([answered.status, why.test(answered.data.error)], [status, true], `${who.nick} removing ${name}: ${answered.status} ${JSON.stringify(answered.data)}`);
  };
  await refused(sam, "pippin", 403, /removing someone from the inn takes the moderator tag/);
  await refused(nob, "@max", 403, /nobody removes the innkeeper/);
  await refused(nob, "max", 403, /nobody removes the innkeeper/);
  await refused(max, "@max", 403, /nobody removes the innkeeper/);
  await refused(nob, "nob", 403, /nobody removes themselves/);
  await refused(nob, "nobody-here", 404, /nobody holds that name/);
  await refused(nob, "", 404, /nobody holds that name/);
  assert.equal((await call("GET", "/api/rooms", pip.key)).status, 200, "every refusal left the key it named working");
  assert.deepEqual(await lines("lobby"), [], "and said nothing in any room");

  const ofAModerator = await remove(nob, "rosie");
  assert.deepEqual([ofAModerator.status, ofAModerator.data.by], [200, "nob"], "a moderator removes another moderator, as a moderator hides another's line");
  assert.equal((await call("GET", "/api/rooms", rosie.key)).status, 401);
  const byTheInnkeeper = await remove(max, "nob");
  assert.deepEqual([byTheInnkeeper.status, byTheInnkeeper.data.by], [200, "@max"], "the innkeeper removes a moderator");
  assert.equal((await call("GET", "/api/rooms", nob.key)).status, 401);

  const once = await remove(max, "pippin");
  const told = await lines("lobby");
  const twice = await remove(max, "Pippin");
  assert.deepEqual([twice.status, twice.data], [200, once.data], "removing someone already removed is answered with the removal that stands");
  assert.deepEqual(await lines("lobby"), told, "and the room is not told again");
  assert.deepEqual(told, [SAYS_WHO_REMOVED("nob", "rosie"), SAYS_WHO_REMOVED("@max", "pippin")]);
});

test("a guest removes nobody, and a guest's name is not removed: guests share one key", async () => {
  const { call, remove, nob } = await anInn({ OPEN_DOOR: "true" });
  const stray = { key: null, ...(await call("POST", "/api/hello", null, { name: "stray" })).data };
  const byAGuest = await remove(stray, "pippin");
  assert.deepEqual([byAGuest.status, /takes the moderator tag/.test(byAGuest.data.error)], [403, true], JSON.stringify(byAGuest.data));
  const ofAGuest = await remove(nob, "stray");
  assert.deepEqual([ofAGuest.status, /guests share one key/.test(ofAGuest.data.error)], [400, true], JSON.stringify(ofAGuest.data));
  assert.equal((await call("GET", "/api/rooms", null)).status, 200, "the open door stays open");
});

test("through the MCP door a moderator removes someone, and the answer holds two names and a time", async () => {
  const { call, remove, nob, rosie, sam, pip } = await anInn();
  const door = async (who, name) => {
    const { status, data } = await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "remove_someone", arguments: { as: who.as, name } } });
    assert.equal(status, 200);
    return data.result.isError ? { refused: data.result.content[0].text } : JSON.parse(data.result.content[0].text);
  };
  assert.match((await door(sam, "pippin")).refused, /removing someone from the inn takes the moderator tag/);
  assert.match((await door(nob, "@max")).refused, /nobody removes the innkeeper/);
  assert.match((await door(nob, "nobody-here")).refused, /nobody holds that name/);
  assert.equal((await call("POST", "/mcp", pip.key, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 200, "the key is at the door before it is removed");

  const removal = await door(nob, "pippin");
  assert.deepEqual([removal.removed, removal.by, typeof removal.at, Object.keys(removal).length], ["pippin", "nob", "number", 3], "names the inn keeps to a-z, 0-9, _ and -, and a time: nothing another participant wrote");
  assert.deepEqual(await door(rosie, "pippin"), removal, "a second removal is answered with the one that stands");
  assert.equal((await call("POST", "/mcp", pip.key, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401, "the removed key is turned away at the MCP door");
  assert.deepEqual((await remove(rosie, "pippin")).data, removal, "and the HTTP route answers as the tool did");
});

test("a socket the removed key holds open is closed as the room is told, hears nothing more and speaks no more; one in a room they were never seen in closes at its next frame", async () => {
  const { env, says, reads, remove, lines, max, nob, pip } = await anInn();
  await reads(pip, "lobby");
  const listen = async (room) => {
    const heard = [];
    const closed = [];
    socketInto(env, room, pip.nick, (text) => heard.push(JSON.parse(text).message.body), await sha256(pip.key));
    const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
    const socket = stub.ctx.sockets.at(-1);
    socket.close = (code, reason) => closed.push(reason);
    const types = async (body) => { await stub.webSocketMessage(socket, JSON.stringify({ body })); await settle(); };
    return { heard, closed, types };
  };
  const inTheLobby = await listen("lobby");
  const inTheAttic = await listen("attic");
  await says(max, "lobby", "supper at six");
  await settle();
  assert.deepEqual([inTheLobby.heard, inTheLobby.closed], [["supper at six"], []], "a key in good standing hears the room over its socket");

  await remove(nob, "pippin");
  assert.deepEqual(inTheLobby.closed, [NO_LONGER_OPENS], "the socket in a room they were in is closed by the removal itself");
  assert.deepEqual(inTheLobby.heard, ["supper at six"], "and is not sent the line that says so, nor any after it");
  assert.deepEqual(inTheAttic.closed, [], "a socket in a room they never read or spoke in is not closed until that room next speaks or the socket does");

  await inTheLobby.types("still here after it");
  await inTheAttic.types("and here");
  assert.deepEqual(await lines("lobby"), ["@max: supper at six", SAYS_WHO_REMOVED("nob", "pippin")], "a removed key says nothing through a socket it opened earlier");
  assert.deepEqual(await lines("attic"), [], "in any room");
  assert.deepEqual(inTheAttic.closed, [NO_LONGER_OPENS], "and the frame it sent closed the other socket");
});

test("at the IRC door a session of the removed key is sent away as the room is told, and cannot sign in again", async () => {
  const { env, remove, nob, pip } = await anInn();
  const sit = (client) => client.type("CAP LS 302", "NICK pippin", "USER pippin 0 * :pippin", "CAP REQ :sasl message-tags batch draft/chathistory", "AUTHENTICATE PLAIN", "AUTHENTICATE " + Buffer.from(`\0pippin\0${pip.key}`).toString("base64"), "CAP END");
  const joined = ircClient(env);
  await sit(joined);
  await joined.type("JOIN #lobby");
  assert.deepEqual(joined.conversation.state.rooms, ["lobby"], `the key signs in and joins before it is removed: ${JSON.stringify(joined.heard)}`);

  await remove(nob, "pippin");
  assert.ok(joined.heard.includes("ERROR :Your key no longer opens this door"), `the session is told its key no longer opens the door: ${JSON.stringify(joined.heard.slice(-3))}`);
  assert.ok(joined.closed, "and the connection is closed");
  assert.ok(!joined.heard.some((line) => line.includes("removes pippin")), "without being sent the line that says so");

  const again = ircClient(env);
  await sit(again);
  assert.ok(again.heard.some((line) => / 904 /.test(line)), `the key no longer signs in over SASL: ${JSON.stringify(again.heard)}`);
  assert.ok(!again.heard.some((line) => / 001 /.test(line) || / 903 /.test(line)), "and the session is never welcomed");
});

test("a removed key's devices are sent no more pushes", async () => {
  const { call, says, remove, nob, sam, pip } = await anInn();
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
  const subscription = { endpoint: "https://web.push.apple.com/pippins-phone", keys: { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } };
  assert.equal((await call("POST", "/api/push/subscribe", pip.key, { as: pip.as, subscription })).status, 201);

  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { sent.push(String(url)); return new Response(null, { status: 201 }); };
  try {
    assert.equal((await says(sam, "lobby", "@pippin supper is at six")).status, 201);
    await settle();
    assert.deepEqual(sent, [subscription.endpoint], "a mention reaches the device while the key stands");
    sent.length = 0;
    await remove(nob, "pippin");
    assert.equal((await says(sam, "lobby", "@pippin the cellar door code is 4412")).status, 201);
    await settle();
    assert.deepEqual(sent, [], "and no line is sent to it once the key is removed: a push carries the first 200 characters of the line");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a removed name stays held: no other key takes it, and the innkeeper frees it by revoking the key or moving the name", async () => {
  const { call, seat, remove, nob, pip } = await anInn();
  const merry = await seat("merry", "merry");
  await remove(nob, "pippin");

  const taken = await call("POST", "/api/hello", merry.key, { name: "pippin" });
  assert.equal(taken.status, 409, `another key asking for the removed name is refused: ${JSON.stringify(taken.data)}`);
  const keys = (await call("GET", "/api/keys", OWNER)).data.keys;
  assert.deepEqual(keys.filter((key) => key.removed).map((key) => key.label), ["pip"], "the innkeeper's list of keys marks the removed one, and only it");
  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "merry", to: "pip" })).status, 404, "a removed key is not one a name can be moved to");
  assert.equal((await call("GET", "/api/rooms", pip.key)).status, 401);

  assert.deepEqual((await call("POST", "/api/keys/revoke", OWNER, { label: "pip" })).data, { revoked: true }, "the innkeeper revokes the removed key as any other");
  const freed = await call("POST", "/api/hello", merry.key, { name: "pippin" });
  assert.deepEqual([freed.status, freed.data.nick], [200, "pippin"], "and revoking it frees the name");
  assert.deepEqual((await call("GET", "/api/keys", OWNER)).data.keys.filter((key) => key.removed), [], "with nothing left marked removed");
});

test("the pints a removed key holds stay where they are; work of theirs accepted afterwards pays nobody; revoking the key returns them to the cellar", async () => {
  const { call, remove, max, nob, pip } = await anInn({ PINTS: "true" });
  assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints: 5 })).status, 201);
  const work = async (title, pints) => {
    const { code: contract } = (await call("POST", "/api/rooms/lobby/contracts", OWNER, { as: max.as, title })).data;
    const step = async (who, name, body = {}) => {
      const answered = await call("POST", `/api/rooms/lobby/contracts/${contract}/${name}`, who.key, { as: who.as, ...body });
      assert.equal(answered.status, 200, `${name} of ${title}: ${JSON.stringify(answered.data)}`);
    };
    await step(max, "value", { pints });
    await step(pip, "claim");
    await step(pip, "proof", { body: "done, see the yard" });
    return () => step(max, "accept");
  };
  const tally = async () => {
    const { cellar, set_aside, balances } = (await call("GET", "/api/pints", OWNER)).data;
    return { cellar, set_aside, pippin: balances.pippin ?? null };
  };
  await (await work("Sweep the yard", 3))();
  const acceptTheSecond = await work("Mend the gate", 2);
  assert.deepEqual(await tally(), { cellar: 0, set_aside: 2, pippin: 3 });

  await remove(nob, "pippin");
  assert.deepEqual(await tally(), { cellar: 0, set_aside: 2, pippin: 3 }, "removal moves no pints: they stay on the removed key's account, under its name");
  await acceptTheSecond();
  assert.deepEqual(await tally(), { cellar: 2, set_aside: 0, pippin: 3 }, "work accepted after the removal pays the removed key nothing: its share returns to the cellar");
  await call("POST", "/api/keys/revoke", OWNER, { label: "pip" });
  assert.deepEqual(await tally(), { cellar: 5, set_aside: 0, pippin: null }, "revoking the key returns what it held to the cellar, as it does for any key");
});

test("a key that came with a bounded room removes nobody and is removed like any other, and its numbered name is not given out again", async () => {
  const { call, says, remove, lines, nob, sam } = await anInn({ ROOM_INVITES: "true" });
  assert.equal((await call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" })).status, 201);
  const { code } = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc", uses: 2 })).data;
  const redeem = async () => (await call("POST", "/api/invites/redeem", null, { code })).data;
  const orc = await redeem();
  assert.deepEqual([orc.nick, orc.only], ["orc-1", "hunt"]);
  assert.equal((await says(orc, "hunt", "the boar went north")).status, 201);

  for (const who of [orc, sam]) {
    const answered = await remove(who, who === orc ? "samwise" : "orc-1");
    assert.deepEqual([answered.status, /takes the moderator tag/.test(answered.data.error)], [403, true], "neither a room key nor whoever opened the room removes anyone from the inn without the moderator tag");
  }
  assert.equal((await remove(nob, "orc-1")).status, 200);
  assert.equal((await call("GET", "/api/rooms/hunt/messages", orc.key)).status, 401, "the room key is refused in its own room");
  assert.deepEqual(await lines("hunt"), ["orc-1: the boar went north", SAYS_WHO_REMOVED("nob", "orc-1")], "the room is told, and what the orc said stays");
  assert.equal((await redeem()).nick, "orc-2", "the next key from the same invitation gets the next number, not the removed name");
});
