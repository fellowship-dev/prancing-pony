import test from "node:test";
import assert from "node:assert/strict";
import { ANSWERS, HOLDER, KEY_HASH, NICK, keptWithTheSocket, socketTheRoomIsTold, toldToTheRoom } from "../src/room-socket.ts";

const SAMWISE = { room: "ops", nick: "samwise", keyHash: "ab".repeat(32), answers: "pony.v1", limiter: "samwise", perMinute: 30, keyLimiter: "key:sam", keyPerMinute: 120, after: null };
const knock = (more = {}) => new Headers({ upgrade: "websocket", "sec-websocket-protocol": "pony.v1, pony.key.pony_secret", ...more });
const asTheRoomHearsIt = (headers) => socketTheRoomIsTold(new Request("https://room/ws", { headers }));

test("what the door tells a room about a socket is what the room reads, field for field", () => {
  assert.deepEqual(asTheRoomHearsIt(toldToTheRoom(knock(), SAMWISE)), SAMWISE);
  assert.deepEqual(asTheRoomHearsIt(toldToTheRoom(knock(), { ...SAMWISE, after: "41" })), { ...SAMWISE, after: "41" }, "and the line to catch up from, when the socket asks for one");
});

test("every header between the door and a room or a watch keeps the name older code reads it by", () => {
  const told = toldToTheRoom(knock(), { ...SAMWISE, after: "41" });
  const byItsName = (name) => [name, told.get(name)];
  assert.deepEqual(
    ["x-pony-room", "x-pony-nick", "x-pony-key-hash", "x-pony-answers-protocol", "x-pony-limiter", "x-pony-rate", "x-pony-key-limiter", "x-pony-key-rate", "x-pony-after"].map(byItsName),
    [["x-pony-room", "ops"], ["x-pony-nick", "samwise"], ["x-pony-key-hash", SAMWISE.keyHash], ["x-pony-answers-protocol", "pony.v1"], ["x-pony-limiter", "samwise"], ["x-pony-rate", "30"], ["x-pony-key-limiter", "key:sam"], ["x-pony-key-rate", "120"], ["x-pony-after", "41"]],
    "a room of the code before this deploy reads these names, so a renamed one would leave it with no limit for a key or no name at all",
  );
  assert.deepEqual([...told.keys()].filter((name) => name.startsWith("x-pony-")).sort(), ["x-pony-after", "x-pony-answers-protocol", "x-pony-key-hash", "x-pony-key-limiter", "x-pony-key-rate", "x-pony-limiter", "x-pony-nick", "x-pony-rate", "x-pony-room"], "and the door sets no other");
  assert.deepEqual([NICK, HOLDER, KEY_HASH, ANSWERS], ["x-pony-nick", "x-pony-holder", "x-pony-key-hash", "x-pony-answers-protocol"], "the watch is told its four under the same names as before");
  const olderDoor = { upgrade: "websocket", "x-pony-room": "ops", "x-pony-nick": "samwise", "x-pony-key-hash": SAMWISE.keyHash, "x-pony-answers-protocol": "pony.v1", "x-pony-limiter": "samwise", "x-pony-rate": "30", "x-pony-key-limiter": "key:sam", "x-pony-key-rate": "120", "x-pony-after": "41" };
  assert.deepEqual(asTheRoomHearsIt(olderDoor), { ...SAMWISE, after: "41" }, "and a room of this code reads what a door of the code before it wrote");
});

test("the room is never handed the key, and never what a caller wrote in the door's own headers", () => {
  const forged = knock({ "x-pony-nick": "@max", "x-pony-room": "vault", "x-pony-key-hash": "00", "x-pony-limiter": "nobody", "x-pony-rate": "100000", "x-pony-key-limiter": "", "x-pony-key-rate": "0", "x-pony-after": "0", "x-pony-answers-protocol": "other" });
  const told = toldToTheRoom(forged, SAMWISE);
  assert.equal(told.get("sec-websocket-protocol"), null, "the header the key rode in is dropped");
  assert.equal(told.get("x-pony-after"), null, "a caller's own after is dropped when the door asks for none");
  assert.deepEqual(asTheRoomHearsIt(told), SAMWISE);
  assert.equal(forged.get("x-pony-nick"), "@max", "the knock's own headers are left as they came");
});

test("a guest's socket carries no key and is held to its address, as the door says", () => {
  const guest = { ...SAMWISE, nick: "quiet-otter", keyHash: "", limiter: "ip:203.0.113.7", perMinute: 10, keyLimiter: "", keyPerMinute: 0 };
  assert.deepEqual(asTheRoomHearsIt(toldToTheRoom(knock(), guest)), guest);
});

test("a room told no rates holds a name to 30 lines a minute and a key to none", () => {
  assert.deepEqual(asTheRoomHearsIt({ upgrade: "websocket", "x-pony-nick": "samwise" }), { room: null, nick: "samwise", keyHash: null, answers: null, after: null, limiter: "samwise", perMinute: 30, keyLimiter: "", keyPerMinute: 0 });
});

test("a knock that is no websocket, or that names nobody, is no socket to the room", () => {
  assert.equal(asTheRoomHearsIt({ "x-pony-nick": "samwise" }), null);
  assert.equal(asTheRoomHearsIt({ upgrade: "websocket" }), null);
});

test("the room keeps with a socket who holds it and its rates, and how far it was caught up only when it asked", () => {
  const { answers, after, ...kept } = SAMWISE;
  assert.deepEqual(keptWithTheSocket(asTheRoomHearsIt(toldToTheRoom(knock(), SAMWISE)), 57), kept);
  assert.deepEqual(keptWithTheSocket(asTheRoomHearsIt(toldToTheRoom(knock(), { ...SAMWISE, after: "41" })), 57), { ...kept, caughtUpTo: 57 });
});
