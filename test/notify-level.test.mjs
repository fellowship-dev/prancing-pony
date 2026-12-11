import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle, worker } from "./inn.mjs";

const PlainResponse = globalThis.Response;
const realFetch = globalThis.fetch;

class ResponseThatMayUpgrade extends PlainResponse {
  constructor(body, init = {}) {
    if (init.status !== 101) return new PlainResponse(body, init);
    super(null, { headers: init.headers });
    Object.defineProperty(this, "status", { value: 101 });
    this.webSocket = init.webSocket;
  }
}

function aPairOfEnds() {
  const heard = [];
  const client = { heard, closed: null, accept() {} };
  const server = {
    send: (text) => heard.push(JSON.parse(text)),
    close(code, reason) { client.closed = [code, reason]; },
    serializeAttachment(value) { this.kept = structuredClone(value); },
    deserializeAttachment() { return structuredClone(this.kept); },
  };
  return [client, server];
}

const pushed = [];

test.before(() => {
  globalThis.Response = ResponseThatMayUpgrade;
  globalThis.WebSocketPair = function () { return aPairOfEnds(); };
  globalThis.fetch = async (url) => { pushed.push(String(url)); return new PlainResponse(null, { status: 201 }); };
});

test.after(() => {
  globalThis.Response = PlainResponse;
  globalThis.fetch = realFetch;
  delete globalThis.WebSocketPair;
});

