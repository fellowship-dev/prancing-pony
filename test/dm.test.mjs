import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, socketInto, ircClient, settle, worker } from "./inn.mjs";
import { openInn, relayOnce } from "./client-helpers.mjs";
import { sha256 } from "../src/chat.ts";
import { Directory } from "../src/index.ts";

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
  const openGroup = (who, names) => call("POST", "/api/dm", who.key, { as: who.as, names });
  const leaves = (who, room) => call("POST", `/api/rooms/${room}/leave`, who.key, { as: who.as });
  const inboxOf = async (who) => (await call("GET", `/api/inbox?as=${encodeURIComponent(who.as)}`, who.key)).data.messages.map((line) => `${line.room} ${line.nick}: ${line.body}`);
  const says = (who, room, body) => call("POST", `/api/rooms/${room}/messages`, who.key, { as: who.as, body });
  const reads = (who, room) => call("GET", `/api/rooms/${room}/messages`, who.key);
  const saidIn = async (room) => (await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages.map((line) => `${line.nick}: ${line.body}`);
  const setDms = (who, dms) => call("POST", "/api/dm/setting", who.key, { as: who.as, dms });
  const listed = async (key, query = "") => (await call("GET", "/api/rooms" + query, key)).data.rooms.map((room) => room.name);
  return { call, keyOf, seatOn, seat, befriend, open, openGroup, leaves, inboxOf, says, reads, saidIn, setDms, listed };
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

const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const deviceOn = (call) => async (who) => {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const subscription = { endpoint: `https://web.push.apple.com/${who.nick.replace("@", "")}-phone`, keys: { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } };
  assert.equal((await call("POST", "/api/push/subscribe", who.key, { as: who.as, subscription })).status, 201);
  return subscription.endpoint;
};

async function pushedWhile(does) {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { sent.push(String(url)); return new Response(null, { status: 201 }); };
  try {
    await does();
    await settle();
  } finally {
    globalThis.fetch = realFetch;
  }
  return sent.sort();
}

async function metByTheWall({ env, call, listed }, room, file, who) {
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

test("two friends open their direct messages: one private room of the two, found again by either", async () => {
  const { call, sam, pip, befriend, open, says, reads } = await innWithThree();
  const refused = await open(sam, "pippin");
  assert.deepEqual([refused.status, refused.data.error], [403, "pippin takes direct messages from friends only; ask to be friends first"], "a name that never chose takes direct messages from friends only");
  assert.deepEqual([refused.data.reason, refused.data.name], ["friends", "pippin"], "and the answer says why in a word a page can read, and whose setting it is");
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
  assert.deepEqual([closed.data.reason, closed.data.name], ["closed", "samwise"]);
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

  for (const who of [merry, orc, guest]) await metByTheWall({ env, call, listed }, room, file, who);
  for (const who of [orc, guest]) {
    const opening = await call("POST", "/api/dm", who.key, { as: who.as, to: "pippin" });
    assert.equal(opening.status, 403, `${who.nick} opens no direct messages`);
    assert.match(opening.data.error, /takes no direct messages/);
    assert.equal(opening.data.reason, "not_a_person");
  }
  assert.deepEqual([(await call("POST", "/api/dm", sam.key, { as: sam.as, to: orc.nick })).status, (await call("POST", "/api/dm", sam.key, { as: sam.as, to: "passerby" })).status], [400, 400], "and none is opened to them");
  for (const other of [orc.nick, "passerby"]) {
    const toThem = (await call("POST", "/api/dm", sam.key, { as: sam.as, to: other })).data;
    assert.deepEqual([toThem.reason, toThem.name], ["not_a_person", other], "and the answer says the named one is no person of the inn");
  }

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

test("the innkeeper's token reads a direct message room by name, does not have it in its list, and changes nothing in it", async () => {
  const { env, call, sam, room, listed, open, setDms, says, saidIn } = await innWhereSamAndPipWrite({ IMPORT: "true" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  assert.deepEqual((await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages.map((line) => line.body), [SECRET], "the host can read the rooms it hosts");
  assert.ok(!(await listed(OWNER, "?closed=1&archived=1")).includes(room), "but another two's room is not in the innkeeper's list");
  const said = await says(max, room, "carry on");
  assert.deepEqual([said.status, said.data.error], [403, "these direct messages are between two other names; act here as the name they are yours under"]);
  assert.equal((await call("POST", `/api/rooms/${room}/archive`, OWNER, { as: max.as })).status, 403, "nor does a third archive it");
  assert.equal((await call("POST", `/api/rooms/${room}/close`, OWNER, {})).status, 409);
  const changes = [[`/api/rooms/${room}/taking`, { one_taker: true }], [`/api/rooms/${room}/import`, { records: [] }], [`/api/rooms/${room}/old-lines`, { source: "slack", lines: [{ nick: "samwise", body: "an old line", ts: 1700000000000 }] }]];
  for (const [path, body] of changes) {
    for (const given of [body, { ...body, as: max.as }]) {
      const refused = await call("POST", path, OWNER, given);
      assert.equal(refused.status, 403, `POST ${path} by the innkeeper: ${JSON.stringify(refused.data)}`);
      assert.match(refused.data.error, /direct messages/);
    }
  }
  for (const who of ["", "&as=" + encodeURIComponent(max.as)]) {
    const left = await worker.fetch(new Request(`https://pony.test/api/files?room=${room}&name=x.png${who}`, { method: "POST", body: new Uint8Array([9]), headers: { "content-type": "image/png", authorization: "Bearer " + OWNER } }), env);
    assert.equal(left.status, 403, "nor does the innkeeper leave a file there");
  }
  assert.equal((await call("GET", `/api/rooms/${room}/taking`, OWNER)).data.one_taker, false, "how work is taken there is as it was");
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET], "and nothing was added to what was said");
  await setDms(sam, "open");
  const own = (await open(max, "samwise")).data;
  assert.deepEqual([own.with, own.may_say], ["samwise", true], "the innkeeper is a person here: it opens its own with a name that is open");
  assert.ok(!(await listed(OWNER)).includes(own.room), "a key of several names that says none has no direct messages in its list");
  assert.ok((await listed(OWNER, "?as=" + encodeURIComponent(max.as))).includes(own.room), "and its own are in its list when it says it is max");
  assert.equal((await says(max, own.room, "good evening")).status, 201);
  assert.equal((await says(sam, own.room, "good evening")).status, 403, "and its own setting is friends until it sets it, like anyone's");
});

const named = (who) => "as=" + encodeURIComponent(who.as);
const withName = (path, who) => (who ? path + (path.includes("?") ? "&" : "?") + named(who) : path);
const NO_SUCH_ROOM = "no such room";

async function innWhereOneKeyHoldsTwoNames(extra) {
  const inn = await innWhereSamAndPipWrite(extra);
  const harry = await inn.seatOn(inn.sam.key, "harry");
  const left = await worker.fetch(new Request(`https://pony.test/api/files?room=${inn.room}&name=map.png&${named(inn.sam)}`, { method: "POST", body: new Uint8Array([1, 2, 3]), headers: { "content-type": "image/png", authorization: "Bearer " + inn.sam.key } }), inn.env);
  assert.equal(left.status, 201, "samwise leaves a file in the room, saying who it is");
  const file = new URL((await left.json()).url).pathname;
  const toolOf = (who) => async (name, given = {}) => (await inn.call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: given } })).data.result;
  return { ...inn, harry, file, toolOf };
}

const readsOf = (room, file) => [`/api/rooms/${room}/messages`, `/api/rooms/${room}/messages?hidden=true`, `/api/rooms/${room}/search?q=cellar`, `/api/rooms/${room}/note`, `/api/rooms/${room}/taking`, `/api/rooms/${room}/who`, `/api/rooms/${room}/contracts`, file];
const TOOLS_THAT_READ_A_ROOM = [["read", {}], ["search", { q: "cellar" }], ["who", {}], ["contracts", {}], ["room_note", {}], ["room_taking", {}]];

test("a direct message room is between two names: another name of the same key neither acts in it nor sees it, by any door", async () => {
  const { env, call, sam, harry, room, file, toolOf, says, saidIn, listed } = await innWhereOneKeyHoldsTwoNames();
  env.ROOMS.get(room).fetch = async () => new Response("the room would upgrade here");
  const tool = toolOf(harry);
  for (const path of readsOf(room, file)) {
    const answer = await call("GET", withName(path, harry), harry.key);
    assert.deepEqual([answer.status, JSON.stringify(answer.data).includes("SECRET")], [404, false], `GET ${path} as harry`);
  }
  assert.ok(!(await listed(harry.key, "?closed=1&archived=1&" + named(harry))).includes(room), "the room is not in harry's list");
  for (const [name, given] of TOOLS_THAT_READ_A_ROOM) {
    const result = await tool(name, { room, as: harry.as, ...given });
    assert.deepEqual([result.isError, result.content[0].text], [true, NO_SUCH_ROOM], `the tool ${name} as harry`);
  }
  assert.ok(!(await tool("list_rooms", { as: harry.as, closed: true, archived: true })).content[0].text.includes(room));
  const writes = [
    [`/api/rooms/${room}/messages`, { body: "harry here" }], [`/api/rooms/${room}/reactions`, { to: 1, emoji: "👍" }], [`/api/rooms/${room}/note`, { body: "mine" }], [`/api/rooms/${room}/taking`, { one_taker: true }],
    [`/api/rooms/${room}/leave`, {}], [`/api/rooms/${room}/import`, { records: [] }], [`/api/rooms/${room}/messages/1/hide`, {}], [`/api/rooms/${room}/contracts`, { title: "work" }],
  ];
  for (const [path, body] of writes) {
    const answer = await call("POST", path, harry.key, { as: harry.as, ...body });
    assert.deepEqual([answer.status, answer.data.error], [404, NO_SUCH_ROOM], `POST ${path} as harry`);
  }
  assert.equal((await worker.fetch(new Request(`https://pony.test/api/files?room=${room}&name=x.png&${named(harry)}`, { method: "POST", body: new Uint8Array([9]), headers: { authorization: "Bearer " + harry.key } }), env)).status, 404, "nor leaves a file there");
  assert.equal((await socketDoor(env, room, harry)).status, 404, "nor does it hold the socket as harry");
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET]);

  for (const path of readsOf(room, file)) assert.equal((await call("GET", withName(path, sam), sam.key)).status, 200, `GET ${path} as samwise`);
  assert.ok((await listed(sam.key, "?" + named(sam))).includes(room), "samwise has the room in its list");
  assert.equal((await socketDoor(env, room, sam)).status, 200, "and holds its socket");
  assert.match((await toolOf(sam)("read", { room, as: sam.as })).content[0].text, /SECRET/);
  assert.ok((await toolOf(sam)("list_rooms", { as: sam.as })).content[0].text.includes(room));
  assert.equal((await says(sam, room, "samwise again")).status, 201);
});

