import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const ROOM = "lobby";
const MESSAGES = `/api/rooms/${ROOM}/messages`;
const ASKED_SECONDS = 1;
const AT_ONCE_MS = 500;

async function anInnWithARoom() {
  const env = makeEnv();
  const call = serverOn(env);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: ROOM })).status, 201);
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const room = env.ROOMS.get(env.ROOMS.idFromName(ROOM));
  const read = room.read.bind(room);
  const askedOfTheRoom = [];
  room.read = (asked) => { askedOfTheRoom.push(asked); return read(asked); };
  const says = (body) => call("POST", MESSAGES, OWNER, { as: max.as, body });
  const tool = async (name, given) => (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: name === "tools/list" ? name : "tools/call", params: { name, arguments: given } })).data.result;
  return { call, max, says, tool, askedOfTheRoom };
}

async function timed(work) {
  const started = Date.now();
  const answer = await work();
  return { answer, took: Date.now() - started };
}

async function loggedWhile(work) {
  const lines = [];
  const kept = console.error;
  console.error = (...words) => lines.push(words.join(" "));
  try {
    return { ...(await work()), lines };
  } finally {
    console.error = kept;
  }
}

test("a read that asks to wait is answered at once when something is new, and leaves no line in the log", async () => {
  const { call, says } = await anInnWithARoom();
  await says("a pint of the best");
  const { answer, took, lines } = await loggedWhile(() => timed(() => call("GET", `${MESSAGES}?after=0&wait=5`, OWNER)));
  assert.deepEqual(answer.data.messages.map((line) => line.body), ["a pint of the best"]);
  assert.ok(took < AT_ONCE_MS, `the read took ${took} ms`);
  assert.deepEqual(lines, []);
});

test("a read that asks to wait with nothing new is answered empty no sooner than the seconds it asked, and a line said meanwhile is in the next read and not in this one", async () => {
  const { call, says, askedOfTheRoom } = await anInnWithARoom();
  const { answer, took, lines } = await loggedWhile(() => timed(async () => {
    const reading = call("GET", `${MESSAGES}?after=0&wait=${ASKED_SECONDS}`, OWNER);
    setTimeout(() => says("said while the reader was kept"), 100);
    return reading;
  }));
  assert.deepEqual([answer.status, answer.data], [200, { messages: [], events: [], last: 0 }], "the answer is what the room held when it was asked");
  assert.ok(took >= ASKED_SECONDS * 1000 - 20, `the read was answered after ${took} ms`);
  assert.equal(askedOfTheRoom.length, 1, "the room was asked once, before the reader was kept, and not again");
  assert.ok(!("wait" in askedOfTheRoom[0]), "the room is not told how long the reader asked to wait");
  assert.deepEqual(lines, [`pony-old-wait ${ROOM} ${ASKED_SECONDS}`], "one line in the log: the mark, the room and the seconds asked, and nothing of the reader");

  const next = await timed(() => call("GET", `${MESSAGES}?after=${answer.data.last}`, OWNER));
  assert.deepEqual(next.answer.data.messages.map((line) => line.body), ["said while the reader was kept"]);
  assert.ok(next.took < AT_ONCE_MS, `the next read took ${next.took} ms`);
});

test("the seconds a reader is kept are never more than 25, and the log line holds nothing of the request", async () => {
  const { call, max } = await anInnWithARoom();
  const kept = globalThis.setTimeout;
  const slept = [];
  globalThis.setTimeout = (done, ms) => { slept.push(ms); return kept(done, 0); };
  try {
    const { lines } = await loggedWhile(async () => ({ answer: await call("GET", `${MESSAGES}?after=0&wait=600&as=${encodeURIComponent(max.as)}&secret=${OWNER}`, OWNER) }));
    assert.deepEqual(slept.filter((ms) => ms >= 1000), [25000]);
    assert.deepEqual(lines, [`pony-old-wait ${ROOM} 25`]);
    for (const [what, secret] of [["the key", OWNER], ["the caller's name", "max"], ["the address", "pony.test"]]) assert.ok(!lines[0].includes(secret), `the log line holds ${what}: ${lines[0]}`);
  } finally {
    globalThis.setTimeout = kept;
  }
});

test("a read that does not ask to wait is answered at once with nothing new, and leaves no line in the log", async () => {
  const { call, askedOfTheRoom } = await anInnWithARoom();
  const { answer, took, lines } = await loggedWhile(() => timed(() => call("GET", `${MESSAGES}?after=0`, OWNER)));
  assert.deepEqual(answer.data, { messages: [], events: [], last: 0 });
  assert.ok(took < AT_ONCE_MS, `the read took ${took} ms`);
  assert.equal(askedOfTheRoom.length, 1);
  assert.deepEqual(lines, []);
});

test("the MCP read tool no longer offers wait, and a caller that still sends it is answered late and not refused", async () => {
  const { tool, says } = await anInnWithARoom();
  const offered = (await tool("tools/list")).tools.find((one) => one.name === "read");
  assert.ok(!("wait" in offered.inputSchema.properties), "the tool's schema still offers wait");
  assert.ok(!/`wait`/.test(offered.description), "the tool's description still names wait");

  const { answer, took, lines } = await loggedWhile(() => timed(() => tool("read", { room: ROOM, after: 0, wait: ASKED_SECONDS })));
  assert.ok(!answer.isError, JSON.stringify(answer));
  assert.match(answer.content[0].text, /\(no new lines\)/);
  assert.ok(took >= ASKED_SECONDS * 1000 - 20, `the tool answered after ${took} ms`);
  assert.deepEqual(lines, [`pony-old-wait ${ROOM} ${ASKED_SECONDS}`]);

  await says("a line for the tool");
  const withNews = await timed(() => tool("read", { room: ROOM, after: 0, wait: 5 }));
  assert.match(withNews.answer.content[0].text, /<@max> a line for the tool/);
  assert.ok(withNews.took < AT_ONCE_MS, `the tool took ${withNews.took} ms`);
});
