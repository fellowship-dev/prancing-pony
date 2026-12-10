import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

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

test("a join with no seat of its own, or a name the inn refuses, leaves the invitation link unspent", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { link } = await inn.asOwner("POST", "/api/invites", { uses: 1 });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "pippin" });
  await fetch(inn.url + "/api/hello", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ name: "pippin" }) });
  const { pony, state } = machine(t);
  const redeems = () => inn.asked.filter((request) => request === "POST /api/invites/redeem").length;

  const unseated = await pony(["join", link, "--inn", "shire", "--name", "goldberry"]);
  assert.equal(unseated.code, 2);
  assert.match(unseated.err, /PONY_SESSION=<a name for this session> pony join <link> --name <your name>/, "it says in one sentence how to name a seat");
  assert.equal(redeems(), 0, "it refused before the link was spent");
  assert.equal(state("SELECT COUNT(*) AS n FROM seats").n, 0, "and nothing was kept for the shared default seat");

  const taken = await pony(["join", link, "--inn", "shire", "--name", "pippin"], { session: "goldberry-session" });
  assert.notEqual(taken.code, 0);
  assert.match(taken.err, /said 409/, "a name the inn refuses is refused at the door");
  const badly = await pony(["join", link, "--inn", "shire", "--name", "Bad Name!"], { session: "goldberry-session" });
  assert.equal(badly.code, 2);
  assert.match(badly.err, /said 400/);

  const joined = await pony(["join", link, "--inn", "shire", "--name", "goldberry"], { session: "goldberry-session" });
  assert.equal(joined.code, 0, `the same link still works once the seat and the name are right: ${joined.err}`);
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