test("a key that holds several names and does not say which sees no direct messages at all, and a key that holds one is read as that name", async () => {
  const { env, call, sam, pip, room, file, toolOf, listed } = await innWhereOneKeyHoldsTwoNames();
  for (const path of readsOf(room, file)) {
    const answer = await call("GET", path, sam.key);
    assert.deepEqual([answer.status, JSON.stringify(answer.data).includes("SECRET")], [404, false], `GET ${path} by a key of two names that names neither`);
  }
  assert.ok(!(await listed(sam.key, "?closed=1&archived=1")).includes(room), "nor is the room in its list");
  for (const [name, given] of TOOLS_THAT_READ_A_ROOM) {
    const result = await toolOf(sam)(name, { room, ...given });
    assert.deepEqual([result.isError, result.content[0].text], [true, NO_SUCH_ROOM], `the tool ${name} with no name`);
  }
  assert.ok(!(await toolOf(sam)("list_rooms", { closed: true, archived: true })).content[0].text.includes(room));
  assert.equal((await call("POST", `/api/rooms/${room}/taking`, sam.key, { one_taker: true })).status, 404);
  assert.equal((await call("POST", `/api/rooms/${room}/import`, sam.key, { records: [] })).status, 404);
  assert.equal((await worker.fetch(new Request(`https://pony.test/api/files?room=${room}&name=x.png`, { method: "POST", body: new Uint8Array([9]), headers: { authorization: "Bearer " + sam.key } }), env)).status, 404, "nor does it leave a file there");
  assert.equal((await call("GET", `/api/rooms/${room}/messages?as=${encodeURIComponent("samwise.0000")}`, sam.key)).status, 404, "a name it cannot prove is no name");
  assert.equal((await call("GET", `/api/rooms/${room}/messages?${named(pip)}`, sam.key)).status, 404, "nor is another key's name");

  for (const path of readsOf(room, file)) assert.equal((await call("GET", path, pip.key)).status, 200, `GET ${path} by a key of one name`);
  assert.ok((await listed(pip.key)).includes(room), "a key of one name has the room in its list without saying who it is");
  assert.match((await toolOf(pip)("read", { room })).content[0].text, /SECRET/);
  assert.ok((await toolOf(pip)("list_rooms")).content[0].text.includes(room));
  const sent = await worker.fetch(new Request(`https://pony.test/api/files?room=${room}&name=reply.png`, { method: "POST", body: new Uint8Array([4, 5]), headers: { "content-type": "image/png", authorization: "Bearer " + pip.key } }), env);
  assert.equal(sent.status, 201, "and leaves a file there");
});

