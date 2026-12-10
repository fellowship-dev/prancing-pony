import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle, worker } from "./inn.mjs";
import { Room } from "../src/index.ts";

const PlainResponse = globalThis.Response;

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
  const client = { heard, closed: null, accept() {}, close(code, reason) { this.closed = [code, reason]; } };
  const server = {
    send: (text) => heard.push(JSON.parse(text)),
    close() {},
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

class RoomOfTheCommitBefore extends Room {
  async fetch(request) {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ room: request.headers.get("x-pony-room"), nick: request.headers.get("x-pony-nick"), keyHash: request.headers.get("x-pony-key-hash") });
    return new Response(null, { status: 101, webSocket: client });
  }
}

async function innWithALobby(classes) {
  const env = makeEnv({}, classes);
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const room = env.ROOMS.get(env.ROOMS.idFromName("lobby"));
  room.ctx.acceptWebSocket = (socket) => room.ctx.sockets.push(socket);
  const says = async (who, body) => (await call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body })).data.seq;
  const knock = (who, after, headers = {}) => worker.fetch(new Request(`https://pony.test/api/rooms/lobby/ws?as=${encodeURIComponent(who.as)}${after == null ? "" : "&after=" + after}`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `pony.v1, pony.key.${who.key}`, ...headers } }), env);
  const opens = async (who, after, headers) => {
    const answered = await knock(who, after, headers);
    assert.equal(answered.status, 101, `the socket opened with after=${after} was answered ${answered.status}`);
    return answered.webSocket.heard;
  };
  const linesIn = (heard) => heard.filter((frame) => frame.type === "message").map((frame) => frame.message.seq);
  return { env, call, sam, pip, room, says, knock, opens, linesIn };
}

test("a line said between a read and the socket's opening reaches a socket opened with after exactly once, before the lines said later", async () => {
  const { call, sam, pip, says, opens, linesIn } = await innWithALobby();
  const first = await says(sam, "the stable door hangs loose");
  const { last } = (await call("GET", `/api/rooms/lobby/messages?as=${encodeURIComponent(pip.as)}`, pip.key)).data;
  assert.equal(last, first);
  const between = await says(sam, "@pippin which hinge?");
  const alsoBetween = await says(sam, "the top one, I think");
  const heard = await opens(pip, last);
  assert.deepEqual(heard[0], { type: "catching_up", after: last, last: alsoBetween }, "the first frame says from which line to which the socket is caught up");
  assert.deepEqual(linesIn(heard), [between, alsoBetween], "then every line said since, in order, and none from before");
  assert.equal(heard[1].message.body, "@pippin which hinge?");
  const later = await says(sam, "yes, the top one");
  await settle();
  assert.deepEqual(linesIn(heard), [between, alsoBetween, later], "and a line said after it opened arrives live, once");
});

test("a line being said as the socket opens arrives exactly once, whichever side of the opening it fell on", async () => {
  for (const linesInTheAir of [1, 3, 8]) {
    const { sam, pip, says, opens, linesIn } = await innWithALobby();
    const before = await says(sam, "one before");
    const inTheAir = Array.from({ length: linesInTheAir }, (unused, at) => says(sam, `said as the socket opens ${at}`));
    const opening = opens(pip, before);
    const moreInTheAir = Array.from({ length: linesInTheAir }, (unused, at) => says(sam, `said just after ${at}`));
    const heard = await opening;
    const said = await Promise.all([...inTheAir, ...moreInTheAir]);
    await settle();
    assert.deepEqual(linesIn(heard).sort((a, b) => a - b), [...said].sort((a, b) => a - b), `${linesInTheAir * 2} lines in the air: each arrives once`);
  }
});

test("a socket opened without after is handed nothing from before, as it always was", async () => {
  const { sam, pip, says, opens, linesIn } = await innWithALobby();
  await says(sam, "said before anyone listened");
  const heard = await opens(pip);
  assert.deepEqual(heard, [], "no first frame and no line from before");
  const live = await says(sam, "said while pippin listens");
  await settle();
  assert.deepEqual(heard.map((frame) => frame.type), ["message"]);
  assert.deepEqual(linesIn(heard), [live]);
});

test("a socket that is too far behind is told to read first, and still hears every later line once", async () => {
  const { room, sam, pip, says, opens, linesIn } = await innWithALobby();
  const first = await says(sam, "line 1");
  for (let line = 2; line <= 202; line++) {
    room.sayTimesByLimiter.clear();
    await says(sam, `line ${line}`);
  }
  const newest = first + 201;
  const farBehind = await opens(pip, first);
  assert.deepEqual(farBehind, [{ type: "catching_up", after: first, last: newest, read_first: true }], "more lines were missed than a socket is handed: the one frame says to read from after up to last");
  const justWithin = await opens(pip, first + 1);
  assert.deepEqual(justWithin[0], { type: "catching_up", after: first + 1, last: newest });
  assert.equal(linesIn(justWithin).length, 200);
  room.sayTimesByLimiter.clear();
  const later = await says(sam, "one more");
  await settle();
  assert.deepEqual(linesIn(farBehind), [later], "what is said after last arrives on the socket");
  assert.equal(linesIn(justWithin).at(-1), later);
});

test("a hidden line is handed over with its mark, and a reply with the line it answers", async () => {
  const { call, sam, pip, says, opens } = await innWithALobby();
  const first = await says(sam, "said in haste");
  await call("POST", `/api/rooms/lobby/messages/${first}/hide`, sam.key, { as: sam.as });
  await call("POST", "/api/rooms/lobby/messages", pip.key, { as: pip.as, body: "what was that?", re: first });
  const heard = await opens(pip, 0);
  const lines = heard.filter((frame) => frame.type === "message").map((frame) => frame.message);
  assert.equal(lines[0].hidden.by, "samwise");
  assert.deepEqual([lines.at(-1).re, lines.at(-1).re_nick], [first, "samwise"]);
});

test("after is a line number, and what the room is told of it comes from the inn", async () => {
  const { sam, pip, says, knock, opens, linesIn } = await innWithALobby();
  const said = await says(sam, "hello");
  for (const notANumber of ["soon", "-1", "1.5", "1e3"]) assert.equal((await knock(pip, notANumber)).status, 400, `after=${notANumber}`);
  const forged = await opens(pip, undefined, { "x-pony-after": "0" });
  assert.deepEqual(forged, [], "a caller's own x-pony-after header is dropped before the room is told anything");
  const fromTheStart = await opens(pip, 0);
  assert.deepEqual(linesIn(fromTheStart), [said]);
  const ahead = await opens(pip, said + 50);
  assert.deepEqual(ahead, [{ type: "catching_up", after: said + 50, last: said }], "a number past the newest line hands over nothing");
});

test("while the room still runs code that cannot catch a socket up, a socket opened with after is refused with 503 and when to try again, and one without after opens", async () => {
  const { sam, pip, says, knock } = await innWithALobby({ Room: RoomOfTheCommitBefore });
  const said = await says(sam, "hello");
  const refused = await knock(pip, said);
  assert.equal(refused.status, 503);
  assert.ok(Number(refused.headers.get("retry-after")) > 0, "it says when to try again");
  assert.match((await refused.json()).error, /open it again shortly/);
  assert.equal((await knock(pip)).status, 101, "without after the socket opens as before");
});
