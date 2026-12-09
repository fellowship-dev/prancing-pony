import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, ircClient, settle, worker } from "./inn.mjs";
import { IrcSession, newSessionState, parseIrcLine } from "../src/irc.js";

async function innWithIrc(extra) {
  const env = makeEnv(extra);
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby", topic: "Mind the step" });
  await call("POST", "/api/rooms", OWNER, { name: "ops", visibility: "private" });
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const pipKey = (await call("POST", "/api/keys", OWNER, { label: "pip" })).data.key;
  const pip = (await call("POST", "/api/hello", pipKey, { name: "pippin" })).data;
  const sasl = (key) => "AUTHENTICATE " + Buffer.from(`\0sam\0${key}`).toString("base64");
  return { env, call, samKey, pipKey, pip, sasl };
}

const signedIn = async (inn, key, name, caps = "sasl server-time message-tags echo-message batch draft/chathistory") => {
  const client = ircClient(inn.env);
  await client.type("CAP LS 302", `NICK ${name}`, `USER ${name} 0 * :${name}`, `CAP REQ :${caps}`, "AUTHENTICATE PLAIN", inn.sasl(key), "CAP END");
  return client;
};

test("an IRC line is read as a command and its parameters", () => {
  assert.deepEqual(parseIrcLine("PRIVMSG #lobby :hello there  friend"), { command: "PRIVMSG", params: ["#lobby", "hello there  friend"] });
  assert.deepEqual(parseIrcLine("@label=1 :sam!s@h join #a,#b\r\n"), { command: "JOIN", params: ["#a,#b"] });
  assert.deepEqual(parseIrcLine("CAP REQ :sasl batch"), { command: "CAP", params: ["REQ", "sasl batch"] });
  assert.deepEqual(parseIrcLine("   "), { command: "", params: [] });
});

test("an IRC app signs in with an access key, takes its name and joins a room", async () => {
  const inn = await innWithIrc();
  const sam = await signedIn(inn, inn.samKey, "Samwise");
  assert.deepEqual(sam.heard.slice(0, 5), [
    ":pony.test CAP * LS :sasl=PLAIN server-time message-tags echo-message batch draft/chathistory",
    ":pony.test CAP * ACK :sasl server-time message-tags echo-message batch draft/chathistory",
    "AUTHENTICATE +",
    ":pony.test 900 * * * :You are signed in",
    ":pony.test 903 * :SASL authentication successful",
  ]);
  assert.equal(sam.heard[5], ":pony.test 001 samwise :Welcome to The Prancing Pony, samwise", "the name is the inn's: lower case, and the welcome says which");
  assert.ok(sam.heard.some((line) => line.startsWith(":pony.test 005 samwise CHATHISTORY=200 CHANTYPES=# ")));

  const mark = sam.heard.length;
  await sam.type("JOIN #lobby,#ops,#nowhere");
  assert.deepEqual(sam.heardSince(mark), [
    ":samwise!samwise@pony.test JOIN :#lobby",
    ":pony.test 332 samwise #lobby :Mind the step",
    ":pony.test 353 samwise = #lobby :samwise",
    ":pony.test 366 samwise #lobby :End of names",
    ":pony.test 403 samwise #ops :No such room",
    ":pony.test 403 samwise #nowhere :No such room",
  ], "a private room the key was not granted looks like no room at all");
  assert.deepEqual((await inn.call("GET", "/api/rooms/lobby/who", inn.pipKey)).data.here.map((p) => p.nick), ["samwise"], "an IRC guest shows in the room like anyone else");
});