test("what is said in a direct message reaches the inbox, the devices and the IRC session of the name it is between, and not those of another name of the same key", async () => {
  const { env, call, sam, pip, harry, room, says, leaves, inboxOf } = await innWhereOneKeyHoldsTwoNames();
  assert.equal((await leaves(sam, room)).status, 200, "samwise steps out, so a line there is pushed to it");
  const deviceOf = deviceOn(call);
  const [samPhone, harryPhone] = [await deviceOf(sam), await deviceOf(harry)];
  assert.notEqual(samPhone, harryPhone);
  const sent = await pushedWhile(async () => { assert.equal((await says(pip, room, "@harry @samwise SECRET-FOR-SAMWISE")).status, 201); });
  assert.deepEqual(sent, [samPhone], "a line that names both is pushed to the name the room is between and not to the other name of its key");
  assert.deepEqual(await inboxOf(sam), [`${room} pippin: @harry @samwise SECRET-FOR-SAMWISE`]);
  assert.deepEqual(await inboxOf(harry), [], "and it is not in the other name's inbox");

  const other = ircClient(env);
  await sit(other, harry.nick, harry.key);
  const mark = other.heard.length;
  await other.type("LIST", `JOIN #${room}`, `NAMES #${room}`, `WHO #${room}`, `CHATHISTORY LATEST #${room} * 50`, `PRIVMSG #${room} :harry was here`);
  const kept = other.heardSince(mark);
  const text = JSON.stringify(kept);
  assert.ok(kept.some((line) => new RegExp(` 403 \\S+ #${room} `).test(line)), `JOIN as harry is met by 403: ${text}`);
  assert.ok(!kept.some((line) => new RegExp(` JOIN :?#${room}`).test(line) || / (322|353|352) /.test(line)) && !text.includes("SECRET"), `nothing of the room reaches harry over IRC: ${text}`);
  const own = ircClient(env);
  await sit(own, sam.nick, sam.key);
  const from = own.heard.length;
  await own.type("LIST", `JOIN #${room}`, `CHATHISTORY LATEST #${room} * 50`);
  const heard = own.heardSince(from);
  assert.ok(heard.some((line) => new RegExp(` 322 \\S+ #${room} `).test(line)) && heard.some((line) => line.includes("SECRET")), `samwise lists, joins and reads it over IRC: ${JSON.stringify(heard)}`);
});

