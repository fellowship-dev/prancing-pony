import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const DAY = 24 * 60 * 60 * 1000;
const LONG_AGO = Date.now() - 400 * DAY;
const at = (minutes) => LONG_AGO + minutes * 60000;

const TEAM = [
  { key: "C1:1", ts: at(0), nick: "cleo", body: "Thanks for coming, everyone" },
  { key: "C1:2", ts: at(1), nick: "ana", body: "I will take it", reactions: { "👍": ["ben", "dora"], ":shipit-pony:": ["fay"] } },
  { key: "C1:3", ts: at(2), nick: "ben", body: "Not without me, ana", re: "C1:2" },
  { key: "C1:4", ts: at(3), nick: "ci-bot", body: "build 42 passed" },
];

async function anInnThatTakesOldLines(settings = { IMPORT: "true" }) {
  const call = makeServer(settings);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "team" })).status, 201);
  const bring = (lines, more = {}) => call("POST", "/api/rooms/team/old-lines", OWNER, { source: "slack", lines, ...more });
  const read = async () => (await call("GET", "/api/rooms/team/messages", OWNER)).data.messages;
  const keyFor = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  return { call, bring, read, keyFor };
}

test("an inn takes no old lines until its host sets IMPORT to true", async () => {
  const { bring, read } = await anInnThatTakesOldLines({});
  const refused = await bring(TEAM);
  assert.equal(refused.status, 404);
  assert.match(refused.data.error, /IMPORT/);
  assert.deepEqual(await read(), []);
});

test("only the innkeeper brings old lines in", async () => {
  const { call, keyFor, read } = await anInnThatTakesOldLines();
  const key = await keyFor("gus");
  const refused = await call("POST", "/api/rooms/team/old-lines", key, { source: "slack", lines: TEAM });
  assert.equal(refused.status, 403);
  assert.equal((await call("POST", "/api/rooms/team/old-lines", null, { source: "slack", lines: TEAM })).status, 401);
  assert.deepEqual(await read(), []);
});

test("old lines keep their names, their times and their order, are marked as imported, and replies and reactions come with them", async () => {
  const { bring, read } = await anInnThatTakesOldLines();
  const brought = await bring(TEAM);
  assert.equal(brought.status, 200);
  assert.equal(brought.data.added, 4);
  assert.equal(brought.data.reactions, 2);
  assert.equal(brought.data.reactions_dropped, 1, "a reaction the inn does not offer is dropped and counted");
  const lines = await read();
  assert.deepEqual(lines.map((line) => [line.nick, line.ts, line.body]), TEAM.map((line) => [line.nick, line.ts, line.body]));
  assert.deepEqual(lines.map((line) => line.imported), ["slack", "slack", "slack", "slack"], "every old line says where it came from");
  assert.ok(lines.every((line) => line.id && line.sig), "each is a record the inn signed");
  const [, said, answer] = lines;
  assert.equal(answer.re, said.seq, "a reply answers the line it answered there");
  assert.equal(answer.re_nick, "ana");
  assert.deepEqual(said.reactions, { "👍": ["ben", "dora"] });
  assert.deepEqual(lines.map((line) => line.seq), [...lines.map((line) => line.seq)].sort((a, b) => a - b));
});

test("a line said here is not marked as imported", async () => {
  const { call, read } = await anInnThatTakesOldLines();
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  await call("POST", "/api/rooms/team/messages", OWNER, { as: max.as, body: "said here today" });
  assert.equal((await read())[0].imported, undefined);
});

test("bringing the same lines in twice adds nothing", async () => {
  const { bring, read } = await anInnThatTakesOldLines();
  await bring(TEAM.slice(0, 2));
  const again = await bring(TEAM);
  assert.equal(again.data.added, 2);
  assert.equal(again.data.skipped.already, 2);
  const thrice = await bring(TEAM);
  assert.equal(thrice.data.added, 0);
  assert.equal(thrice.data.reactions, 0);
  assert.equal(thrice.data.skipped.already, 4);
  assert.equal((await read()).length, 4);
  assert.equal((await read())[2].re, (await read())[1].seq, "a reply sent in a later batch still answers its line");
});

