import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { OWNER, makeEnv, serverOn, socketInto, ircClient, settle, worker } from "./inn.mjs";
import { openInn } from "./client-helpers.mjs";
import { sha256 } from "../src/chat.ts";

const RELAY = fileURLToPath(new URL("../bin/relay.mjs", import.meta.url));
const A_DM_ROOM = /^dm-[0-9a-f]{24}$/;
const WALL = [403, 404];
const SECRET = "SECRET-BETWEEN-TWO the cellar key is under the third barrel";

function seatsOn(env) {
  const call = serverOn(env);
  const keyOf = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const seatOn = async (key, name) => ({ key, ...(await call("POST", "/api/hello", key, { name })).data });
  const seat = async (label, name) => seatOn(await keyOf(label), name);
  const befriend = async (one, other) => {
    assert.equal((await call("POST", "/api/friends", one.key, { as: one.as, name: other.nick })).status, 200);
    assert.equal((await call("POST", "/api/friends/answer", other.key, { as: other.as, name: one.nick, accept: true })).status, 200);
  };
  const open = (who, to) => call("POST", "/api/dm", who.key, { as: who.as, to });
  const says = (who, room, body) => call("POST", `/api/rooms/${room}/messages`, who.key, { as: who.as, body });
  const reads = (who, room) => call("GET", `/api/rooms/${room}/messages`, who.key);
  const saidIn = async (room) => (await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages.map((line) => `${line.nick}: ${line.body}`);
  const setDms = (who, dms) => call("POST", "/api/dm/setting", who.key, { as: who.as, dms });
  const listed = async (key, query = "") => (await call("GET", "/api/rooms" + query, key)).data.rooms.map((room) => room.name);
  return { call, keyOf, seatOn, seat, befriend, open, says, reads, saidIn, setDms, listed };
}

async function innWithThree(extra = {}) {
  const env = makeEnv(extra);
  const kept = new Map();
  env.FILES = {
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
  const doors = seatsOn(env);
  const sam = await doors.seat("sam", "samwise");
  const pip = await doors.seat("pip", "pippin");
  const merry = await doors.seat("merry", "merry");
  return { env, ...doors, sam, pip, merry };
}

async function innWhereSamAndPipWrite(extra) {
  const inn = await innWithThree(extra);
  await inn.befriend(inn.sam, inn.pip);
  const room = (await inn.open(inn.sam, "pippin")).data.room;
  assert.equal((await inn.says(inn.sam, room, SECRET)).status, 201);
  return { ...inn, room };
}

const socketDoor = (env, room, who) => worker.fetch(new Request(`https://pony.test/api/rooms/${room}/ws?as=${encodeURIComponent(who.as)}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": who.key ? `pony.v1, pony.key.${who.key}` : "pony.v1" } }), env);

test("two friends open their direct messages: one private room of the two, found again by either", async () => {
  const { call, sam, pip, befriend, open, says, reads } = await innWithThree();
  const refused = await open(sam, "pippin");
  assert.deepEqual([refused.status, refused.data.error], [403, "pippin takes direct messages from friends only; ask to be friends first"], "a name that never chose takes direct messages from friends only");
  await befriend(sam, pip);
  const opened = await open(sam, "pippin");
  assert.equal(opened.status, 200);
  assert.match(opened.data.room, A_DM_ROOM);
  assert.deepEqual(opened.data, { room: opened.data.room, with: "pippin", may_say: true });
  assert.deepEqual((await open(pip, "SAMWISE")).data, { room: opened.data.room, with: "samwise", may_say: true }, "the other finds the same room");
  assert.equal((await says(sam, opened.data.room, "second breakfast?")).status, 201);
  assert.equal((await says(pip, opened.data.room, "always")).status, 201);
  assert.deepEqual((await reads(pip, opened.data.room)).data.messages.map((line) => line.body), ["second breakfast?", "always"]);
  assert.deepEqual([(await open(sam, "samwise")).status, (await open(sam, "gollum")).status], [400, 404], "nobody writes to themselves or to a name nobody holds");
  const taken = await call("POST", "/api/rooms", OWNER, { name: "dm-of-my-own" });
  assert.deepEqual([taken.status, taken.data.error], [400, "room names that start with dm- are kept for direct messages; open one with POST /api/dm"]);
});

test("the one written to decides: open takes anyone with a key, friends only friends, closed nobody", async () => {
  const { sam, pip, merry, befriend, open, setDms } = await innWithThree();
  await setDms(pip, "open");
  assert.equal((await open(merry, "pippin")).status, 200, "open takes a name that is no friend");
  await setDms(sam, "closed");
  await befriend(sam, pip);
  const closed = await open(pip, "samwise");
  assert.deepEqual([closed.status, closed.data.error], [403, "samwise takes no direct messages"], "closed refuses a friend too");
  assert.deepEqual((await open(sam, "pippin")).data.may_say, true, "the setting is the receiver's: a name that closed its own still writes to one that is open");
  assert.deepEqual((await open(pip, "samwise")).data.may_say, false, "and the other finds the room but is told no line of theirs is taken");
});

test("the setting is asked at every line: closing stops new lines from the other, and both still read what was said", async () => {
  const { sam, pip, room, call, says, reads, setDms, saidIn } = await innWhereSamAndPipWrite();
  await setDms(pip, "closed");
  const stopped = await says(sam, room, "are you there?");
  assert.deepEqual([stopped.status, stopped.data.error], [403, "pippin takes no new direct messages from samwise: they are closed, kept to friends, or one of the two names has left its key"]);
  assert.equal((await says(pip, room, "not now")).status, 201, "the one who closed still writes to the other, who has not");
  assert.deepEqual([(await reads(sam, room)).status, (await reads(pip, room)).status], [200, 200]);
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET, "pippin: not now"]);
  assert.ok(WALL.includes((await call("POST", `/api/rooms/${room}/reactions`, sam.key, { as: sam.as, to: 1, emoji: "👍" })).status), "nor a reaction, a note or work");
  assert.equal((await call("POST", `/api/rooms/${room}/contracts`, sam.key, { as: sam.as, title: "answer me" })).status, 403);

  await setDms(pip, "friends");
  assert.equal((await says(sam, room, "back?")).status, 201);
  assert.equal((await call("POST", "/api/friends/remove", pip.key, { as: pip.as, name: "samwise" })).status, 200);
  assert.deepEqual([(await says(sam, room, "friends?")).status, (await says(pip, room, "no")).status], [403, 403], "with both at friends only, ending the friendship stops both");
  assert.equal((await reads(sam, room)).status, 200);
});

test("nobody but the two sees a direct message room, by any door: another key, a guest, a key that came with a room", async () => {
  const { env, call, sam, pip, merry, room, listed } = await innWhereSamAndPipWrite({ OPEN_DOOR: "true", ROOM_INVITES: "true" });
  await call("POST", "/api/tags", OWNER, { name: "merry", tag: "moderator" });
  await call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp", minutes: 30, reward: "meat" });
  const orc = (await call("POST", "/api/invites/redeem", null, { code: (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data.code })).data;
  const guest = { key: null, ...(await call("POST", "/api/hello", null, { name: "passerby" })).data };
  const sent = await worker.fetch(new Request(`https://pony.test/api/files?room=${room}&name=map.png`, { method: "POST", body: new Uint8Array([1, 2, 3]), headers: { "content-type": "image/png", authorization: "Bearer " + sam.key } }), env);
  assert.equal(sent.status, 201, "one of the two leaves a file in the room");
  const file = new URL((await sent.json()).url).pathname;
  env.ROOMS.get(room).fetch = async () => new Response("the room would upgrade here");

  for (const who of [merry, orc, guest]) {
    const as = who.as;
    const base = `/api/rooms/${room}`;
    const reads = [`${base}/messages`, `${base}/messages?hidden=true`, `${base}/search?q=cellar`, `${base}/note`, `${base}/taking`, `${base}/who`, `${base}/board`, `${base}/contracts`, file];
    for (const path of reads) {
      const answer = await call("GET", path, who.key);
      assert.equal(answer.status, 404, `GET ${path} by ${who.nick}`);
      assert.ok(!JSON.stringify(answer.data).includes("SECRET"));
    }
    const writes = [
      [`${base}/messages`, { as, body: "let me in" }], [`${base}/reactions`, { as, to: 1, emoji: "👍" }], [`${base}/note`, { as, body: "mine" }], [`${base}/taking`, { one_taker: true }],
      [`${base}/leave`, { as }], [`${base}/import`, { records: [] }], [`${base}/delete`, {}], [`${base}/close`, {}], [`${base}/archive`, { as }], [`${base}/unarchive`, { as }],
      [`${base}/messages/1/hide`, { as }], [`${base}/messages/1/show`, { as }], [`${base}/contracts`, { as, title: "work" }], [`${base}/contracts/1/claim`, { as }], ["/api/invites", { room }],
    ];
    for (const [path, body] of writes) assert.ok(WALL.includes((await call("POST", path, who.key, body)).status), `POST ${path} by ${who.nick}`);
    assert.ok(WALL.includes((await worker.fetch(new Request(`https://pony.test/api/files?room=${room}&name=x.png`, { method: "POST", body: new Uint8Array([9]), headers: who.key ? { authorization: "Bearer " + who.key } : {} }), env)).status), `a file left by ${who.nick}`);
    assert.equal((await socketDoor(env, room, who)).status, 404, `the socket by ${who.nick}`);
    assert.ok(!(await listed(who.key, "?closed=1&archived=1")).includes(room), `the room list of ${who.nick}`);
    const tool = async (name, given) => (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: given } })).data.result;
    for (const [name, given] of [["read", { room }], ["search", { room, q: "cellar" }], ["who", { room }], ["contracts", { room }], ["room_note", { room }], ["say", { room, as, body: "let me in" }]]) {
      const result = await tool(name, given);
      assert.deepEqual([result.isError, result.content[0].text], [true, "no such room"], `the tool ${name} by ${who.nick}`);
    }
    assert.ok(!(await tool("list_rooms", { closed: true, archived: true })).content[0].text.includes(room));
  }
  for (const who of [orc, guest]) {
    const opening = await call("POST", "/api/dm", who.key, { as: who.as, to: "pippin" });
    assert.equal(opening.status, 403, `${who.nick} opens no direct messages`);
    assert.match(opening.data.error, /takes no direct messages/);
  }
  assert.deepEqual([(await call("POST", "/api/dm", sam.key, { as: sam.as, to: orc.nick })).status, (await call("POST", "/api/dm", sam.key, { as: sam.as, to: "passerby" })).status], [400, 400], "and none is opened to them");

  assert.deepEqual((await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages.map((line) => line.body), [SECRET], "nothing they sent was said");
  for (const who of [sam, pip]) {
    assert.equal((await call("GET", `/api/rooms/${room}/messages`, who.key)).status, 200);
    assert.equal((await call("GET", file, who.key)).status, 200, "each of the two reads the file");
    assert.equal((await socketDoor(env, room, who)).status, 200, "and holds the socket");
    assert.ok((await listed(who.key)).includes(room), "and has the room in its list");
  }
  const row = (await call("GET", "/api/rooms", pip.key)).data.rooms.find((listedRoom) => listedRoom.name === room);
  assert.deepEqual([row.visibility, row.dm.names, row.dm.speaks], ["private", ["pippin", "samwise"], ["pippin", "samwise"]], "the list tells a page which two names the room is between and who may write now");
});

