import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const ARCHIVED = "this room is archived: it takes no new lines until a moderator or the innkeeper brings it back; it can still be read";
const CLOSED = "this room has closed: its work is finished or its time is up; it can still be read";
const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

async function anInn(extra = {}) {
  const call = serverOn(makeEnv(extra));
  await call("POST", "/api/rooms", OWNER, { name: "lobby", topic: "by the fire" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, label, ...me };
  };
  const at = (who, room, path, body = {}) => call("POST", `/api/rooms/${room}${path}`, who.key, { as: who.as, ...body });
  const bodies = async (room) => (await call("GET", `/api/rooms/${room}/messages?limit=200`, OWNER)).data.messages.map((line) => line.body);
  const signedLines = async (room, said) => (await call("GET", `/api/rooms/${room}/messages?limit=200`, OWNER)).data.messages
    .filter((line) => said.includes(line.body)).map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const refused = async (answered, status, words, what) => assert.deepEqual([(await answered).status, (await answered).data.error], [status, words], what);
  return { call, seat, at, bodies, signedLines, refused, max, nob: await seat("nob", "nob", ["moderator"]), sam: await seat("sam", "samwise") };
}

test("records are carried into an archived room or a closed one by the innkeeper alone: any other key is refused with the room's own words, and still carries into an open room", async () => {
  const here = await anInn();
  await here.call("POST", "/api/rooms", OWNER, HUNT);
  for (const room of ["lobby", "hunt"]) {
    for (const body of ["the first word", "the last word"]) assert.equal((await here.at(here.max, room, "/messages", { body })).status, 201);
  }
  const [first, last] = await here.signedLines("lobby", ["the first word", "the last word"]);
  const [huntFirst, huntLast] = await here.signedLines("hunt", ["the first word", "the last word"]);

  const there = await anInn();
  const carry = (who, room, records) => there.call("POST", `/api/rooms/${room}/import`, who.key, { records });
  const taken = async (answered, what) => assert.deepEqual([(await answered).status, (await answered).data], [200, { added: 1, rejected: 0 }], what);
  await taken(carry(there.sam, "lobby", [first]), "a key that reads an open room carries a record into it");

  assert.equal((await there.at(there.nob, "lobby", "/archive")).status, 200);
  await there.refused(carry(there.sam, "lobby", [last]), 409, ARCHIVED, "a key with no tag carries nothing into an archived room");
  await there.refused(carry(there.nob, "lobby", [last]), 409, ARCHIVED, "nor does the moderator who archived it");
  assert.deepEqual((await there.bodies("lobby")).includes("the last word"), false, "the refused record is not in the room");
  await taken(carry(there.max, "lobby", [last]), "the innkeeper still carries the last records of an archived room");
  assert.deepEqual((await there.bodies("lobby")).includes("the last word"), true);

  await there.call("POST", "/api/rooms", OWNER, HUNT);
  await taken(carry(there.sam, "hunt", [huntFirst]), "a bounded room that is still open is carried into like any other");
  assert.equal((await there.call("POST", "/api/rooms/hunt/close", OWNER, {})).status, 200);
  await there.refused(carry(there.sam, "hunt", [huntLast]), 409, CLOSED, "a key that is not the innkeeper's carries nothing into a closed room");
  assert.deepEqual((await there.bodies("hunt")).includes("the last word"), false, "the refused record is not in the closed room");
  await taken(carry(there.max, "hunt", [huntLast]), "the innkeeper still carries the last records of a room that closed");
});

test("how work is taken in an archived room is changed by nobody, the innkeeper included, until the room is brought back", async () => {
  const { call, at, refused, max, nob, sam } = await anInn();
  await call("POST", "/api/rooms", sam.key, HUNT);
  const setTaking = (who, room, asked) => call("POST", `/api/rooms/${room}/taking`, who.key, asked);
  const taking = async (room) => (await call("GET", `/api/rooms/${room}/taking`, sam.key)).data;
  assert.equal((await setTaking(nob, "lobby", { one_taker: true, claim_minutes: 30 })).status, 200);

  for (const room of ["lobby", "hunt"]) assert.equal((await at(nob, room, "/archive")).status, 200);
  await refused(setTaking(nob, "lobby", { one_taker: false }), 409, ARCHIVED, "a moderator");
  await refused(setTaking(max, "lobby", { one_taker: false }), 409, ARCHIVED, "the innkeeper");
  await refused(setTaking(sam, "hunt", { one_taker: true }), 409, ARCHIVED, "whoever opened a bounded room");
  assert.deepEqual([await taking("lobby"), await taking("hunt")], [{ room: "lobby", one_taker: true, claim_minutes: 30, may_change: false }, { room: "hunt", one_taker: false, claim_minutes: 0, may_change: false }], "the setting stands as it stood and is still read");

  assert.equal((await at(nob, "lobby", "/unarchive")).status, 200);
  assert.deepEqual((await setTaking(max, "lobby", { one_taker: false })).data, { room: "lobby", one_taker: false, claim_minutes: 0 }, "brought back, the room's setting is changed again");
});

test("an archived bounded room brings no new invitation and lets nobody in on one made before, until it is brought back", async () => {
  const { call, at, refused, nob, sam } = await anInn({ ROOM_INVITES: "true" });
  await call("POST", "/api/rooms", sam.key, HUNT);
  const invite = () => call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc", uses: 1 });
  const redeem = (code) => call("POST", "/api/invites/redeem", null, { code });
  const { code } = (await invite()).data;
  assert.match(code, /^[0-9a-f]{32}$/);

  assert.equal((await at(nob, "hunt", "/archive")).status, 200);
  await refused(invite(), 409, ARCHIVED, "whoever opened the room makes no invitation to it while it is archived");
  await refused(redeem(code), 409, ARCHIVED, "an invitation made before it was archived gives no key while it is");

  assert.equal((await at(nob, "hunt", "/unarchive")).status, 200);
  const orc = (await redeem(code)).data;
  assert.deepEqual([orc.only, orc.nick], ["hunt", "orc-1"], "brought back, the same invitation still has its one use");
  assert.match((await invite()).data.code, /^[0-9a-f]{32}$/, "and the opener makes another");
});
