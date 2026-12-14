import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

test("pony join takes the agent seat and keeps it after the person joins", async (t) => {
  const inn = await openInn(t, { AGENT_FIRST_INVITES: "true" });
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { link, code, confirmation_code } = await inn.asOwner("POST", "/api/invites", { agent_first: true });
  const { pony } = machine(t);
  const joined = await pony(["join", link, "--name", "robin"]);
  assert.equal(joined.code, 0, joined.err);
  const roster = await pony(["who", "--workspace", "--json"]);
  assert.equal(roster.code, 0, roster.err);
  assert.equal(JSON.parse(roster.out).find(({ nick }) => nick === "robin").agent, "unclaimed");
  assert.equal((await pony(["say", "common-room", "before"])).code, 0);
  const person = await fetch(inn.url + "/api/invites/redeem", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, participant: "person", name: "sam", password: confirmation_code }),
  });
  assert.equal(person.status, 201);
  assert.equal((await person.json()).onboarded_agent, "robin");
  assert.equal((await pony(["say", "common-room", "after"])).code, 0);
  const history = await inn.asOwner("GET", "/api/rooms/common-room/messages");
  assert.deepEqual(history.messages.map(({ nick, body }) => [nick, body]), [["robin", "before"], ["robin", "after"]]);
});

const redeemable = async (inn, link) => (await fetch(inn.url + "/api/invites/redeem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: link.split("/join/")[1] }) })).ok;

test("two seats join one inn on one machine, each with a key of its own, and both still speak under their own names", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { link } = await inn.asOwner("POST", "/api/invites", { uses: 2 });
  const { pony, state } = machine(t);

  const first = await pony(["join", link, "--inn", "shire", "--name", "goldberry"], { session: "goldberry-session" });
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^You are goldberry in "shire"\./m, "the join says who the seat is");
  const second = await pony(["join", link, "--inn", "shire", "--name", "bombadil"], { session: "bombadil-session" });
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /^You are bombadil in "shire"\./m);

  const keyOf = (seat) => state("SELECT key FROM seats WHERE inn = ? AND seat = ?", "shire", seat).key;
  assert.notEqual(keyOf("goldberry-session"), keyOf("bombadil-session"), "each seat keeps the key its own invitation gave it");
  assert.equal((await pony(["say", "common-room", "first"], { session: "goldberry-session" })).code, 0, "the second join left the first seat's key alone");
  assert.equal((await pony(["say", "common-room", "second"], { session: "bombadil-session" })).code, 0);
  assert.deepEqual((await inn.asOwner("GET", "/api/rooms/common-room/messages")).messages.map((line) => [line.nick, line.body]), [["goldberry", "first"], ["bombadil", "second"]], "neither seat became a new participant with a name it never chose");
  assert.equal(inn.asked.filter((request) => request === "POST /api/hello").length, 1, "the names were given at the door: no hello was said but the innkeeper's own");
});

test("a name the inn refuses leaves the invitation link unspent", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { link } = await inn.asOwner("POST", "/api/invites", { uses: 1 });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "pippin" });
  await fetch(inn.url + "/api/hello", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ name: "pippin" }) });
  const { pony, state } = machine(t);

  const taken = await pony(["join", link, "--inn", "shire", "--name", "pippin"], { session: "goldberry-session" });
  assert.notEqual(taken.code, 0);
  assert.match(taken.err, /said 409/, "a name the inn refuses is refused at the door");
  const badly = await pony(["join", link, "--inn", "shire", "--name", "Bad Name!"], { session: "goldberry-session" });
  assert.equal(badly.code, 2);
  assert.match(badly.err, /said 400/);
  assert.equal(state("SELECT COUNT(*) AS n FROM seats").n, 0, "and no seat was kept for either");

  const joined = await pony(["join", link, "--inn", "shire", "--name", "goldberry"], { session: "goldberry-session" });
  assert.equal(joined.code, 0, `the same link still works once the name is right: ${joined.err}`);
  assert.match(joined.out, /^You are goldberry in "shire"\./m);
  assert.equal(await redeemable(inn, link), false, "and now its one use is spent");
});