async function subscription() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { keys: { p256dh: Buffer.from(publicKey).toString("base64url"), auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url") } };
}

async function anInn(t) {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const env = makeEnv({ DM_DEFAULT: "open" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = { key, ...(await call("POST", "/api/hello", key, { name })).data };
    me.endpoint = `https://web.push.apple.com/${name}-phone`;
    assert.equal((await call("POST", "/api/push/subscribe", key, { as: me.as, subscription: { endpoint: me.endpoint, ...(await subscription()) } })).status, 201);
    const opened = await worker.fetch(new Request("https://pony.test/api/watch", { headers: { upgrade: "websocket", "sec-websocket-protocol": `pony.v1, pony.key.${key}` } }), env);
    assert.equal(opened.status, 101, `${name}'s watch opens`);
    me.watch = opened.webSocket;
    return me;
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const says = async (who, room, body) => {
    t.mock.timers.tick(2 * 60 * 1000);
    pushed.length = 0;
    sam.watch.heard.length = 0;
    const said = await call("POST", `/api/rooms/${room}/messages`, who.key, { as: who.as, body });
    assert.equal(said.status, 201, `${who.nick} says in ${room}: ${JSON.stringify(said.data)}`);
    await settle();
    return { pushed: pushed.includes(sam.endpoint), watched: sam.watch.heard.map((frame) => frame.message.body).includes(body) };
  };
  const setLevel = (who, room, level) => call("PUT", `/api/rooms/${room}/notify`, who.key, { level });
  return { env, call, sam, pip, says, setLevel };
}

const reached = { pushed: true, watched: true };
const missed = { pushed: false, watched: false };

test("one notify level decides both the push and the watch for a name in a room: all, mentions, friends and none", async (t) => {
  const { call, sam, pip, says, setLevel } = await anInn(t);
  assert.deepEqual(await says(pip, "lobby", "talk that names nobody"), missed, "a room is mentions until the name sets it");
  assert.deepEqual(await says(pip, "lobby", "@samwise the door"), reached);

  assert.deepEqual((await setLevel(sam, "lobby", "all")).data, { room: "lobby", level: "all" });
  assert.deepEqual((await call("GET", "/api/rooms/lobby/notify", sam.key)).data, { room: "lobby", level: "all" });
  assert.deepEqual(await says(pip, "lobby", "more talk that names nobody"), reached, "all hands the name every line");
  assert.deepEqual(await says(sam, "lobby", "my own line"), missed, "but never its own");

  await setLevel(sam, "lobby", "none");
  assert.deepEqual(await says(pip, "lobby", "@samwise are you there"), missed, "none hands the name nothing, a mention included");

  await setLevel(sam, "lobby", "friends");
  assert.deepEqual(await says(pip, "lobby", "@samwise from a stranger"), missed, "friends keeps out a mention from a name that is no friend");
  await call("POST", "/api/friends", pip.key, { as: pip.as, name: "samwise" });
  await call("POST", "/api/friends/answer", sam.key, { as: sam.as, name: "pippin", accept: true });
  assert.deepEqual(await says(pip, "lobby", "@samwise from a friend"), reached, "and lets one from a friend through");
  assert.deepEqual(await says(pip, "lobby", "a friend talking to nobody"), missed, "but only a mention");

  await setLevel(sam, "lobby", "mentions");
  assert.deepEqual(await says(pip, "lobby", "plain talk again"), missed);
  assert.deepEqual(await says(pip, "lobby", "@samwise and a mention"), reached);
});

test("direct messages are all until the name sets them, and a level there changes it too", async (t) => {
  const { call, sam, pip, says, setLevel } = await anInn(t);
  const room = (await call("POST", "/api/dm", pip.key, { as: pip.as, to: "samwise" })).data.room;
  assert.deepEqual((await call("GET", `/api/rooms/${room}/notify`, sam.key)).data, { room, level: "all" });
  assert.deepEqual(await says(pip, room, "a word between us"), reached);
  await setLevel(sam, room, "mentions");
  assert.deepEqual(await says(pip, room, "another word"), missed);
  assert.deepEqual(await says(pip, room, "@samwise this one names you"), reached);
});

test("a name sets a level only in a room it sees, a guest has none, and a level is one of the four", async (t) => {
  const { call, sam, pip, setLevel } = await anInn(t);
  assert.equal((await setLevel(sam, "vault", "all")).status, 404, "a private room the key was not given");
  assert.equal((await call("GET", "/api/rooms/vault/notify", sam.key)).status, 404);
  assert.equal((await setLevel(sam, "nowhere", "all")).status, 404);
  const room = (await call("POST", "/api/dm", pip.key, { as: pip.as, to: "samwise" })).data.room;
  await call("POST", "/api/hello", OWNER, { name: "max" });
  assert.equal((await call("PUT", `/api/rooms/${room}/notify`, OWNER, { level: "none" })).status, 404, "the innkeeper reads direct messages but is not in them");
  assert.equal((await setLevel(sam, "lobby", "sometimes")).status, 400);
  const gamgee = (await call("POST", "/api/hello", sam.key, { name: "gamgee" })).data;
  assert.equal((await setLevel(sam, "lobby", "all")).status, 400, "a key with two names says which");
  assert.deepEqual((await call("PUT", `/api/rooms/lobby/notify?as=${encodeURIComponent(gamgee.as)}`, sam.key, { level: "none" })).data, { room: "lobby", level: "none" });
  assert.deepEqual((await call("GET", `/api/rooms/lobby/notify?as=${encodeURIComponent(sam.as)}`, sam.key)).data, { room: "lobby", level: "mentions" }, "and the other name keeps its own");
  assert.equal((await call("PUT", `/api/rooms/lobby/notify?as=${encodeURIComponent(pip.as)}`, sam.key, { level: "all" })).status, 403, "another key's name is refused");
});

test("the room list carries each room's notify level, direct messages included", async (t) => {
  const { call, sam, pip, setLevel } = await anInn(t);
  const room = (await call("POST", "/api/dm", pip.key, { as: pip.as, to: "samwise" })).data.room;
  await setLevel(sam, "lobby", "none");
  const listed = Object.fromEntries((await call("GET", "/api/rooms", sam.key)).data.rooms.map((row) => [row.name, row.notify]));
  assert.deepEqual(listed, { lobby: "none", [room]: "all" });
});

test("revoking the key, dropping the name or deleting the room forgets its levels", async (t) => {
  const { env, call, sam, pip, setLevel } = await anInn(t);
  await call("POST", "/api/rooms", OWNER, { name: "kitchen" });
  await setLevel(sam, "kitchen", "all");
  await setLevel(pip, "lobby", "all");
  const gamgee = (await call("POST", "/api/hello", sam.key, { name: "gamgee" })).data;
  await call("PUT", `/api/rooms/lobby/notify?as=${encodeURIComponent(gamgee.as)}`, sam.key, { level: "none" });
  const levelsIn = (room) => env.DIRECTORY.get("directory").notifyLevelsIn(room).map((row) => row.nick).sort();
  assert.deepEqual(levelsIn("lobby"), ["gamgee", "pippin"]);
  await call("POST", "/api/names/drop", sam.key, { name: "gamgee" });
  await call("POST", "/api/keys/revoke", OWNER, { label: "pip" });
  assert.deepEqual(levelsIn("lobby"), []);
  await call("POST", "/api/rooms/kitchen/delete", OWNER, {});
  assert.deepEqual(levelsIn("kitchen"), []);
});
