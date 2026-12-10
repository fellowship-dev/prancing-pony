import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";

const ROOM = "cellar-of-barliman";
const BODY = "the words only the room should hold";

class StoreFault extends Error {
  constructor(message) {
    super(message);
    this.name = "StoreFault";
  }
}

async function innWhoseStoreFails(message) {
  const env = makeEnv();
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: ROOM });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const room = env.ROOMS.get(env.ROOMS.idFromName(ROOM));
  const store = room.store.bind(room);
  const breakIt = () => { room.store = () => { throw new StoreFault(message); }; };
  const mendIt = () => { room.store = store; };
  return { call, max, breakIt, mendIt };
}

async function loggedWhile(work) {
  const lines = [];
  const kept = console.error;
  console.error = (...words) => lines.push(words.join(" "));
  try {
    const answer = await work();
    await settle();
    return { answer, lines };
  } finally {
    console.error = kept;
  }
}

const holdsNothingOfTheRequest = (line) => {
  for (const [what, secret] of [["the key", OWNER], ["the room's name", ROOM], ["the body", BODY], ["the caller's name", "max"], ["the address", "pony.test"], ["a stack", "\n"], ["a stack", "    at "]]) {
    assert.ok(!line.includes(secret), `the log line holds ${what}: ${line}`);
  }
};

test("a 500 at an HTTP door leaves one line in the log, and nothing of the request", async () => {
  const long = "the disk said no " + "z".repeat(400);
  const { call, max, breakIt } = await innWhoseStoreFails(long);
  breakIt();
  const { answer, lines } = await loggedWhile(() => call("POST", `/api/rooms/${ROOM}/messages?secret=${OWNER}`, OWNER, { as: max.as, body: BODY }));
  assert.deepEqual([answer.status, answer.data], [500, { error: "server error" }]);
  assert.equal(lines.length, 1, "one fault, one line");
  const [line] = lines;
  assert.equal(line, "pony-fault POST /api/rooms/:room/messages StoreFault " + long.slice(0, 300), "the mark, the method, the door's pattern, the error's name and its message cut to 300");
  holdsNothingOfTheRequest(line);
});

test("a fault whose message runs over several lines is logged on one", async () => {
  const { call, max, breakIt } = await innWhoseStoreFails("first\n    at second\r\nthird");
  breakIt();
  const { lines } = await loggedWhile(() => call("POST", `/api/rooms/${ROOM}/messages`, OWNER, { as: max.as, body: BODY }));
  assert.deepEqual(lines, ["pony-fault POST /api/rooms/:room/messages StoreFault first at second third"]);
});

test("a fault behind the MCP door leaves the same one line, naming the tool", async () => {
  const { call, max, breakIt } = await innWhoseStoreFails("the disk said no");
  breakIt();
  const { answer, lines } = await loggedWhile(() => call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "say", arguments: { room: ROOM, as: max.as, body: BODY } } }));
  assert.deepEqual(answer.data.result, { content: [{ type: "text", text: "server error" }], isError: true });
  assert.deepEqual(lines, ["pony-fault POST /mcp say StoreFault the disk said no"]);
  holdsNothingOfTheRequest(lines[0]);
});

test("a refusal the inn meant logs nothing", async () => {
  const { call, max, mendIt } = await innWhoseStoreFails("never thrown");
  mendIt();
  const { answer, lines } = await loggedWhile(async () => [
    (await call("GET", "/api/no-such-door", OWNER)).status,
    (await call("GET", "/api/rooms/no-such-room/messages", OWNER)).status,
    (await call("POST", "/api/rooms", OWNER, { name: ROOM })).status,
    (await call("POST", "/api/hello", null, { name: "nobody" })).status,
    (await call("POST", `/api/rooms/${ROOM}/messages`, OWNER, { as: max.as, body: BODY })).status,
    (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "say", arguments: { room: "no-such-room", as: max.as, body: BODY } } })).data.result.isError,
  ]);
  assert.deepEqual(answer, [404, 404, 409, 401, 201, true]);
  assert.deepEqual(lines, []);
});