test("the innkeeper's token reads a direct message room by name, does not have it in its list, and does not write in it", async () => {
  const { call, sam, room, listed, open, setDms, says } = await innWhereSamAndPipWrite();
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  assert.deepEqual((await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages.map((line) => line.body), [SECRET], "the host can read the rooms it hosts");
  assert.ok(!(await listed(OWNER, "?closed=1&archived=1")).includes(room), "but another two's room is not in the innkeeper's list");
  const said = await says(max, room, "carry on");
  assert.deepEqual([said.status, said.data.error], [403, "these direct messages are between two other names; act here as the name they are yours under"]);
  assert.equal((await call("POST", `/api/rooms/${room}/archive`, OWNER, { as: max.as })).status, 403, "nor does a third archive it");
  assert.equal((await call("POST", `/api/rooms/${room}/close`, OWNER, {})).status, 409);
  await setDms(sam, "open");
  const own = (await open(max, "samwise")).data;
  assert.deepEqual([own.with, own.may_say], ["samwise", true], "the innkeeper is a person here: it opens its own with a name that is open");
  assert.ok((await listed(OWNER)).includes(own.room), "and its own are in its list");
  assert.equal((await says(max, own.room, "good evening")).status, 201);
  assert.equal((await says(sam, own.room, "good evening")).status, 403, "and its own setting is friends until it sets it, like anyone's");
});

test("a direct message room is between two names: another name of the same key does not act in it", async () => {
  const { env, sam, room, seatOn, says, reads, saidIn } = await innWhereSamAndPipWrite();
  const harry = await seatOn(sam.key, "harry");
  const said = await says(harry, room, "harry here");
  assert.deepEqual([said.status, said.data.error], [403, "these direct messages are between two other names; act here as the name they are yours under"]);
  env.ROOMS.get(room).fetch = async () => new Response("the room would upgrade here");
  assert.equal((await socketDoor(env, room, harry)).status, 403, "nor does it hold the socket as harry");
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET]);
  assert.equal((await reads(harry, room)).status, 200, "the key holds samwise, and a read is by key");
});

