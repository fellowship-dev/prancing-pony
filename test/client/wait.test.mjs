import test from "node:test";
import assert from "node:assert/strict";
import { OWNER } from "../inn.mjs";
import { openInn, machine, sleep } from "../client-helpers.mjs";

async function inn(t) {
  const hall = await openInn(t, undefined, { sockets: false });
  const send = async (method, path, key, body) => {
    const response = await fetch(hall.url + path, { method, headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    assert.ok(response.ok, `${method} ${path} answered ${response.status}`);
    return response.json();
  };
  const speaker = async (name) => {
    const { key } = await send("POST", "/api/keys", OWNER, { label: name });
    const { as } = await send("POST", "/api/hello", key, { name });
    return (body) => send("POST", "/api/rooms/common/messages", key, { as, body });
  };
  return { url: hall.url, keyFor: async (label) => (await send("POST", "/api/keys", OWNER, { label })).key, room: () => send("POST", "/api/rooms", OWNER, { name: "common" }), speaker };
}

async function waiter(t) {
  const hall = await inn(t);
  await hall.room();
  const { pony } = machine(t);
  const key = await hall.keyFor("frodo");
  assert.equal((await pony(["join", hall.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  assert.equal((await pony(["read", "common"])).code, 0, "a first read sets where frodo has read up to");
  return { hall, pony };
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
  assert.match(help.out, /6 wait ran out of time/, "and the exit code");
});
