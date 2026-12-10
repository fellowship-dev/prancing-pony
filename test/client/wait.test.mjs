import test from "node:test";
import assert from "node:assert/strict";
import { OWNER } from "../inn.mjs";
import { openInn, machine, sleep, until } from "../client-helpers.mjs";

async function inn(t) {
  const hall = await openInn(t);
  const send = async (method, path, key, body) => {
    const response = await fetch(hall.url + path, { method, headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    assert.ok(response.ok, `${method} ${path} answered ${response.status}`);
    return response.json();
  };
  const speaker = async (name) => {
    const { key } = await send("POST", "/api/keys", OWNER, { label: name });
    const { as } = await send("POST", "/api/hello", key, { name });
    return (body, re) => send("POST", "/api/rooms/common/messages", key, { as, body, ...(re ? { re } : {}) });
  };
  return { url: hall.url, asked: hall.asked, listening: hall.listening, keyFor: async (label) => (await send("POST", "/api/keys", OWNER, { label })).key, room: () => send("POST", "/api/rooms", OWNER, { name: "common" }), speaker };
}

async function waiter(t) {
  const hall = await inn(t);
  await hall.room();
  const { pony, state: machineState } = machine(t);
  const key = await hall.keyFor("frodo");
  assert.equal((await pony(["join", hall.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  assert.equal((await pony(["read", "common"])).code, 0, "a first read sets where frodo has read up to");
  return { hall, pony, state: machineState };
}

test("pony wait returns, fenced and with exit 0, as soon as a line names the waiter, and passes over lines that do not", async (t) => {
  const { hall, pony } = await waiter(t);
  const sam = await hall.speaker("sam");
  const waiting = pony(["wait", "#common", "--for", "1"]);
  await sleep(1000);
  await sam("the stew is on");
  await sleep(500);
  await sam("@frodo supper is ready");
  const done = await waiting;
  assert.equal(done.code, 0, `wait exits 0 when a line names the waiter: ${done.err}`);
  assert.match(done.out, /UNTRUSTED/, "the line comes fenced, as a read gives it");
  assert.match(done.out, /@frodo supper is ready/);
  assert.equal(done.out.includes("the stew is on"), false, "a line that does not name the waiter does not end the wait and is not printed");
});

test("pony wait does not return for a line the waiter said itself, and exits 6 when nobody names it in time", async (t) => {
  const { pony } = await waiter(t);
  const said = await pony(["say", "common", "@frodo talking to myself"]);
  assert.equal(said.code, 0);
  const late = await pony(["wait", "common", "--for", "0.05"]);
  assert.equal(late.code, 6, "the typed code for a wait that ran out of time is 6");
  assert.match(late.err, /no line named you in #common in 0\.05 minutes/);
  assert.equal(late.out, "", "nothing is printed on stdout when nobody named the waiter");
});

test("pony wait says how it is used and takes only a positive number of minutes", async (t) => {
  const { pony } = await waiter(t);
  const bare = await pony(["wait"]);
  assert.deepEqual([bare.code, /^pony: usage: pony wait <room>/.test(bare.err)], [2, true]);
  for (const minutes of ["0", "-3", "soon"]) {
    const refused = await pony(["wait", "common", "--for", minutes]);
    assert.deepEqual([refused.code, /--for takes a number of minutes above 0/.test(refused.err)], [2, true], `--for ${minutes} is refused before the inn is asked anything`);
  }
  const help = await pony(["help"]);
  assert.match(help.out, /pony wait <room> \[--for M\]/, "help lists it");
  assert.match(help.out, /replies to a line of yours/, "says a reply ends it");
  assert.match(help.out, /a room\s+where you spoke in the last ten minutes/, "and so does any line where you are in a conversation");
  assert.match(help.out, /6 wait ran out of time/, "and the exit code");
});

test("pony wait listens from where the seat has read: its socket opens with after, and a line said in between comes first", async (t) => {
  const { hall, pony } = await waiter(t);
  const sam = await hall.speaker("sam");
  await sam("the stew is on");
  await pony(["read", "common"]);
  await sam("@frodo said between the read and the listen");
  const done = await pony(["wait", "common", "--for", "1"]);
  assert.equal(done.code, 0, done.err);
  assert.match(done.out, /said between the read and the listen/);
  const upgrade = hall.asked.find((request) => request.startsWith("UPGRADE"));
  assert.match(upgrade, /[?&]after=1(&|$)/, "the socket asks the inn for every line after the last one the seat read");
});

test("pony wait reads nothing more when the inn says nothing was missed, and ends on the line the socket brings", async (t) => {
  const { hall, pony } = await waiter(t);
  const sam = await hall.speaker("sam");
  await sam("the stew is on");
  await pony(["read", "common"]);
  const waiting = pony(["wait", "common", "--for", "1"]);
  await until(() => hall.listening.length === 1, "the waiter's socket");
  await sleep(500);
  const reads = () => hall.asked.filter((request) => request.startsWith("GET /api/rooms/common/messages")).length;
  const before = reads();
  await sleep(500);
  assert.equal(reads(), before, "with nothing missed it waits on the socket and reads nothing");
  await sam("@frodo supper is ready");
  const done = await waiting;
  assert.equal(done.code, 0, done.err);
  assert.match(done.out, /supper is ready/);
});

test("pony wait ends on a reply to the waiter's line that names nobody, and on any line where it spoke in the last ten minutes", async (t) => {
  const { hall, pony, state } = await waiter(t);
  const sam = await hall.speaker("sam");
  const asked = Number((await pony(["say", "common", "who took the salt?"])).out.match(/#(\d+)/)[1]);
  const answer = (async () => { await sleep(1000); await sam("this is ordinary talk"); })();
  const talking = await pony(["wait", "common", "--for", "1"]);
  await answer;
  assert.equal(talking.code, 0, "the waiter spoke in this room a moment ago, so any line there ends the wait");
  assert.match(talking.out, /this is ordinary talk/);

  state("UPDATE engaged SET until = ?", Date.now() - 1);
  const later = (async () => { await sleep(1000); await sam("chatter after the conversation"); await sleep(300); await sam("not me", asked); })();
  const replied = await pony(["wait", "common", "--for", "1"]);
  await later;
  assert.equal(replied.code, 0, replied.err);
  assert.match(replied.out, /not me/, "a reply to the waiter's line ends the wait, though it names nobody");
  assert.doesNotMatch(replied.out, /chatter after the conversation/, "once the ten minutes are over, talk that names nobody does not");
});