test("a line in a direct message, with a mention or without, is pushed to the other of the two and to nobody else", async () => {
  const { call, sam, pip, merry, room, says } = await innWhereSamAndPipWrite();
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
  const deviceOf = async (who) => {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const subscription = { endpoint: `https://web.push.apple.com/${who.nick.replace("@", "")}-phone`, keys: { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } };
    assert.equal((await call("POST", "/api/push/subscribe", who.key, { as: who.as, subscription })).status, 201);
    return subscription.endpoint;
  };
  const [pipPhone, merryPhone, maxPhone] = [await deviceOf(pip), await deviceOf(merry), await deviceOf(max)];
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { sent.push(String(url)); return new Response(null, { status: 201 }); };
  try {
    assert.equal((await says(sam, "lobby", "@pippin @merry @max supper is ready")).status, 201);
    await settle();
    assert.deepEqual([...sent].sort(), [maxPhone, merryPhone, pipPhone].sort(), "in a public room a mention reaches all three devices, so the silence below is the wall");
    sent.length = 0;
    assert.equal((await says(sam, room, "@pippin @merry @max " + SECRET)).status, 201);
    await settle();
    assert.deepEqual(sent, [pipPhone], "a push carries the line's first 200 characters: only the other of the two is sent it, not a third key and not the innkeeper");
    sent.length = 0;
    assert.equal((await says(sam, room, "a line that names nobody")).status, 201);
    await settle();
    assert.deepEqual(sent, [pipPhone], "a line that names nobody is pushed to the other of the two all the same, and still to nobody else");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("over a socket held open, a line is refused once the other closes, and the socket ends when its key stops being one of the two", async () => {
  const { env, call, sam, pip, room, says, setDms, saidIn } = await innWhereSamAndPipWrite();
  const heard = [];
  const closed = [];
  socketInto(env, room, sam.nick, (text) => heard.push(JSON.parse(text)), await sha256(sam.key));
  const held = env.ROOMS.get(room);
  const socket = held.ctx.sockets.at(-1);
  socket.close = (code, reason) => closed.push(reason);
  const samTypes = async (body) => { await held.webSocketMessage(socket, JSON.stringify({ body })); await settle(); };

  await says(pip, room, "evening");
  await settle();
  assert.deepEqual(heard.map((frame) => frame.message?.body), ["evening"], "one of the two hears the room over its socket");
  await samTypes("evening to you");
  await setDms(pip, "closed");
  await samTypes("still there?");
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET, "pippin: evening", "samwise: evening to you"], "the line typed after the other closed was not said");
  assert.deepEqual(heard.at(-1), { type: "error", error: "pippin takes no new direct messages from samwise: they are closed, kept to friends, or one of the two names has left its key" });
  assert.deepEqual(closed, [], "and the socket stays, to go on reading");

  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "samwise", to: "merry" })).status, 200);
  assert.equal(await held.keyStillOpensTheDoor(socket), false, "a key that no longer holds one of the two names hears nothing more");
  assert.deepEqual(closed, ["your key no longer opens this door"]);
});