test("a line in a direct message, with a mention or without, is pushed to the other of the two and to nobody else", async () => {
  const { call, sam, pip, merry, room, says } = await innWhereSamAndPipWrite();
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const deviceOf = deviceOn(call);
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
  assert.deepEqual(refused.structuredContent, { error: "pippin takes direct messages from friends only; ask to be friends first", reason: "friends", name: "pippin" }, "the tool's refusal carries the same reason as the door's");
});


test("the relay carries the rooms of an inn and leaves its direct messages where they were said", async (t) => {
  const first = await openInn(t);
  const second = await openInn(t);
  const { call, seat, open, openGroup, says, setDms } = seatsOn(first.env);
  const atSecond = serverOn(second.env);
  const sam = await seat("sam", "samwise");
  await setDms(sam, "open");
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const room = (await open(max, "samwise")).data.room;
  assert.equal((await says(max, room, SECRET)).status, 201);
  await setDms(await seat("pip", "pippin"), "open");
  const ofThree = (await openGroup(max, ["samwise", "pippin"])).data.room;
  assert.equal((await says(max, ofThree, SECRET)).status, 201);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  assert.equal((await says(max, "lobby", "a round for the house")).status, 201);
  assert.ok(!(await call("GET", "/api/rooms", OWNER)).data.rooms.some((listed) => listed.name === room), "the list the relay reads, saying no name, has no direct messages");
  assert.ok((await call("GET", "/api/rooms?as=" + encodeURIComponent(max.as), OWNER)).data.rooms.some((listed) => listed.name === room), "though the innkeeper's own are in its list as max");

  const relayed = await relayOnce(first, second);
  assert.equal(relayed.code, 0, `the relay gave up: ${relayed.err}`);
  assert.deepEqual((await atSecond("GET", "/api/rooms/lobby/messages", OWNER)).data.messages.map((line) => line.body), ["a round for the house"], "the lobby was carried");
  assert.equal((await atSecond("GET", `/api/rooms/${room}/messages`, OWNER)).status, 404, "the direct messages were not: who the two are is kept by the inn that holds them and does not travel");
  assert.equal((await atSecond("GET", `/api/rooms/${ofThree}/messages`, OWNER)).status, 404, "nor were those between three");
});

const BETWEEN_OTHERS = "these direct messages are between other names; act here as the name they are yours under";
const NOT_OPENED_AGAIN = "one of those names has left these direct messages or its key: they go on for the names still in them and are not opened again";
const ALL_THREE = ["merry", "pippin", "samwise"];

async function innWhereThreeWrite(extra) {
  const inn = await innWithThree(extra);
  const frodo = await inn.seat("frodo", "frodo");
  await inn.befriend(inn.sam, inn.pip);
  await inn.befriend(inn.sam, inn.merry);
  const opened = await inn.openGroup(inn.sam, ["pippin", "merry"]);
  assert.equal(opened.status, 200, `samwise opens direct messages with pippin and merry: ${JSON.stringify(opened.data)}`);
  assert.equal((await inn.says(inn.sam, opened.data.room, SECRET)).status, 201);
  return { ...inn, frodo, room: opened.data.room };
}

const dmOf = async (call, who, room) => (await call("GET", "/api/rooms", who.key)).data.rooms.find((listedRoom) => listedRoom.name === room).dm;

test("three names open direct messages between them through the same door: one private room of the three, fixed at opening and found again by any of them", async () => {
  const { call, sam, pip, merry, seat, befriend, open, openGroup, says, reads, setDms } = await innWithThree();
  const frodo = await seat("frodo", "frodo");
  await befriend(sam, pip);
  const refused = await openGroup(sam, ["pippin", "merry"]);
  assert.deepEqual([refused.status, refused.data.error], [403, "merry takes direct messages from friends only; ask to be friends first"], "each of the others is asked, and the one who refuses is named");
  assert.deepEqual([refused.data.reason, refused.data.name], ["friends", "merry"], "in words and in fields a page can read");
  await setDms(merry, "closed");
  const closed = await openGroup(sam, ["pippin", "merry"]);
  assert.deepEqual([closed.status, closed.data.error], [403, "merry takes no direct messages"]);
  assert.deepEqual([closed.data.reason, closed.data.name], ["closed", "merry"]);
  await setDms(merry, "friends");
  await befriend(sam, merry);
  const opened = await openGroup(sam, ["pippin", "merry"]);
  assert.equal(opened.status, 200);
  assert.match(opened.data.room, A_DM_ROOM);
  assert.deepEqual(opened.data, { room: opened.data.room, names: ALL_THREE, may_say: true });
  assert.deepEqual((await openGroup(pip, ["SAMWISE", "merry", "Merry"])).data, opened.data, "another of the three finds the same room, though pippin and merry are no friends: only the one who opens is asked about");

  const ofTwo = (await open(sam, "pippin")).data;
  assert.notEqual(ofTwo.room, opened.data.room, "the room of two of them is another room");
  assert.deepEqual((await openGroup(sam, ["pippin"])).data, ofTwo, "one name in names is the room of the two");
  await setDms(frodo, "open");
  const ofFour = await openGroup(sam, ["pippin", "merry", "frodo"]);
  assert.equal(ofFour.status, 200);
  assert.deepEqual([ofFour.data.names, ofFour.data.room === opened.data.room], [["frodo", ...ALL_THREE], false], "other names are another room: nobody is added to one that stands");

  for (const who of [sam, pip, merry]) assert.equal((await says(who, opened.data.room, `${who.nick} is here`)).status, 201);
  assert.deepEqual((await reads(merry, opened.data.room)).data.messages.map((line) => line.body), ["samwise is here", "pippin is here", "merry is here"]);
  await setDms(pip, "closed");
  await setDms(merry, "closed");
  assert.equal((await call("POST", "/api/friends/remove", merry.key, { as: merry.as, name: "samwise" })).status, 200);
  assert.equal((await says(sam, opened.data.room, "still taken")).status, 201, "the setting is asked when the room is opened and not again");
  assert.equal((await openGroup(sam, ["merry", "pippin"])).data.may_say, true);

  const statusOf = async (asked) => (await call("POST", "/api/dm", sam.key, { as: sam.as, ...asked })).status;
  assert.deepEqual([await statusOf({ names: [] }), await statusOf({ names: "pippin" }), await statusOf({ names: ["pippin", 7] }), await statusOf({ to: "pippin", names: ["merry"] }), await statusOf({ names: ["samwise", "pippin"] })], [400, 400, 400, 400, 400], "an empty list, no list, a name that is no text, to beside names and one's own name are refused");
  const nobody = await openGroup(sam, ["pippin", "gollum"]);
  assert.deepEqual([nobody.status, nobody.data.error], [404, "nobody holds the name gollum"]);
});

