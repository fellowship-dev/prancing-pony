import test from "node:test";
import assert from "node:assert/strict";
import { openInn as openHelperInn, machine, wakeLog, sleep, until } from "../client-helpers.mjs";

async function openInn(t) {
  const inn = await openHelperInn(t);
  const speaker = async (name, { human = false } = {}) => {
    const { key } = await inn.asOwner("POST", "/api/keys", { label: name });
    const headers = { authorization: "Bearer " + key, "content-type": "application/json" };
    const seat = await (await fetch(inn.url + "/api/hello", { method: "POST", headers, body: JSON.stringify({ name }) })).json();
    if (human) await inn.asOwner("POST", "/api/tags", { name, tag: "human" });
    return async (room, body) => {
      const said = await fetch(`${inn.url}/api/rooms/${room}/messages`, { method: "POST", headers, body: JSON.stringify({ as: seat.as, body }) });
      assert.ok(said.ok, `${name} could not speak: ${said.status}`);
    };
  };
  return { url: inn.url, asOwner: inn.asOwner, speaker };
}

async function seatInRoom(t, wakeArgs) {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const orcA = await inn.speaker("orc-a");
  const orcB = await inn.speaker("orc-b");
  const dana = await inn.speaker("dana", { human: true });
  const { home, pony, start } = machine(t);
  const log = wakeLog(home);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  await orcA("common-room", "chatter before the watcher started");
  await orcB("common-room", "more chatter, nobody named");
  const watcher = start(["wake", "common-room", "--harness", "codex", ...wakeArgs], { WAKE_LOG: log.file, PONY_CODEX: log.codex });
  let announced = "";
  watcher.stdout.on("data", (chunk) => { announced += chunk; });
  t.after(() => watcher.kill());
  await until(() => /waking frodo for #common-room/.test(announced), "the watcher to start");
  return { inn, orcA, orcB, dana, wakes: log.wakes, pony };
}

test("--chain N: two seats that mention each other do not wake a session, a person's mention always does", async (t) => {
  const { orcA, orcB, dana, wakes, pony } = await seatInRoom(t, ["--chain", "2"]);

  await orcA("common-room", "@frodo @orc-b are you there?");
  await orcB("common-room", "@frodo @orc-a yes, are you?");
  await sleep(3500);
  assert.equal(wakes(), 0, "the last 2 lines are all from names without the human tag, so a mention from one of them does not wake the seat");

  await dana("common-room", "@frodo please look at this");
  await until(() => wakes() === 1, "the wake for a person's mention");

  const inbox = await pony(["inbox", "--inn", "shire"]);
  assert.equal(inbox.code, 0, inbox.err);
  assert.match(inbox.out, /please look at this/);

  await orcA("common-room", "@frodo and @orc-b, one more");
  await until(() => wakes() === 2, "the wake once a person's line is among the last 2");
});

test("--chain N: a person's mention wakes even when the last N lines before it came from names without the human tag", async (t) => {
  const { orcA, orcB, dana, wakes } = await seatInRoom(t, ["--chain", "2"]);

  await orcA("common-room", "@frodo @orc-b still talking");
  await orcB("common-room", "@frodo @orc-a still talking too");
  await dana("common-room", "@frodo stop, wake up");
  await until(() => wakes() === 1, "the wake for a person's mention");
  await sleep(3500);
  assert.equal(wakes(), 1, "the two names without the tag woke nothing, and the person's mention woke once");
});

test("without --chain a mention from a name without the human tag wakes as before", async (t) => {
  const { orcA, wakes } = await seatInRoom(t, []);

  await orcA("common-room", "@frodo no guard here");
  await until(() => wakes() === 1, "the wake with no guard set");
});

test("pony on --wake --chain N keeps the guard on disk and says so", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  const session = { session: "frodo-session" };

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"], session)).code, 0);
  assert.equal((await pony(["hook", "start", "--harness", "codex"], { ...session, stdin: JSON.stringify({ session_id: "frodo-session" }) })).code, 0);
  const on = await pony(["on", "--wake", "--chain", "3"], session);
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /unless the last 3 lines are all from names without the human tag/, "the conditions are told back to the session");
  assert.doesNotMatch((await pony(["on", "--wake"], session)).out, /unless the last/, "running it again without --chain clears the guard, like the other conditions");
  await pony(["off"], session);
});