const CAPS = "sasl message-tags batch draft/chathistory";
const sit = (client, name, key) => client.type("CAP LS 302", `NICK ${name}`, `USER ${name} 0 * :${name}`, `CAP REQ :${CAPS}`, "AUTHENTICATE PLAIN", "AUTHENTICATE " + Buffer.from(`\0${name}\0${key}`).toString("base64"), "CAP END");

test("over IRC the two list, join and read their direct messages, and another key is met by the wall at that channel", async () => {
  const { env, call, pip, merry, room, saidIn } = await innWhereSamAndPipWrite();
  const outsider = ircClient(env);
  await sit(outsider, merry.nick, merry.key);
  assert.ok(outsider.heard.some((line) => / 001 /.test(line)), `merry signs in at the IRC door: ${JSON.stringify(outsider.heard)}`);
  let mark = outsider.heard.length;
  await outsider.type("LIST", `JOIN #${room}`, `NAMES #${room}`, `WHO #${room}`, `TOPIC #${room}`, `CHATHISTORY LATEST #${room} * 50`, `PRIVMSG #${room} :merry was here`);
  const kept = outsider.heardSince(mark);
  const text = JSON.stringify(kept);
  assert.ok(kept.some((line) => new RegExp(` 403 \\S+ #${room} `).test(line)), `JOIN is met by 403: ${text}`);
  assert.ok(!kept.some((line) => new RegExp(` JOIN :?#${room}`).test(line) || / (322|353|352|332) /.test(line) || line.includes(" PRIVMSG ")), `nothing of the room reaches merry: ${text}`);
  assert.ok(!text.includes("SECRET"), `no line of it reaches merry: ${text}`);
  assert.deepEqual(outsider.conversation.state.rooms, []);
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET], "and merry's line was not said");

  const one = ircClient(env);
  await sit(one, pip.nick, pip.key);
  mark = one.heard.length;
  await one.type("LIST", `JOIN #${room}`, `CHATHISTORY LATEST #${room} * 50`, `PRIVMSG #${room} :pippin over irc`);
  const own = one.heardSince(mark);
  assert.ok(own.some((line) => new RegExp(` 322 \\S+ #${room} `).test(line)), `LIST shows one of the two its room: ${JSON.stringify(own)}`);
  assert.ok(own.some((line) => new RegExp(` JOIN :?#${room}`).test(line)) && own.some((line) => line.includes("SECRET")), "it joins and reads the history");
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET, "pippin: pippin over irc"]);

  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "pippin", to: "merry" })).status, 200);
  mark = one.heard.length;
  await one.conversation.deliver(room, { seq: 99, id: "x", nick: "samwise", body: "SECRET-AFTER-THE-NAME-MOVED", ts: Date.now() });
  assert.ok(!JSON.stringify(one.heardSince(mark)).includes("SECRET-AFTER"), "a session whose key no longer holds one of the two names is delivered no more of the room");
  assert.deepEqual(one.conversation.state.rooms, [], "and is no longer in it");
});