test("DM_GROUP_MOST sets the most names direct messages hold, with no limit when it is unset or unreadable, and 2 keeps them to two", async () => {
  const crowdOf = async (settings) => {
    const doors = seatsOn(makeEnv({ DM_DEFAULT: "open", ...settings }));
    const sam = await doors.seat("sam", "samwise");
    const names = [];
    for (let nth = 1; nth <= 12; nth += 1) names.push((await doors.seat(`shire${nth}`, `hobbit${nth}`)).nick);
    const answered = async (others) => { const answer = await doors.openGroup(sam, names.slice(0, others)); return [answer.status, answer.data.error]; };
    return { answered };
  };
  const tooMany = (most) => [400, `direct messages in this inn are between ${most} names at most, you among them`];
  for (const settings of [{}, { DM_GROUP_MOST: "many" }, { DM_GROUP_MOST: "1" }, { DM_GROUP_MOST: "2.5" }, { DM_GROUP_MOST: "" }]) {
    const { answered } = await crowdOf(settings);
    assert.deepEqual([await answered(8), await answered(12)], [[200, undefined], [200, undefined]], `with ${JSON.stringify(settings)} nine names open theirs, and thirteen too`);
  }
  const three = await crowdOf({ DM_GROUP_MOST: "3" });
  assert.deepEqual([await three.answered(2), await three.answered(3)], [[200, undefined], tooMany(3)]);
  const twelve = await crowdOf({ DM_GROUP_MOST: "12" });
  assert.deepEqual(await twelve.answered(8), [200, undefined], "a host may set more than eight");
  const two = await crowdOf({ DM_GROUP_MOST: "2" });
  assert.deepEqual([await two.answered(1), await two.answered(2)], [[200, undefined], tooMany(2)], "at 2 one name in names still opens the room of two, and no more");
});

