import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, socketInto, settle } from "./inn.mjs";
import { sha256 } from "../src/chat.ts";

const ROOM = "common-room";
const AT = `/api/rooms/${ROOM}`;
const asRecord = ({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref });

async function hostWithSomeoneListening(of) {
  const env = makeEnv();
  const call = serverOn(env);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: ROOM })).status, 201);
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" + of })).data;
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = (await call("POST", "/api/hello", samKey, { name: "samwise" + of })).data;
  const heard = [];
  socketInto(env, ROOM, sam.nick, (text) => heard.push(JSON.parse(text)), await sha256(samKey));
  const does = async (path, body = {}) => {
    const answered = await call("POST", AT + path, OWNER, { as: max.as, ...body });
    assert.ok(answered.status < 300, `${max.nick} was refused at ${path}: ${JSON.stringify(answered)}`);
    await settle();
    return answered.data;
  };
  const says = (body, more = {}) => does("/messages", { body, ...more });
  const reads = async (query = "") => (await call("GET", `${AT}/messages${query}`, OWNER)).data;
  const everyRecord = async () => {
    const { messages, events } = await reads("?after=0&limit=200");
    return [...messages, ...events].sort((a, b) => a.seq - b.seq).map(asRecord);
  };
  const takesIn = async (records) => {
    const answered = await call("POST", `${AT}/import`, OWNER, { records });
    await settle();
    return answered.data;
  };
  return { call, max, sam, heard, does, says, reads, everyRecord, takesIn };
}

test("a line, a reply, a reaction and a contract step carried in from another host reach a socket open in that room as they would had they been said here", async () => {
  const east = await hostWithSomeoneListening("-east");
  const west = await hostWithSomeoneListening("-west");
  const round = await east.says("a round for the house");
  await east.says("mine is a half", { re: round.seq });
  await east.does("/reactions", { to: round.seq, emoji: "👍", on: true });
  await east.does("/contracts", { title: "Mend the stable door" });
  await east.does("/reactions", { to: round.seq, emoji: "👍", on: false });
  assert.deepEqual(east.heard.map((frame) => frame.type), ["message", "message", "reaction", "message", "reaction"], "the first host's own socket hears each of these as it happens");

  assert.deepEqual(await west.takesIn(await east.everyRecord()), { added: 5, rejected: 0 });

  assert.deepEqual(west.heard, east.heard, "someone with the room open on the second host is sent nothing, or something else, for what was carried in, and sees it only after a reload");
  const reloaded = (await west.reads()).messages;
  assert.deepEqual(west.heard.filter((frame) => frame.type === "message").map((frame) => frame.message), reloaded, "the lines the socket sent are the lines a reload shows");
});

test("a line carried in together with its hiding reaches an open socket hidden, as a reload shows it", async () => {
  const east = await hostWithSomeoneListening("-east");
  const west = await hostWithSomeoneListening("-west");
  const slip = await east.says("the key is under the mat");
  await east.does(`/messages/${slip.seq}/hide`);

  assert.deepEqual(await west.takesIn(await east.everyRecord()), { added: 2, rejected: 0 });

  const reloaded = (await west.reads()).messages;
  assert.ok(reloaded[0].hidden, "a reload on the second host shows the line as hidden");
  assert.deepEqual(west.heard.map((frame) => frame.message), reloaded, "the socket sent the line and its hiding as a reload shows them");
});

test("records a host already holds are sent to no socket when they are carried in again", async () => {
  const east = await hostWithSomeoneListening("-east");
  const west = await hostWithSomeoneListening("-west");
  const round = await east.says("a round for the house");
  await east.does("/reactions", { to: round.seq, emoji: "👍", on: true });
  await west.takesIn(await east.everyRecord());
  const heardOnce = west.heard.length;
  assert.equal(heardOnce, 2, "the line and the reaction reach the socket the first time they are carried in");

  assert.deepEqual(await west.takesIn(await east.everyRecord()), { added: 0, rejected: 0 });

  assert.equal(west.heard.length, heardOnce, "a second carry of the same records sends nothing more");
});

test("a waiting read returns when a line is carried in, and again when a reaction to it is", async () => {
  const east = await hostWithSomeoneListening("-east");
  const west = await hostWithSomeoneListening("-west");
  const round = await east.says("a round for the house");
  const [line] = await east.everyRecord();

  const started = Date.now();
  const waiting = west.reads("?after=0&wait=5");
  setTimeout(() => west.takesIn([line]), 100);
  const first = await waiting;
  assert.deepEqual(first.messages.map((message) => message.body), ["a round for the house"], "the waiting read is given the carried line");

  await east.does("/reactions", { to: round.seq, emoji: "👍", on: true });
  const [, reaction] = await east.everyRecord();
  const waitingAgain = west.reads(`?after=${first.last}&wait=5`);
  setTimeout(() => west.takesIn([reaction]), 100);
  const second = await waitingAgain;
  assert.deepEqual(second.events.map(({ to, emoji, nick, on }) => ({ to, emoji, nick, on })), [{ to: first.messages[0].seq, emoji: "👍", nick: east.max.nick, on: true }], "the waiting read is given the carried reaction");
  assert.ok(Date.now() - started < 4000, "neither read waited out its time");
});
