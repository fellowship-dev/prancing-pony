import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, ircClient, settle } from "./inn.mjs";

const ROOM = "common-room";
const AT = `/api/rooms/${ROOM}`;
const asRecord = ({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref });

async function hostWithSamOnIrc(of) {
  const env = makeEnv();
  const call = serverOn(env);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: ROOM })).status, 201);
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" + of })).data;
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = ircClient(env);
  const sasl = "AUTHENTICATE " + Buffer.from(`\0sam\0${samKey}`).toString("base64");
  await sam.type("CAP LS 302", "NICK samwise", `USER samwise 0 * :samwise`, "CAP REQ :sasl server-time message-tags echo-message", "AUTHENTICATE PLAIN", sasl, "CAP END", `JOIN #${ROOM}`);
  assert.ok(sam.heard.some((line) => line.includes(` 366 samwise #${ROOM} `)), `samwise joins the room over IRC: ${JSON.stringify(sam.heard)}`);
  const does = async (path, body = {}) => {
    const answered = await call("POST", AT + path, OWNER, { as: max.as, ...body });
    assert.ok(answered.status < 300, `${max.nick} was refused at ${path}: ${JSON.stringify(answered)}`);
    await settle();
    return answered.data;
  };
  const says = (body) => does("/messages", { body });
  const everyRecord = async () => {
    const { messages, events } = (await call("GET", `${AT}/messages?after=0&limit=200`, OWNER)).data;
    return [...messages, ...events].sort((a, b) => a.seq - b.seq).map(asRecord);
  };
  const takesIn = async (records) => {
    const answered = await call("POST", `${AT}/import`, OWNER, { records });
    await settle();
    return answered.data;
  };
  const toldInTheRoom = (mark) => sam.heardSince(mark).filter((line) => line.includes(` PRIVMSG #${ROOM} :`)).map((line) => line.replace(/^@\S+ /, ""));
  return { max, sam, does, says, everyRecord, takesIn, toldInTheRoom };
}

test("lines carried in from another host reach an IRC session joined to that room once each, in the order they were made, and a reaction is not sent as a line", async () => {
  const east = await hostWithSamOnIrc("-east");
  const west = await hostWithSamOnIrc("-west");
  const eastMark = east.sam.heard.length;
  const round = await east.says("a round for the house");
  await east.does("/reactions", { to: round.seq, emoji: "👍", on: true });
  await east.says("mine is a half");
  const saidLive = east.toldInTheRoom(eastMark);
  assert.deepEqual(saidLive.map((line) => line.split(` PRIVMSG #${ROOM} :`)[1]), ["a round for the house", "mine is a half"], "the first host's IRC session is sent each line as it is said, and no line for the reaction");

  const mark = west.sam.heard.length;
  assert.deepEqual(await west.takesIn(await east.everyRecord()), { added: 3, rejected: 0 });

  assert.deepEqual(west.toldInTheRoom(mark), saidLive, "an IRC session on the second host is sent the carried lines as the first host's was sent them when they were said");
});

test("records a host already holds are sent to no IRC session when they are carried in again", async () => {
  const east = await hostWithSamOnIrc("-east");
  const west = await hostWithSamOnIrc("-west");
  await east.says("a round for the house");
  const mark = west.sam.heard.length;
  await west.takesIn(await east.everyRecord());
  assert.equal(west.toldInTheRoom(mark).length, 1, "the line reaches the IRC session the first time it is carried in");

  assert.deepEqual(await west.takesIn(await east.everyRecord()), { added: 0, rejected: 0 });

  assert.equal(west.toldInTheRoom(mark).length, 1, "a second carry of the same records sends nothing more");
});