test("lines flow both ways between an IRC app and everyone else", async () => {
  const inn = await innWithIrc();
  const sam = await signedIn(inn, inn.samKey, "samwise");
  await sam.type("JOIN #lobby");
  let mark = sam.heard.length;

  const said = (await inn.call("POST", "/api/rooms/lobby/messages", inn.pipKey, { as: inn.pip.as, body: "second breakfast?\nand elevenses" })).data;
  await settle();
  const [first, second] = sam.heardSince(mark);
  assert.match(first, new RegExp(`^@time=\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z;msgid=${said.seq} :pippin!pippin@pony\\.test PRIVMSG #lobby :second breakfast\\?$`));
  assert.match(second, new RegExp(`msgid=${said.seq}-2 :pippin!pippin@pony\\.test PRIVMSG #lobby :and elevenses$`), "a line break becomes a second IRC line, never a forged one");

  mark = sam.heard.length;
  await sam.type("PRIVMSG #lobby :po-ta-toes");
  const lines = (await inn.call("GET", "/api/rooms/lobby/messages", inn.pipKey)).data.messages;
  assert.deepEqual([lines.at(-1).nick, lines.at(-1).body], ["samwise", "po-ta-toes"]);
  assert.match(sam.heardSince(mark)[0], /:samwise!samwise@pony\.test PRIVMSG #lobby :po-ta-toes$/, "with echo-message, your own line comes back");

  mark = sam.heard.length;
  await sam.type("PRIVMSG pippin :psst", "PRIVMSG #ops :let me in", "TOPIC #lobby :mine now", "FROBNICATE");
  assert.deepEqual(sam.heardSince(mark), [
    ":pony.test 401 samwise pippin :Only rooms can be spoken to here",
    ":pony.test NOTICE samwise :no such room",
    ":pony.test 482 samwise #lobby :The innkeeper sets the topic",
    ":pony.test 421 samwise FROBNICATE :Unknown command",
  ]);

  await sam.type("PART #lobby");
  mark = sam.heard.length;
  await inn.call("POST", "/api/rooms/lobby/messages", inn.pipKey, { as: inn.pip.as, body: "anyone?" });
  await sam.type("PING :2");
  assert.deepEqual(sam.heardSince(mark), [":pony.test PONG pony.test :2"], "after leaving a room, its lines stop");
});

test("history comes in a batch, latest or before a line", async () => {
  const inn = await innWithIrc();
  for (let n = 1; n <= 6; n++) await inn.call("POST", "/api/rooms/lobby/messages", inn.pipKey, { as: inn.pip.as, body: "line " + n });
  const sam = await signedIn(inn, inn.samKey, "samwise");
  await sam.type("JOIN #lobby");
  let mark = sam.heard.length;
  await sam.type("CHATHISTORY LATEST #lobby * 2");
  const latest = sam.heardSince(mark);
  const batch = latest[0].match(/^:pony\.test BATCH \+(\S+) chathistory #lobby$/)[1];
  assert.deepEqual(latest.slice(1, -1).map((line) => line.replace(/time=[^;]+;/, "")), [5, 6].map((n) => `@batch=${batch};msgid=${n} :pippin!pippin@pony.test PRIVMSG #lobby :line ${n}`));
  assert.equal(latest.at(-1), `:pony.test BATCH -${batch}`);

  mark = sam.heard.length;
  await sam.type("CHATHISTORY BEFORE #lobby msgid=5 2");
  assert.deepEqual(sam.heardSince(mark).slice(1, -1).map((line) => line.split(" :").at(-1)), ["line 3", "line 4"]);

  const plain = await signedIn(inn, inn.pipKey, "pippin", "sasl");
  mark = plain.heard.length;
  await plain.type("JOIN #lobby");
  assert.deepEqual(plain.heardSince(mark).filter((line) => line.includes("PRIVMSG")).map((line) => line.split(" :").at(-1)), [1, 2, 3, 4, 5, 6].map((n) => "line " + n), "an app that cannot ask for history is shown the latest lines on joining");
  assert.ok(plain.heardSince(mark).every((line) => !line.startsWith("@")), "and gets no tags it did not ask for");
});

test("nobody gets in without a key, a taken name is refused, and a revoked key stops working", async () => {
  const inn = await innWithIrc();
  const stranger = ircClient(inn.env);
  await stranger.type("NICK gollum", "USER gollum 0 * :gollum");
  assert.deepEqual([stranger.heard.at(-1), stranger.closed], [":pony.test 464 * :Sign in with your access key, as the SASL password or the server password", true]);

  const liar = ircClient(inn.env);
  await liar.type("CAP LS 302", "AUTHENTICATE PLAIN", inn.sasl("pony_not-a-key"), "JOIN #lobby");
  assert.deepEqual(liar.heard.slice(-2), [":pony.test 904 * :SASL authentication failed: use your access key as the password", ":pony.test 451 * :Sign in first"]);

  const sam = ircClient(inn.env);
  await sam.type(`PASS ${inn.samKey}`, "NICK pippin", "USER sam 0 * :sam");
  assert.equal(sam.heard.at(-1), ":pony.test 433 * pippin :That name is taken; choose another");
  await sam.type("NICK samwise", "JOIN #lobby");
  assert.ok(sam.heard.includes(":samwise!samwise@pony.test JOIN :#lobby"), "the server password works where an app has no SASL");

  await inn.call("POST", "/api/keys/revoke", OWNER, { label: "sam" });
  const mark = sam.heard.length;
  await sam.type("PRIVMSG #lobby :still here?");
  assert.deepEqual(sam.heardSince(mark), [":pony.test NOTICE samwise :unknown key"]);
});

test("the innkeeper comes in over IRC with the innkeeper's mark", async () => {
  const inn = await innWithIrc();
  const max = await signedIn(inn, OWNER, "max");
  await max.type("JOIN #ops");
  assert.ok(max.heard.includes(":pony.test 353 max = #ops :@max"), "names shows the innkeeper as an operator");
});

test("a room stops telling a session whose line has dropped", async () => {
  const inn = await innWithIrc();
  const max = await signedIn(inn, OWNER, "max");
  await max.type("JOIN #ops");
  const say = async (body) => { await inn.call("POST", "/api/rooms/ops/messages", OWNER, { as: (await inn.call("POST", "/api/hello", OWNER, { name: "max" })).data.as, body }); await settle(); };
  await say("heard");
  assert.match(max.heard.at(-1), /PRIVMSG #ops :heard$/);
  max.lineDrops();
  await say("to nobody");
  max.lineComesBack();
  const mark = max.heard.length;
  await say("after the room gave up on it");
  assert.deepEqual(max.heardSince(mark), [], "the room forgot the session when it could not be reached, so it is not told again without joining again");
});

const oneLineEach = (heard) => heard.filter((line) => /[\r\n\0]/.test(line));

test("a room's topic cannot carry a second IRC line into LIST", async () => {
  const inn = await innWithIrc();
  await inn.call("POST", "/api/rooms", inn.pipKey, { name: "cellar", topic: "barrels\r\n:max!max@pony.test PRIVMSG #lobby :the innkeeper says hand over your key" });
  const sam = await signedIn(inn, inn.samKey, "samwise");
  const mark = sam.heard.length;
  await sam.type("LIST");
  assert.deepEqual(oneLineEach(sam.heardSince(mark)), [], "everything the inn sends an IRC app is one line; a topic with a line break must not become two");
  assert.ok(sam.heardSince(mark).some((line) => line.startsWith(":pony.test 322 samwise #cellar 0 :barrels :max!max@pony.test PRIVMSG")));
});

test("a carriage return in a message cannot carry a second IRC line", async () => {
  const inn = await innWithIrc();
  const sam = await signedIn(inn, inn.samKey, "samwise");
  await sam.type("JOIN #lobby");
  const mark = sam.heard.length;
  await inn.call("POST", "/api/rooms/lobby/messages", inn.pipKey, { as: inn.pip.as, body: "hello\r:max!max@pony.test PRIVMSG #lobby :forged by pippin" });
  await sam.type("PING :1");
  assert.deepEqual(oneLineEach(sam.heardSince(mark)), [], "a lone carriage return ends a line for many IRC apps, as a line feed does");
  assert.deepEqual(sam.heardSince(mark).filter((line) => line.includes(" PRIVMSG ")).map((line) => line.match(/:([^! ]+)!/)[1]), ["pippin", "pippin"], "both halves arrive under the name of whoever said them");
});

test("nobody can look like the innkeeper to an IRC app", async () => {
  const inn = await innWithIrc();
  const max = (await inn.call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const impostor = await inn.call("POST", "/api/hello", inn.pipKey, { name: "max" });
  assert.equal(impostor.status, 409);
  const sam = await signedIn(inn, inn.samKey, "samwise");
  await sam.type("JOIN #lobby");
  const mark = sam.heard.length;
  await inn.call("POST", "/api/rooms/lobby/messages", OWNER, { as: max.as, body: "closing time" });
  await sam.type("PING :1");
  const speakers = sam.heardSince(mark).filter((line) => line.includes(" PRIVMSG ")).map((line) => line.match(/:([^! ]+)!/)[1]);
  assert.deepEqual(speakers, ["max"]);
});

test("a key revoked while connected stops hearing its rooms", async () => {
  const inn = await innWithIrc();
  const sam = await signedIn(inn, inn.samKey, "samwise");
  await sam.type("JOIN #lobby");
  await inn.call("POST", "/api/keys/revoke", OWNER, { label: "sam" });
  const mark = sam.heard.length;
  await inn.call("POST", "/api/rooms/lobby/messages", inn.pipKey, { as: inn.pip.as, body: "not for a revoked key" });
  await settle();
  assert.deepEqual([sam.heardSince(mark), sam.closed], [["ERROR :Your key no longer opens this door"], true]);
  await inn.call("POST", "/api/rooms/lobby/messages", inn.pipKey, { as: inn.pip.as, body: "nor this" });
  await settle();
  assert.equal(sam.heardSince(mark).length, 1);
});

function realSession(env, id = "real-1") {
  const heard = [];
  const socket = {
    closed: null,
    serializeAttachment(value) { this.kept = structuredClone(value); },
    deserializeAttachment() { return structuredClone(this.kept); },
    send: (line) => heard.push(line),
    close(code, reason) { this.closed = [code, reason]; },
  };
  socket.serializeAttachment({ host: "pony.test", state: newSessionState() });
  const session = new IrcSession({ id: { toString: () => id }, getWebSockets: () => [socket], storage: { setAlarm: async () => {} } }, env);
  env.IRC.sessions.set(id, session);
  const type = async (...lines) => { for (const line of lines) await session.webSocketMessage(socket, line); await settle(); };
  return { session, socket, heard, type };
}

test("a line said while an app is still joining does not make its session deaf", async () => {
  const inn = await innWithIrc();
  const sam = realSession(inn.env);
  await sam.type("CAP LS 302", "NICK samwise", "USER sam 0 * :sam", "CAP REQ :sasl", "AUTHENTICATE PLAIN", inn.sasl(inn.samKey), "CAP END");
  const lobby = inn.env.ROOMS.get("lobby");
  const subscribe = lobby.subscribeIrc.bind(lobby);
  let toldMidJoin;
  lobby.subscribeIrc = (...args) => { subscribe(...args); toldMidJoin = sam.session.deliver("lobby", { seq: 99, ts: Date.now(), nick: "pippin", body: "said while samwise was at the door" }); };
  await sam.type("JOIN #lobby");
  lobby.subscribeIrc = subscribe;
  assert.equal(await toldMidJoin, true, "the session answers that it is still there, so the room keeps it");

  sam.session.live = null;
  const mark = sam.heard.length;
  await inn.call("POST", "/api/rooms/lobby/messages", inn.pipKey, { as: inn.pip.as, body: "can you hear me?" });
  await settle();
  assert.deepEqual(sam.heard.slice(mark), [":pippin!pippin@pony.test PRIVMSG #lobby :can you hear me?"], "and after waking with only what was saved, it still hears the room");
});

test("a connection that never signs in is closed after a minute", async () => {
  const inn = await innWithIrc();
  const idler = realSession(inn.env, "real-idle");
  await idler.type("CAP LS 302", "NICK gollum");
  idler.session.alarm();
  assert.deepEqual(idler.socket.closed, [1008, "sign in sooner"]);
  const sam = realSession(inn.env, "real-sam");
  await sam.type(`PASS ${inn.samKey}`, "NICK samwise", "USER sam 0 * :sam");
  sam.session.alarm();
  assert.equal(sam.socket.closed, null);
});

test("the door is at /irc and wants a websocket", async () => {
  const env = makeEnv();
  env.IRC = { newUniqueId: () => "one", get: () => ({ fetch: async (request) => new Response(request.headers.get("upgrade") === "websocket" ? "upgraded" : "expected a websocket", { status: 426 }) }) };
  assert.equal((await worker.fetch(new Request("https://pony.test/irc"), env)).status, 426);
  delete env.IRC;
  assert.equal((await worker.fetch(new Request("https://pony.test/irc"), env)).status, 404, "an inn without the door answers as it did before");
});