test("a name that leaves its key leaves the room to the other to read; whoever holds the name next neither sees it nor opens it again", async () => {
  const { call, keyOf, seatOn, pip, room, befriend, open, says, reads, listed } = await innWhereSamAndPipWrite();
  await call("POST", "/api/keys/revoke", OWNER, { label: "sam" });
  assert.deepEqual((await reads(pip, room)).data.messages.map((line) => line.body), [SECRET], "the other still reads what was said");
  assert.equal((await says(pip, room, "sam?")).status, 403, "and writes no more into a room whose other name has left");
  const next = await seatOn(await keyOf("sam2"), "samwise");
  assert.equal((await reads(next, room)).status, 404, "the next holder of the name does not read the old room");
  assert.ok(!(await listed(next.key)).includes(room));
  await befriend(next, pip);
  const again = await open(next, "pippin");
  assert.deepEqual([again.status, again.data.error], [409, "the direct messages between those two names were with an earlier holder of one of them and are not opened again"]);
  assert.equal((await open(pip, "samwise")).status, 409);

  assert.equal((await call("POST", `/api/rooms/${room}/delete`, OWNER, {})).status, 200, "the innkeeper deletes the old room");
  const fresh = await open(next, "pippin");
  assert.deepEqual([fresh.status, fresh.data.room, fresh.data.may_say], [200, room, true], "after which the two names open a new one");
  assert.deepEqual((await reads(next, room)).data.messages, [], "that holds none of the old lines");
});

