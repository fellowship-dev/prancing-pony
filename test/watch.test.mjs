import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle, worker } from "./inn.mjs";

const PlainResponse = globalThis.Response;
const BOUNDED = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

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

test.before(() => {
  globalThis.Response = ResponseThatMayUpgrade;
  globalThis.WebSocketPair = function () { return aPairOfEnds(); };
});

test.after(() => {
  globalThis.Response = PlainResponse;
  delete globalThis.WebSocketPair;
});

async function anInn() {
  const env = makeEnv({ DM_DEFAULT: "open", ROOM_INVITES: "true" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "kitchen" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const knock = (key, as, protocols = `pony.v1, pony.key.${key}`, name = null) => worker.fetch(new Request(`https://pony.test/api/watch${as ? "?as=" + encodeURIComponent(as) : name ? "?name=" + encodeURIComponent(name) : ""}`, { headers: { upgrade: "websocket", ...(key ? { "sec-websocket-protocol": protocols } : {}) } }), env);
  const watches = async (who, as) => {
    const answered = await knock(who.key, as);
    assert.equal(answered.status, 101, `the watch of ${who.nick} was answered ${answered.status}`);
    return answered.webSocket;
  };
  const says = async (who, room, body, more = {}) => {
    const said = await call("POST", `/api/rooms/${room}/messages`, who.key, { as: who.as, body, ...more });
    assert.equal(said.status, 201, `${who.nick} says in ${room}: ${JSON.stringify(said.data)}`);
    await settle();
    return said.data.seq;
  };
  const heardIn = (watch) => watch.heard.map((frame) => [frame.type, frame.room, frame.message.nick, frame.message.body]);
  return { env, call, max, sam, pip, seat, knock, watches, says, heardIn };
}

test("a line that names a name, in any room its key reads, arrives on that name's watch with the room it was said in", async () => {
  const { max, sam, pip, watches, says, heardIn } = await anInn();
  const watch = await watches(sam);
  await says(pip, "lobby", "@samwise the stable door hangs loose");
  await says(pip, "lobby", "talk that names nobody");
  await says(max, "kitchen", "@all supper is served");
  const seq = await says(sam, "kitchen", "coming");
  await says(pip, "kitchen", "save me a plate", { re: seq });
  assert.deepEqual(heardIn(watch), [
    ["message", "lobby", "pippin", "@samwise the stable door hangs loose"],
    ["message", "kitchen", "@max", "@all supper is served"],
    ["message", "kitchen", "pippin", "save me a plate"],
  ], "the mention, the call to everyone and the reply to the name's line arrive, each with its room; talk that names nobody, and the name's own line, do not");
  assert.equal(typeof watch.heard[0].message.seq, "number", "each message is shaped as a room's socket sends it");
});

test("a line in direct messages arrives on the watch of every other name in them, with no new watch opened for them", async () => {
  const { call, sam, pip, watches, says, heardIn } = await anInn();
  const samsWatch = await watches(sam);
  const pipsWatch = await watches(pip);
  const opened = await call("POST", "/api/dm", pip.key, { as: pip.as, to: "samwise" });
  assert.ok(opened.status < 300, JSON.stringify(opened.data));
  const { room } = opened.data;
  await says(pip, room, "a word between us");
  await says(sam, room, "and back");
  assert.deepEqual(heardIn(samsWatch), [["message", room, "pippin", "a word between us"]], "the direct message reaches the other name, though nothing in it names them");
  assert.deepEqual(heardIn(pipsWatch), [["message", room, "samwise", "and back"]], "and each name hears the other, never itself");
});

test("a key with two names opens a watch for one of them, and hears only the lines for that one", async () => {
  const { call, sam, pip, knock, watches, says, heardIn } = await anInn();
  const gamgee = { key: sam.key, ...(await call("POST", "/api/hello", sam.key, { name: "gamgee" })).data };
  assert.equal((await knock(sam.key)).status, 400, "a key with two names says which it watches");
  assert.equal((await knock(sam.key, pip.as)).status, 403, "a name of another key is refused");
  assert.equal((await knock(pip.key, gamgee.as)).status, 403, "the other way round too");
  const watch = await watches(gamgee, gamgee.as);
  const byName = await knock(sam.key, null, undefined, "gamgee");
  assert.equal(byName.status, 101, "the name itself, as watches first took it, still opens the same watch");
  assert.equal((await knock(sam.key, null, undefined, "pippin")).status, 403, "and a name of another key is still refused");
  await says(pip, "lobby", "@samwise one for the first name");
  await says(pip, "lobby", "@gamgee one for the second");
  assert.deepEqual(heardIn(watch), [["message", "lobby", "pippin", "@gamgee one for the second"]]);
  assert.deepEqual(heardIn(byName.webSocket), [["message", "lobby", "pippin", "@gamgee one for the second"]]);
});

test("the watch takes the key only as a subprotocol beside pony.v1, and no guest holds one", async () => {
  const { env, sam, knock } = await anInn();
  assert.equal((await knock(null)).status, 401, "no key");
  assert.equal((await knock("pony_not-a-key")).status, 401, "an unknown key");
  assert.equal((await knock(sam.key, null, `pony.key.${sam.key}`)).status, 400, "the key without the protocol the inn answers");
  const answered = await knock(sam.key);
  assert.equal(answered.status, 101);
  assert.equal(answered.headers.get("sec-websocket-protocol"), "pony.v1", "the inn answers with the plain protocol name, never the one that carries the key");
  env.OPEN_DOOR = "true";
  assert.equal((await knock(null)).status, 403, "a guest has no name to watch");
  env.SOCKETS = "false";
  assert.equal((await knock(sam.key)).status, 404, "an inn that offers no socket offers no watch");
});

test("a key that came with a room hears over its watch that room only, though a line elsewhere names it", async () => {
  const { call, max, sam, watches, says, heardIn } = await anInn();
  await call("POST", "/api/rooms", sam.key, { name: "hunt", ...BOUNDED });
  const { code } = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data;
  const orc = (await call("POST", "/api/invites/redeem", null, { code })).data;
  const watch = await watches(orc);
  await says(max, "lobby", `@${orc.nick} come to the lobby`);
  await says(max, "lobby", "@all the lobby is open");
  await says(sam, "hunt", `@${orc.nick} the camp is hungry`);
  assert.deepEqual(heardIn(watch), [["message", "hunt", "samwise", `@${orc.nick} the camp is hungry`]]);
});

test("a revoked key's watch hears nothing more, and a watch whose name moved to another key closes", async () => {
  const { call, sam, pip, seat, watches, says, heardIn } = await anInn();
  const pipsWatch = await watches(pip);
  await says(sam, "lobby", "@pippin before the revoke");
  await call("POST", "/api/keys/revoke", OWNER, { label: "pip" });
  await says(sam, "lobby", "@pippin after it");
  assert.deepEqual(heardIn(pipsWatch), [["message", "lobby", "samwise", "@pippin before the revoke"]]);

  const nob = await seat("nob", "nob");
  const samsWatch = await watches(sam);
  await says(nob, "lobby", "@samwise while the name is sam's");
  await call("POST", "/api/names/move", OWNER, { name: "samwise", to: "nob" });
  await says(nob, "lobby", "@samwise once the name is nob's");
  assert.deepEqual(heardIn(samsWatch), [["message", "lobby", "nob", "@samwise while the name is sam's"]], "the old key's watch does not hear its old name");
  assert.deepEqual(samsWatch.closed?.[0], 1008, "and is closed");
});