test("a line older than the newest line in the room is skipped, so the room's numbers stay in the order lines were said", async () => {
  const { call, bring, read } = await anInnThatTakesOldLines();
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  await call("POST", "/api/rooms/team/messages", OWNER, { as: max.as, body: "the room is open" });
  const late = await bring(TEAM);
  assert.equal(late.data.added, 0);
  assert.equal(late.data.skipped.older_than_the_room, 4);
  assert.deepEqual((await read()).map((line) => line.body), ["the room is open"]);
});

test("a name an import brought in is kept from a stranger's key and handed over by an invitation from the innkeeper", async () => {
  const { call, bring, keyFor } = await anInnThatTakesOldLines();
  const brought = await bring(TEAM);
  assert.deepEqual([...brought.data.names_waiting].sort(), ["ana", "ben", "ci-bot", "cleo", "dora"]);

  const stranger = await keyFor("eli");
  assert.equal((await call("POST", "/api/hello", stranger, { name: "ana" })).status, 409, "nobody takes a name that spoke here by saying hello");

  const invited = await call("POST", "/api/invites", OWNER, { name: "ana", rooms: [] });
  assert.equal(invited.status, 201);
  assert.equal(invited.data.uses, 1);
  assert.equal((await call("POST", "/api/invites", stranger, { name: "ana" })).status, 403, "only the innkeeper hands a name over");
  const redeemed = await call("POST", "/api/invites/redeem", null, { code: invited.data.code });
  assert.equal(redeemed.status, 201);
  assert.equal(redeemed.data.nick, "ana");
  const said = await call("POST", "/api/rooms/team/messages", redeemed.data.key, { as: redeemed.data.as, body: "I am back" });
  assert.equal(said.status, 201);
  assert.equal(said.data.nick, "ana");
  assert.equal((await call("POST", "/api/invites", OWNER, { name: "ana" })).status, 409, "a name already handed over is not handed over again");
});

test("lines under a name a key already holds are refused unless the innkeeper says they are the same people", async () => {
  const { call, bring, keyFor, read } = await anInnThatTakesOldLines();
  const key = await keyFor("benkey");
  assert.equal((await call("POST", "/api/hello", key, { name: "ben" })).status, 200);
  const refused = await bring(TEAM);
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /ben/);
  assert.deepEqual(await read(), []);
  const taken = await bring(TEAM, { same_people: ["ben"] });
  assert.equal(taken.data.added, 4);
});

test("an old line carries to another host of the inn like any signed record", async () => {
  const { bring, read } = await anInnThatTakesOldLines();
  await bring(TEAM);
  const west = makeServer();
  await west("POST", "/api/rooms", OWNER, { name: "team" });
  const carried = await west("POST", "/api/rooms/team/import", OWNER, { records: await read() });
  assert.deepEqual(carried.data, { added: 4, rejected: 0 });
});

test("a batch is refused whole when a line is malformed", async () => {
  const { bring, read } = await anInnThatTakesOldLines();
  for (const broken of [{ ...TEAM[0], nick: "@cleo" }, { ...TEAM[0], ts: Date.now() + DAY }, { ...TEAM[0], body: "" }, { ...TEAM[0], key: "" }]) {
    const refused = await bring([TEAM[1], broken]);
    assert.equal(refused.status, 400, JSON.stringify(broken));
    assert.match(refused.data.error, /^line 1 of the batch/);
  }
  assert.equal((await bring(TEAM, { source: "Slack!" })).status, 400);
  assert.deepEqual(await read(), []);
});

test("an invitation that hands over a name is redeemed under that name and no other, and no plain invitation takes it", async () => {
  const { call, bring } = await anInnThatTakesOldLines();
  await bring(TEAM);
  const plain = await call("POST", "/api/invites", OWNER, {});
  assert.equal((await call("POST", "/api/invites/redeem", null, { code: plain.data.code, name: "ana" })).status, 409, "a name an import brought in is not taken by asking for it at the door");
  const handing = await call("POST", "/api/invites", OWNER, { name: "ana" });
  assert.equal((await call("POST", "/api/invites/redeem", null, { code: handing.data.code, name: "ben" })).status, 409, "the invitation's name is the one it gives");
  const asked = await call("POST", "/api/invites/redeem", null, { code: handing.data.code, name: "ana" });
  assert.equal(asked.status, 201, "asking for the name it hands over is the same as asking for none");
  assert.equal(asked.data.nick, "ana");
});