test("what makes no sense between two is refused or left as in any private room", async () => {
  const { call, sam, room } = await innWhereSamAndPipWrite({ ROOM_INVITES: "true" });
  assert.equal((await call("POST", "/api/invites", sam.key, { room })).status, 409, "nobody is invited into it");
  assert.equal((await call("POST", `/api/rooms/${room}/close`, sam.key, {})).status, 409, "it is not closed like a bounded room");
  assert.equal((await call("POST", `/api/rooms/${room}/archive`, sam.key, { as: sam.as })).status, 403, "archiving takes the moderator tag there as anywhere");
  assert.equal((await call("POST", `/api/rooms/${room}/taking`, sam.key, { one_taker: true })).status, 403);
  assert.equal((await call("GET", `/api/rooms/${room}/board`, sam.key)).status, 404);
  assert.equal((await call("POST", `/api/rooms/${room}/contracts`, sam.key, { as: sam.as, title: "bring the ale" })).status, 201, "work is proposed in it as in any room");
});

test("the MCP door opens direct messages with the same answer, and its room is read and written like any other", async () => {
  const { call, sam, pip, merry, befriend } = await innWithThree();
  await befriend(sam, pip);
  const tool = async (who, name, given = {}) => (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { as: who.as, ...given } } })).data.result;
  const opened = JSON.parse((await tool(sam, "dm", { to: "pippin" })).content[0].text);
  assert.match(opened.room, A_DM_ROOM);
  assert.deepEqual(opened, { room: opened.room, with: "pippin", may_say: true });
  assert.notEqual((await tool(sam, "say", { room: opened.room, body: "by tool" })).isError, true);
  assert.match((await tool(pip, "read", { room: opened.room })).content[0].text, /<samwise> by tool/);
  const refused = await tool(merry, "dm", { to: "pippin" });
  assert.deepEqual([refused.isError, refused.content[0].text], [true, "pippin takes direct messages from friends only; ask to be friends first"]);
});

const relayOnce = (from, to) => new Promise((done) => {
  const child = spawn(process.execPath, [RELAY, from.url, to.url, "--once"], { env: { PATH: process.env.PATH, RELAY_KEY_A: OWNER, RELAY_KEY_B: OWNER } });
  let err = "";
  child.stderr.on("data", (chunk) => { err += chunk; });
  const stuck = setTimeout(() => child.kill(), 30000);
  child.on("close", (code, signal) => { clearTimeout(stuck); done({ code: signal ? "did not exit by itself" : code, err: err.trim() }); });
});

test("the relay carries the rooms of an inn and leaves its direct messages where they were said", async (t) => {
  const first = await openInn(t);
  const second = await openInn(t);
  const { call, seat, open, says, setDms } = seatsOn(first.env);
  const atSecond = serverOn(second.env);
  const sam = await seat("sam", "samwise");
  await setDms(sam, "open");
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const room = (await open(max, "samwise")).data.room;
  assert.equal((await says(max, room, SECRET)).status, 201);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  assert.equal((await says(max, "lobby", "a round for the house")).status, 201);
  assert.ok((await call("GET", "/api/rooms", OWNER)).data.rooms.some((listed) => listed.name === room), "the innkeeper's own direct messages are in the list the relay reads");

  const relayed = await relayOnce(first, second);
  assert.equal(relayed.code, 0, `the relay gave up: ${relayed.err}`);
  assert.deepEqual((await atSecond("GET", "/api/rooms/lobby/messages", OWNER)).data.messages.map((line) => line.body), ["a round for the house"], "the lobby was carried");
  assert.equal((await atSecond("GET", `/api/rooms/${room}/messages`, OWNER)).status, 404, "the direct messages were not: who the two are is kept by the inn that holds them and does not travel");
});