test("nobody but its names sees direct messages between three, by any door: another key, a guest, a key that came with a room", async () => {
  const { env, call, sam, pip, merry, frodo, room, listed, openGroup } = await innWhereThreeWrite({ OPEN_DOOR: "true", ROOM_INVITES: "true" });
  await call("POST", "/api/tags", OWNER, { name: "frodo", tag: "moderator" });
  await call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp", minutes: 30, reward: "meat" });
  const orc = (await call("POST", "/api/invites/redeem", null, { code: (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data.code })).data;
  const guest = { key: null, ...(await call("POST", "/api/hello", null, { name: "passerby" })).data };
  const sent = await worker.fetch(new Request(`https://pony.test/api/files?room=${room}&name=map.png`, { method: "POST", body: new Uint8Array([1, 2, 3]), headers: { "content-type": "image/png", authorization: "Bearer " + merry.key } }), env);
  assert.equal(sent.status, 201, "one of the three leaves a file in the room");
  const file = new URL((await sent.json()).url).pathname;
  env.ROOMS.get(room).fetch = async () => new Response("the room would upgrade here");

  for (const who of [frodo, orc, guest]) await metByTheWall({ env, call, listed }, room, file, who);
  for (const who of [orc, guest]) {
    const opening = await openGroup(who, ["pippin", "merry"]);
    assert.equal(opening.status, 403, `${who.nick} opens no direct messages`);
    assert.match(opening.data.error, /takes no direct messages/);
    assert.equal(opening.data.reason, "not_a_person");
  }
  assert.deepEqual([(await openGroup(sam, ["pippin", orc.nick])).status, (await openGroup(sam, ["pippin", "passerby"])).status], [400, 400], "and none is opened with them among its names");
  for (const other of [orc.nick, "passerby"]) {
    const withThem = (await openGroup(sam, ["pippin", other])).data;
    assert.deepEqual([withThem.reason, withThem.name], ["not_a_person", other], "and the answer names which of them is no person of the inn");
  }

  assert.deepEqual((await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages.map((line) => line.body), [SECRET], "nothing they sent was said");
  for (const who of [sam, pip, merry]) {
    assert.equal((await call("GET", `/api/rooms/${room}/messages`, who.key)).status, 200);
    assert.equal((await call("GET", `/api/rooms/${room}/search?q=cellar`, who.key)).status, 200);
    assert.equal((await call("GET", file, who.key)).status, 200, "each of the three reads the file");
    assert.equal((await socketDoor(env, room, who)).status, 200, "and holds the socket");
    assert.ok((await listed(who.key)).includes(room), "and has the room in its list");
  }
  const dm = await dmOf(call, pip, room);
  assert.deepEqual([dm.names, dm.speaks, dm.holders, dm.left], [ALL_THREE, ALL_THREE, ["merry", "pip", "sam"], []], "the list tells a page which names the room is between, who may write now and who has left");
});

test("the innkeeper's token reads direct messages between three by name and is otherwise outside them, and another name of one of their keys does not act in them", async () => {
  const { env, call, sam, room, seatOn, listed, says, reads, leaves, saidIn } = await innWhereThreeWrite();
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const harry = await seatOn(sam.key, "harry");
  env.ROOMS.get(room).fetch = async () => new Response("the room would upgrade here");
  assert.deepEqual((await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages.map((line) => line.body), [SECRET], "the host can read the rooms it hosts");
  assert.ok(!(await listed(OWNER, "?closed=1&archived=1")).includes(room), "but the room of three others is not in the innkeeper's list");
  for (const [who, status, error] of [[max, 403, BETWEEN_OTHERS], [harry, 404, NO_SUCH_ROOM]]) {
    const said = await says(who, room, `${who.nick} here`);
    assert.deepEqual([said.status, said.data.error], [status, error], `${who.nick} writes nothing in it`);
    const left = await leaves(who, room);
    assert.deepEqual([left.status, left.data.error], [status, error], `nor leaves it for one of the three`);
    assert.equal((await socketDoor(env, room, who)).status, status, "nor holds its socket");
  }
  assert.equal((await call("POST", `/api/rooms/${room}/archive`, OWNER, { as: max.as })).status, 403, "nor does the innkeeper archive it");
  assert.equal((await call("POST", `/api/rooms/${room}/close`, OWNER, {})).status, 409);
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET]);
  assert.deepEqual([(await reads(harry, room)).status, (await call("GET", `/api/rooms/${room}/messages?${named(harry)}`, harry.key)).status], [404, 404], "the key holds samwise too, and a read is by name: it names none, or harry");
  assert.equal((await call("GET", `/api/rooms/${room}/messages?${named(sam)}`, sam.key)).status, 200);
  assert.deepEqual((await call("GET", "/api/rooms?" + named(sam), sam.key)).data.rooms.find((listedRoom) => listedRoom.name === room).dm.names, ALL_THREE, "all three are still in it");
});

test("every line in direct messages between three is pushed to each other name in them and to nobody else, and no more to one that left", async () => {
  const { call, sam, pip, merry, frodo, room, says, leaves } = await innWhereThreeWrite();
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const deviceOf = deviceOn(call);
  const [pipPhone, merryPhone] = [await deviceOf(pip), await deviceOf(merry)];
  await deviceOf(frodo);
  await deviceOf(max);
  assert.deepEqual(await pushedWhile(() => says(sam, room, "@frodo @max " + SECRET)), [merryPhone, pipPhone].sort(), "a line reaches both other names, and neither a fourth key nor the innkeeper though it names them");
  assert.deepEqual(await pushedWhile(() => says(sam, room, "a line that names nobody")), [merryPhone, pipPhone].sort());
  assert.equal((await leaves(pip, room)).status, 200);
  assert.deepEqual(await pushedWhile(() => says(sam, room, "@pippin are you there?")), [merryPhone], "a name that left is pushed nothing more, named or not");
});

test("direct messages between three reach the inbox of each other name in them and of nobody else, and no more that of one that left", async () => {
  const { sam, pip, merry, frodo, room, says, leaves, inboxOf } = await innWhereThreeWrite();
  const theLine = [`${room} samwise: ${SECRET}`];
  assert.deepEqual([await inboxOf(pip), await inboxOf(merry), await inboxOf(frodo), await inboxOf(sam)], [theLine, theLine, [], []], "a line that names nobody is in the inbox of both others, not in the speaker's and not in a fourth key's");
  assert.equal((await leaves(merry, room)).status, 200);
  assert.equal((await says(sam, room, "@merry come back")).status, 201);
  assert.deepEqual([await inboxOf(merry), await inboxOf(pip)], [[], [`${room} samwise: @merry come back`]], "the one that left is told nothing more, named or not");
});

test("a name leaves direct messages between three for good through the leave door, the rest go on, and the last one left reads and writes no more", async () => {
  const { call, sam, pip, merry, room, open, openGroup, says, reads, leaves, listed } = await innWhereThreeWrite();
  const left = await leaves(pip, room);
  assert.deepEqual([left.status, left.data], [200, { left: true, room, names: ["merry", "samwise"] }]);
  assert.deepEqual([(await reads(pip, room)).status, (await leaves(pip, room)).status, (await listed(pip.key, "?closed=1&archived=1")).includes(room)], [404, 404, false], "the one that left no longer sees the room");
  assert.ok(WALL.includes((await says(pip, room, "one more thing")).status));
  assert.deepEqual([(await says(sam, room, "just us")).status, (await says(merry, room, "just us")).status], [201, 201], "the rest go on");
  const dm = await dmOf(call, sam, room);
  assert.deepEqual([dm.names, dm.speaks, dm.left], [["merry", "samwise"], ["merry", "samwise"], ["pippin"]]);
  for (const [who, others] of [[sam, ["pippin", "merry"]], [pip, ["samwise", "merry"]], [merry, ["samwise", "pippin"]]]) {
    const again = await openGroup(who, others);
    assert.deepEqual([again.status, again.data.error], [409, NOT_OPENED_AGAIN], `${who.nick} does not open the three again`);
  }

  const throughMcp = (await call("POST", "/mcp", merry.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "leave", arguments: { room, as: merry.as } } })).data.result;
  assert.deepEqual(JSON.parse(throughMcp.content[0].text), { left: true, room, names: ["samwise"] }, "the leave tool leaves it the same way");
  const alone = await says(sam, room, "anyone?");
  assert.deepEqual([alone.status, alone.data.error, (await reads(sam, room)).status], [403, "every other name has left these direct messages, so they take no new lines", 200], "the last name reads what was said and writes no more");
  assert.deepEqual((await dmOf(call, sam, room)).speaks, []);

  assert.equal((await call("POST", `/api/rooms/${room}/delete`, OWNER, {})).status, 200, "the innkeeper deletes the old room");
  const fresh = await openGroup(sam, ["pippin", "merry"]);
  assert.deepEqual([fresh.status, fresh.data], [200, { room, names: ALL_THREE, may_say: true }], "after which the three open a new one");
  assert.deepEqual((await reads(pip, room)).data.messages, [], "that holds none of the old lines");

  const ofTwo = (await open(sam, "pippin")).data.room;
  assert.deepEqual([(await leaves(sam, ofTwo)).data.room, (await reads(sam, ofTwo)).status], [undefined, 200], "leaving the room of two is stepping out of who, as in any room");
});

