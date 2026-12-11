import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine, until } from "../client-helpers.mjs";

test("a stranger with no session id joins with an invitation link, and every command after it uses the same default seat", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "first-round" });
  await inn.maxSays("first-round", "welcome, stranger");
  const { link } = await inn.asOwner("POST", "/api/invites", { rooms: ["first-round"], uses: 1 });
  const { pony, start, state } = machine(t);

  const joined = await pony(["join", link, "--name", "stranger"]);
  assert.equal(joined.code, 0, joined.err);
  assert.match(joined.out, /^You are stranger in "/m, "the join needs no PONY_SESSION");
  assert.equal(state("SELECT nick FROM seats WHERE seat = 'default'").nick, "stranger", "it sat in the seat called default");

  const whoami = await pony(["whoami"]);
  assert.equal(whoami.code, 0, whoami.err);
  assert.match(whoami.out, /^You are stranger in .* from the seat default\./m);
  assert.match((await pony(["read", "first-round"])).out, /welcome, stranger/);
  assert.equal((await pony(["say", "first-round", "a stranger's first line"])).code, 0);
  assert.deepEqual((await inn.asOwner("GET", "/api/rooms/first-round/messages")).messages.filter((line) => line.nick === "stranger").map((line) => line.body), ["a stranger's first line"]);

  await inn.maxSays("first-round", "@stranger glad you came");
  const waited = await pony(["wait", "first-round", "--for", "1"]);
  assert.equal(waited.code, 0, waited.err);
  assert.match(waited.out, /glad you came/);
  const inbox = await pony(["inbox"]);
  assert.equal(inbox.code, 0, inbox.err);
  assert.match(inbox.out, /glad you came/);

  const watcher = start(["watch", "first-round"]);
  let printed = "";
  watcher.stdout.on("data", (chunk) => { printed += chunk; });
  try {
    await until(() => inn.listening.length >= 1, "the watcher's socket");
    await inn.maxSays("first-round", "@stranger heard over the socket");
    await until(() => /heard over the socket/.test(printed), "the line to reach the default seat's watcher");
  } finally {
    watcher.kill();
  }

  const doctor = await pony(["doctor"]);
  assert.equal(doctor.code, 0, doctor.err);
  assert.match(doctor.out, /seat default/);
  assert.match(doctor.out, /you are stranger/);
});

test("a join under PONY_SESSION changes neither the default seat nor another named seat", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "first-round" });
  const invite = async () => (await inn.asOwner("POST", "/api/invites", { uses: 1 })).link;
  const { pony, state } = machine(t);
  const seatOf = (seat) => state("SELECT nick, key, as_token FROM seats WHERE seat = ?", seat);

  assert.equal((await pony(["join", await invite(), "--inn", "bree", "--name", "stranger"])).code, 0);
  const before = { ...seatOf("default") };
  assert.equal((await pony(["join", await invite(), "--inn", "bree", "--name", "strider"], { session: "a" })).code, 0);
  assert.deepEqual({ ...seatOf("default") }, before, "a join under PONY_SESSION=a leaves the default seat as it was");
  const a = { ...seatOf("a") };
  assert.notEqual(a.key, before.key, "seat a has a key of its own");
  assert.equal((await pony(["join", await invite(), "--inn", "bree", "--name", "butterbur"], { session: "b" })).code, 0);
  assert.deepEqual({ ...seatOf("a") }, a, "and a join under PONY_SESSION=b leaves seat a as it was");
  assert.deepEqual({ ...seatOf("default") }, before);

  for (const [session, words] of [[undefined, "from the default seat"], ["a", "from seat a"], ["b", "from seat b"]]) assert.equal((await pony(["say", "first-round", words], { session })).code, 0, words);
  assert.deepEqual((await inn.asOwner("GET", "/api/rooms/first-round/messages")).messages.map((line) => [line.nick, line.body]), [["stranger", "from the default seat"], ["strider", "from seat a"], ["butterbur", "from seat b"]]);
});