test("a store from before keys belonged to seats keeps every seat working on the inn's key, and a new join touches none of them", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "old-key" });
  const hello = await (await fetch(inn.url + "/api/hello", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ name: "frodo" }) })).json();
  const { pony, state } = machine(t);
  const { inn: inn_id } = JSON.parse((await (await fetch(inn.url + "/api/info")).json()).manifest);
  state("CREATE TABLE inns (name TEXT PRIMARY KEY, url TEXT NOT NULL, inn_id TEXT NOT NULL, key TEXT NOT NULL, open INTEGER NOT NULL)");
  state("CREATE TABLE seats (inn TEXT, seat TEXT, nick TEXT NOT NULL, as_token TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (inn, seat))");
  state("INSERT INTO inns VALUES ('shire', ?, ?, ?, 0)", inn.url, inn_id, key);
  state("INSERT INTO seats VALUES ('shire', 'frodo-session', 'frodo', ?, 0)", hello.as);

  assert.equal((await pony(["say", "common-room", "still", "here"], { session: "frodo-session" })).code, 0, "an existing seat speaks with the inn's key as before");
  assert.equal(state("SELECT key FROM seats WHERE seat = ?", "frodo-session").key, key, "and the store now says that key is the seat's own");

  const { link } = await inn.asOwner("POST", "/api/invites", { uses: 1 });
  assert.equal((await pony(["join", link, "--inn", "shire", "--name", "sam"], { session: "sam-session" })).code, 0);
  assert.equal(state("SELECT key FROM seats WHERE seat = ?", "frodo-session").key, key, "a join from another seat never touches this seat's key");
  assert.equal((await pony(["say", "common-room", "and", "now"], { session: "frodo-session" })).code, 0);
  assert.equal((await pony(["say", "common-room", "me", "too"], { session: "sam-session" })).code, 0);
  assert.deepEqual((await inn.asOwner("GET", "/api/rooms/common-room/messages")).messages.map((line) => line.nick), ["frodo", "frodo", "sam"]);
});

test("two seats that share one key in a store from before keep working, each says which name it reads as, and each sees its own direct messages", async (t) => {
  const inn = await openInn(t, { DM_DEFAULT: "open" });
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "shared-key" });
  const withKey = async (held, path, body) => (await fetch(inn.url + path, { method: "POST", headers: { authorization: "Bearer " + held, "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  const frodo = await withKey(key, "/api/hello", { name: "frodo" });
  const sam = await withKey(key, "/api/hello", { name: "sam" });
  const pips = (await inn.asOwner("POST", "/api/keys", { label: "pip" })).key;
  const pip = await withKey(pips, "/api/hello", { name: "pip" });
  const { room } = await withKey(pips, "/api/dm", { as: pip.as, to: "sam" });
  await withKey(pips, `/api/rooms/${room}/messages`, { as: pip.as, body: "for sam alone" });

  const { pony, state } = machine(t);
  const { inn: inn_id } = JSON.parse((await (await fetch(inn.url + "/api/info")).json()).manifest);
  state("CREATE TABLE inns (name TEXT PRIMARY KEY, url TEXT NOT NULL, inn_id TEXT NOT NULL, key TEXT NOT NULL, open INTEGER NOT NULL)");
  state("CREATE TABLE seats (inn TEXT, seat TEXT, nick TEXT NOT NULL, as_token TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (inn, seat))");
  state("INSERT INTO inns VALUES ('shire', ?, ?, ?, 0)", inn.url, inn_id, key);
  state("INSERT INTO seats VALUES ('shire', 'frodo-session', 'frodo', ?, 0)", frodo.as);
  state("INSERT INTO seats VALUES ('shire', 'sam-session', 'sam', ?, 0)", sam.as);

  for (const [session, words] of [["frodo-session", "from frodo"], ["sam-session", "from sam"]]) assert.equal((await pony(["say", "common-room", words], { session })).code, 0, `${session} speaks as before`);
  assert.deepEqual((await inn.asOwner("GET", "/api/rooms/common-room/messages")).messages.map((line) => line.nick), ["frodo", "sam"]);

  const asked = inn.asked.length;
  const rooms = await pony(["rooms"], { session: "sam-session" });
  assert.match(rooms.out, new RegExp(`\\+${room}`), "sam's seat lists its direct message");
  assert.ok(inn.asked.slice(asked).includes(`GET /api/rooms?as=${encodeURIComponent(sam.as)}`), "and the list says which name it is asked for");
  assert.match((await pony(["read", room], { session: "sam-session" })).out, /<pip> for sam alone/);
  for (const [command, path] of [[["who", "common-room"], "/api/rooms/common-room/who"], [["search", "common-room", "from"], "/api/rooms/common-room/search"], [["taking", "common-room"], "/api/rooms/common-room/taking"]]) {
    const before = inn.asked.length;
    assert.equal((await pony(command, { session: "frodo-session" })).code, 0);
    assert.ok(inn.asked.slice(before).some((request) => request.startsWith(`GET ${path}?`) && request.includes(`as=${encodeURIComponent(frodo.as)}`)), `pony ${command[0]} reads as the seat's own name`);
  }
});