test("a name that leaves its key, is moved or is removed has left direct messages between three: the rest go on, and whoever holds it next neither sees nor joins them", async () => {
  const { call, keyOf, seatOn, sam, merry, room, openGroup, says, reads, listed } = await innWhereThreeWrite();
  assert.equal((await call("POST", "/api/keys/revoke", OWNER, { label: "pip" })).status, 200);
  assert.deepEqual([(await says(sam, room, "pippin?")).status, (await says(merry, room, "gone")).status], [201, 201], "the two still in it go on");
  assert.deepEqual((await dmOf(call, sam, room)).left, ["pippin"]);
  const next = await seatOn(await keyOf("pip2"), "pippin");
  assert.deepEqual([(await reads(next, room)).status, (await listed(next.key, "?closed=1&archived=1")).includes(room)], [404, false], "the next holder of the name does not see the room");
  const again = await openGroup(next, ["samwise", "merry"]);
  assert.deepEqual([again.status, again.data.error], [409, NOT_OPENED_AGAIN], "nor joins it");
  assert.equal((await openGroup(sam, ["pippin", "merry"])).status, 409);

  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "merry", to: "pip2" })).status, 200);
  assert.deepEqual([(await says(sam, room, "merry?")).status, (await reads(sam, room)).status, (await reads(next, room)).status], [403, 200, 404], "with one name left the room is read and takes no more, and the key the name moved to does not see it");

  const other = await innWhereThreeWrite();
  const max = { key: OWNER, ...(await other.call("POST", "/api/hello", OWNER, { name: "max" })).data };
  assert.equal((await other.call("POST", "/api/people/remove", OWNER, { as: max.as, name: "pippin" })).status, 200);
  assert.deepEqual([(await other.says(other.sam, other.room, "pippin?")).status, (await other.says(other.merry, other.room, "removed")).status], [201, 201], "a name removed from the inn has left the room too, and the rest go on");
  assert.deepEqual((await dmOf(other.call, other.sam, other.room)).names, ["merry", "samwise"]);
});

test("over a socket held open in direct messages between three, a line is taken whatever a setting says now, and the socket ends when its name leaves", async () => {
  const { env, pip, merry, sam, room, says, setDms, leaves, saidIn } = await innWhereThreeWrite();
  const heard = [];
  const closed = [];
  socketInto(env, room, pip.nick, (text) => heard.push(JSON.parse(text)), await sha256(pip.key));
  const held = env.ROOMS.get(room);
  const socket = held.ctx.sockets.at(-1);
  socket.close = (code, reason) => closed.push(reason);

  await says(merry, room, "evening");
  await settle();
  assert.deepEqual(heard.map((frame) => frame.message?.body), ["evening"], "one of the three hears the room over its socket");
  await setDms(sam, "closed");
  await setDms(merry, "closed");
  await held.webSocketMessage(socket, JSON.stringify({ body: "evening to you" }));
  await settle();
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET, "merry: evening", "pippin: evening to you"], "the line typed after the others closed was said");
  assert.deepEqual(closed, [], "and the socket stays");

  assert.equal((await leaves(pip, room)).status, 200);
  assert.equal(await held.keyStillOpensTheDoor(socket), false, "a name that left hears nothing more");
  assert.deepEqual(closed, ["your key no longer opens this door"]);
});

test("over IRC a name lists, joins and reads direct messages between three, another key is met by the wall at that channel, and a name that left is delivered no more", async () => {
  const { env, pip, frodo, room, leaves, saidIn } = await innWhereThreeWrite();
  const outsider = ircClient(env);
  await sit(outsider, frodo.nick, frodo.key);
  let mark = outsider.heard.length;
  await outsider.type("LIST", `JOIN #${room}`, `NAMES #${room}`, `WHO #${room}`, `TOPIC #${room}`, `CHATHISTORY LATEST #${room} * 50`, `PRIVMSG #${room} :frodo was here`);
  const kept = outsider.heardSince(mark);
  const text = JSON.stringify(kept);
  assert.ok(kept.some((line) => new RegExp(` 403 \\S+ #${room} `).test(line)), `JOIN is met by 403: ${text}`);
  assert.ok(!kept.some((line) => new RegExp(` JOIN :?#${room}`).test(line) || / (322|353|352|332) /.test(line) || line.includes(" PRIVMSG ")), `nothing of the room reaches frodo: ${text}`);
  assert.ok(!text.includes("SECRET"), `no line of it reaches frodo: ${text}`);
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET], "and frodo's line was not said");

  const one = ircClient(env);
  await sit(one, pip.nick, pip.key);
  mark = one.heard.length;
  await one.type("LIST", `JOIN #${room}`, `CHATHISTORY LATEST #${room} * 50`, `PRIVMSG #${room} :pippin over irc`);
  const own = one.heardSince(mark);
  assert.ok(own.some((line) => new RegExp(` 322 \\S+ #${room} `).test(line)), `LIST shows one of the three its room: ${JSON.stringify(own)}`);
  assert.ok(own.some((line) => new RegExp(` JOIN :?#${room}`).test(line)) && own.some((line) => line.includes("SECRET")), "it joins and reads the history");
  assert.deepEqual(await saidIn(room), ["samwise: " + SECRET, "pippin: pippin over irc"]);

  assert.equal((await leaves(pip, room)).status, 200);
  mark = one.heard.length;
  await one.conversation.deliver(room, { seq: 99, id: "x", nick: "samwise", body: "SECRET-AFTER-PIPPIN-LEFT", ts: Date.now() });
  assert.ok(!JSON.stringify(one.heardSince(mark)).includes("SECRET-AFTER"), "a session whose name left is delivered no more of the room");
  assert.deepEqual(one.conversation.state.rooms, [], "and is no longer in it");
});

test("the MCP door opens direct messages between three with the same answer, and their room is read and written like any other", async () => {
  const { call, sam, pip, merry, seat, befriend, setDms } = await innWithThree();
  const frodo = await seat("frodo", "frodo");
  await befriend(sam, pip);
  await setDms(merry, "open");
  const tool = async (who, name, given = {}) => (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { as: who.as, ...given } } })).data.result;
  const opened = JSON.parse((await tool(sam, "dm", { names: ["pippin", "merry"] })).content[0].text);
  assert.match(opened.room, A_DM_ROOM);
  assert.deepEqual(opened, { room: opened.room, names: ALL_THREE, may_say: true });
  assert.notEqual((await tool(pip, "say", { room: opened.room, body: "by tool" })).isError, true);
  assert.match((await tool(merry, "read", { room: opened.room })).content[0].text, /<pippin> by tool/);
  const refused = await tool(frodo, "dm", { names: ["merry", "pippin"] });
  assert.deepEqual([refused.isError, refused.content[0].text], [true, "pippin takes direct messages from friends only; ask to be friends first"]);
  assert.deepEqual([refused.structuredContent.reason, refused.structuredContent.name], ["friends", "pippin"], "the tool names which of several refuses");
});

class DirectoryOfTheCommitBefore extends Directory {}
DirectoryOfTheCommitBefore.prototype.openGroupDm = undefined;

test("while the directory still runs code from before direct messages between several names, opening them answers 503 and says when to ask again, never 500, and two names still open theirs", async () => {
  const env = makeEnv({ DM_DEFAULT: "open" }, { Directory: DirectoryOfTheCommitBefore });
  const { seat, open, openGroup } = seatsOn(env);
  const sam = await seat("sam", "samwise");
  await seat("pip", "pippin");
  await seat("merry", "merry");
  const answer = await openGroup(sam, ["pippin", "merry"]);
  assert.deepEqual([answer.status, answer.data.error], [503, "direct messages between several names are not ready in this inn yet; ask again shortly"]);
  const whole = await worker.fetch(new Request("https://pony.test/api/dm", { method: "POST", headers: { authorization: "Bearer " + sam.key, "content-type": "application/json" }, body: JSON.stringify({ as: sam.as, names: ["pippin", "merry"] }) }), env);
  assert.deepEqual([whole.status, Number(whole.headers.get("retry-after")) > 0], [503, true], "it says when to ask again");
  assert.equal((await open(sam, "pippin")).status, 200, "the room of two opens as before");
});
