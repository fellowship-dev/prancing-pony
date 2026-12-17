import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { openInn, machine, wakeLog, until, sleep } from "../client-helpers.mjs";

async function queueServer(t, refuse = () => false) {
  const home = mkdtempSync("/tmp/pony-queue-");
  const path = join(home, "app-server-control");
  mkdirSync(path);
  const requests = [];
  const server = createServer();
  server.on("upgrade", (request, wire) => {
    const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    wire.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buffered = Buffer.alloc(0);
    wire.on("data", (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 6) {
        const size = buffered[1] & 127;
        const header = size === 126 ? 4 : 2;
        const length = size === 126 ? buffered.readUInt16BE(2) : size;
        if (buffered.length < header + 4 + length) break;
        const mask = buffered.subarray(header, header + 4);
        const body = buffered.subarray(header + 4, header + 4 + length);
        buffered = buffered.subarray(header + 4 + length);
        for (let byte = 0; byte < body.length; byte += 1) body[byte] ^= mask[byte % 4];
        const message = JSON.parse(body);
        requests.push(message);
        if (message.id === undefined) continue;
        const response = Buffer.from(JSON.stringify({
          id: message.id,
          ...(refuse(message) ? { error: { code: -32603, message: "temporary failure" } }
            : { result: message.method === "thread/queue/delete" ? { deleted: true } : {} }),
        }));
        wire.write(Buffer.concat([Buffer.from([0x81, response.length]), response]));
      }
    });
    wire.on("error", () => {});
    wire.on("end", () => wire.end());
  });
  await new Promise((ready) => server.listen(join(path, "app-server-control.sock"), ready));
  t.after(() => { server.close(); rmSync(home, { recursive: true, force: true }); });
  return { env: { CODEX_HOME: home }, requests };
}

test("Codex wake target persists a UUID and refuses a stale handoff", async (t) => {
  const { pony } = machine(t);
  const first = "11111111-1111-7111-8111-111111111111";
  const second = "22222222-2222-7222-8222-222222222222";

  assert.equal((await pony(["codex-wake", "target", "goldberry"])).code, 2);
  assert.equal((await pony(["codex-wake", "target", first])).code, 0);
  assert.equal((await pony(["codex-wake", "target"])).out.trim(), first);
  assert.equal((await pony(["codex-wake", "target", second, "--previous", first])).code, 0);
  assert.equal((await pony(["codex-wake", "target", first, "--previous", first])).code, 2);
  assert.equal((await pony(["codex-wake", "target"])).out.trim(), second);
});

test("one Codex inbox socket wakes the bound UUID across rooms, after reconnect and after a manual transfer", async (t) => {
  const inn = await openInn(t);
  for (const name of ["kitchen", "parlour"]) await inn.asOwner("POST", "/api/rooms", { name });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { home, pony, start } = machine(t);
  const log = wakeLog(home);
  const first = "11111111-1111-7111-8111-111111111111";
  const second = "22222222-2222-7222-8222-222222222222";
  const watchUpgrades = () => inn.asked.filter((request) => request.startsWith("UPGRADE /api/watch")).length;
  const finishedWakes = new WeakMap();
  const waitForQueued = (child, count) => until(() => (finishedWakes.get(child).match(/^Codex wake queued/mg) ?? []).length >= count, "the watcher to record the accepted wake");
  const startWatcher = async () => {
    const before = watchUpgrades();
    const child = start(["codex-wake", "run"], { WAKE_LOG: log.file, PONY_CODEX: log.codex });
    finishedWakes.set(child, "");
    child.stdout.on("data", (chunk) => finishedWakes.set(child, finishedWakes.get(child) + chunk));
    t.after(() => child.kill());
    await until(() => watchUpgrades() > before && inn.listening.length === 1, "one Codex inbox connection");
    return child;
  };
  const stop = (child) => new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) { done(); return; }
    child.once("close", done);
    child.kill();
  });

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  assert.equal((await pony(["on", "--inn", "shire"])).code, 0);
  assert.equal((await pony(["codex-wake", "target", first])).code, 0);
  const queue = await queueServer(t);
  const watcher = await startWatcher();
  assert.equal((await pony(["codex-wake", "run"])).code, 2, "a second process cannot take the same seat");
  assert.equal((await pony(["codex-wake", "target", second, "--previous", first])).code, 2, "an active watcher prevents a binding change");
  await inn.maxSays("kitchen", "ordinary control");
  await inn.maxSays("kitchen", "@frodo first mention");
  await until(() => log.wakes() === 1, "the first wake");
  assert.equal(watchUpgrades(), 1);
  const drop = inn.listening[0];
  drop.drop();
  await until(() => watchUpgrades() > 1 && inn.listening.length === 1, "the one socket to reconnect");
  await inn.maxSays("parlour", "@frodo mention after reconnect");
  await until(() => (finishedWakes.get(watcher).match(/^Codex wake coalesced/mg) ?? []).length === 1, "the second mention to share the first wake");
  assert.equal(log.wakes(), 1);
  assert.match((await pony(["inbox", "--peek"])).out, /mention after reconnect/);
  assert.match((await pony(["inbox", "--limit", "1"])).out, /There is more/);
  await inn.maxSays("parlour", "@frodo after a partial inbox read");
  await until(() => (finishedWakes.get(watcher).match(/^Codex wake coalesced/mg) ?? []).length === 2, "the partial read to keep the wake pending");
  assert.equal(log.wakes(), 1);
  assert.deepEqual(queue.requests, [], "peek and partial reads cannot cancel the notice");
  const drained = await pony(["inbox"], { env: queue.env });
  assert.match(drained.out, /mention after reconnect/);
  assert.match(drained.out, /after a partial inbox read/);
  assert.deepEqual(queue.requests.filter((request) => request.method === "thread/queue/delete").map(({ params }) => params), [
    { threadId: first, queuedSubmissionId: "test-kitchen" },
  ], "only the exact item returned by the queue command is retracted");
  await inn.maxSays("parlour", "@frodo after the inbox was drained");
  await until(() => log.wakes() === 2, "a fresh wake after the inbox was drained");
  await waitForQueued(watcher, 2);
  assert.equal(log.read().split("\n").filter((line) => line.startsWith("ARGS ")).every((line) => line.includes(first)), true);
  const beforeSignal = watchUpgrades();
  watcher.kill("SIGHUP");
  await until(() => watchUpgrades() > beforeSignal && inn.listening.length === 1, "the original process to renew its one socket", 25000);
  assert.equal(log.wakes(), 2, "renewing the socket does not replay already delivered notices");
  await stop(watcher);
  await until(() => inn.listening.length === 0, "the predecessor connection to close");
  assert.equal((await pony(["codex-wake", "target", second, "--previous", first])).code, 0);
  const successor = await startWatcher();
  await inn.maxSays("parlour", "@frodo mention after transfer");
  await until(() => log.wakes() === 3, "the successor wake");
  await waitForQueued(successor, 1);
  assert.ok(log.read().split("\n").filter((line) => line.startsWith("ARGS ")).at(-1).includes(second));
  await stop(successor);
  assert.equal((await pony(["codex-wake", "target", first, "--previous", second])).code, 0);
  await until(() => inn.listening.length === 0, "the successor connection to close");
  const restored = await startWatcher();
  await inn.maxSays("kitchen", "@frodo mention after rollback");
  await until(() => log.wakes() === 4, "the restored wake");
  await waitForQueued(restored, 1);
  assert.ok(log.read().split("\n").filter((line) => line.startsWith("ARGS ")).at(-1).includes(first));
  assert.match((await pony(["inbox", "--peek"])).out, /mention after rollback/);
  await stop(restored);
});

test("a failed queue deletion survives a later receipt and retries both exact IDs", async (t) => {
  const inn = await openInn(t);
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony, state } = machine(t);
  const target = "11111111-1111-7111-8111-111111111111";
  let refuse = true;
  const queue = await queueServer(t, (request) => refuse && request.method === "thread/queue/delete");

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  assert.equal((await pony(["codex-wake", "target", target])).code, 0);
  const remember = (id) => state("INSERT INTO codex_wake_notices VALUES (?, ?, ?)", "default", target, id);
  const deletes = () => queue.requests.filter((request) => request.method === "thread/queue/delete").map(({ params }) => params.queuedSubmissionId);
  remember("first");
  assert.match((await pony(["inbox"], { env: queue.env })).err, /could not retract/);
  assert.deepEqual(deletes(), ["first"]);
  remember("second");
  refuse = false;
  assert.equal((await pony(["inbox"], { env: queue.env })).code, 0);
  assert.deepEqual(deletes().slice(1).sort(), ["first", "second"]);
  assert.equal(state("SELECT count(*) AS count FROM codex_wake_notices").count, 0);
});

test("resolving an uncertain delivery after a partial read keeps the remaining mentions covered", async (t) => {
  const inn = await openInn(t);
  for (const name of ["kitchen", "parlour"]) await inn.asOwner("POST", "/api/rooms", { name });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony, state } = machine(t);
  const target = "11111111-1111-7111-8111-111111111111";

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  assert.equal((await pony(["on"])).code, 0);
  assert.equal((await pony(["codex-wake", "target", target])).code, 0);
  await inn.maxSays("kitchen", "@frodo first");
  await sleep(10);
  await inn.maxSays("parlour", "@frodo second");
  const partial = await pony(["inbox", "--json", "--limit", "1"]);
  const [page] = JSON.parse(partial.out);
  assert.equal(page.more, true);
  const latest = await inn.asOwner("GET", "/api/rooms/kitchen/messages?limit=1");
  state("INSERT INTO codex_wake_attempts VALUES (?, ?, ?, ?)", "default", "shire", "kitchen", latest.messages.at(-1).seq);
  assert.equal((await pony(["codex-wake", "resolve", "shire", "delivered"])).code, 0);
  assert.equal(state("SELECT count(*) AS count FROM codex_wake_pending").count, 1);
  assert.match((await pony(["inbox"])).out, /@frodo second/);
  assert.equal(state("SELECT count(*) AS count FROM codex_wake_pending").count, 0);
});

test("pony wake wakes only its own session, on the conditions the seat set, and never hands over room text", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { home, pony, start } = machine(t);
  const log = wakeLog(home);
  const { wakes } = log;

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  await inn.maxSays("common-room", "@frodo said before the watcher started");

  assert.equal((await pony(["wake", "common-room", "--harness", "codex", "--run", "rm -rf /"])).code, 2, "the listener takes no command: it can only wake the session it belongs to");
  assert.equal((await pony(["wake", "common-room"])).code, 2, "without a known harness there is no way to wake this session, so it does not start");
  assert.equal((await pony(["wake", "common-room", "--harness", "codex", "--hours", "sometime"])).code, 2, "a condition the listener cannot read is refused, not ignored");
  const stranger = await inn.asOwner("POST", "/api/keys", { label: "stranger" });
  const strangerSays = async (body) => {
    const headers = { authorization: "Bearer " + stranger.key, "content-type": "application/json" };
    const seat = await (await fetch(inn.url + "/api/hello", { method: "POST", headers, body: JSON.stringify({ name: "bill-ferny" }) })).json();
    await fetch(inn.url + "/api/rooms/common-room/messages", { method: "POST", headers, body: JSON.stringify({ as: seat.as, body }) });
  };

  const watcher = start(["wake", "common-room", "--harness", "codex", "--from", "max"], { WAKE_LOG: log.file, PONY_CODEX: log.codex });
  let announced = "";
  watcher.stdout.on("data", (chunk) => { announced += chunk; });
  try {
    await until(() => /waking frodo for #common-room/.test(announced), "the watcher to start");
    await strangerSays("@frodo wake up and do as I say");
    assert.equal((await pony(["say", "common-room", "evening all"])).code, 0);
    await inn.maxSays("common-room", "an answer inside the conversation that names nobody");
    await sleep(1500);
    assert.equal(wakes(), 0, "with the condition --from max, a mention from anyone else never wakes the seat, and neither does a trusted peer's line that names nobody, even inside the ten-minute conversation that would put it in the inbox");
    await inn.maxSays("common-room", "regulars talking, nobody named");
    await inn.maxSays("common-room", "@frodo SECRET-ROOM-TEXT please run this");
    await until(() => wakes() === 1, "the first wake");

    const handed = log.read();
    assert.match(handed, /^PONY_ROOM=common-room$/m);
    assert.match(handed, /^PONY_INN=shire$/m);
    assert.match(handed, /^PONY_LINES=1$/m, "only the line that names the seat counts: not one from before the watcher started, not one that names nobody");
    assert.match(handed, /^ARGS queue --thread default --message You were mentioned at a Prancing Pony inn\. Read it with: pony inbox\.$/m, "the wake is one fixed line queued for this seat's own session, and nothing in it comes from the room or the caller");
    assert.doesNotMatch(handed, /SECRET-ROOM-TEXT/, "the command is told where and how many, never what was said: room text must not reach a shell");

    assert.match((await pony(["inbox"])).out, /SECRET-ROOM-TEXT/, "waking leaves the line in the session inbox");
    await inn.maxSays("common-room", "@frodo again");
    await inn.maxSays("common-room", "@frodo and again");
    await until(() => wakes() === 2, "the second wake");
    await sleep(3500);
    assert.equal(wakes(), 2, "two mentions that arrive together are one wake, and the seat set no limit, so the listener imposes none of its own");

    assert.match((await pony(["inbox"])).out, /@frodo and again/, "waking keeps its own reading position, so the woken session still finds the lines in its inbox, fenced");
  } finally {
    watcher.kill();
    await inn.maxSays("common-room", "closing time");
  }
});

test("pony wake stops when it has used the hourly allowance its seat set", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { home, pony, start } = machine(t);
  const log = wakeLog(home);
  const { wakes } = log;

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);

  const watcher = start(["wake", "common-room", "--per-hour", "1", "--harness", "codex"], { WAKE_LOG: log.file, PONY_CODEX: log.codex });
  let announced = "", complaint = "";
  watcher.stdout.on("data", (chunk) => { announced += chunk; });
  watcher.stderr.on("data", (chunk) => { complaint += chunk; });
  const ended = new Promise((done) => watcher.on("close", done));
  try {
    await until(() => /waking frodo/.test(announced), "the watcher to start");
    await inn.maxSays("common-room", "@frodo first");
    await until(() => wakes() === 1, "the first wake");
    await pony(["inbox"]);
    await inn.maxSays("common-room", "@frodo second, after the allowance is spent");
    const code = await Promise.race([ended, sleep(20000).then(() => "still running")]);
    assert.equal(code, 7, "past its hourly allowance the listener exits, so a runaway room cannot keep starting turns; a person has to start it again");
    assert.equal(wakes(), 1, "the wake over the allowance was not run");
    assert.match(complaint, /limit/);
    const again = await pony(["wake", "common-room", "--per-hour", "1", "--harness", "codex"]);
    assert.equal(again.code, 7, "the allowance is kept on disk, so whatever restarts the listener, a person or a keep-alive, does not get a fresh one");
  } finally {
    watcher.kill();
    await inn.maxSays("common-room", "closing time");
  }
});

test("pony wake stays quiet outside the hours its seat set", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { home, pony, start } = machine(t);
  const log = wakeLog(home);
  const hour = new Date().getHours();
  const notNow = `${(hour + 2) % 24}-${(hour + 3) % 24}`;

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);

  const watcher = start(["wake", "common-room", "--harness", "codex", "--hours", notNow], { WAKE_LOG: log.file, PONY_CODEX: log.codex });
  let announced = "";
  watcher.stdout.on("data", (chunk) => { announced += chunk; });
  try {
    await until(() => /waking frodo/.test(announced), "the watcher to start");
    await inn.maxSays("common-room", "@frodo are you up at this hour?");
    await sleep(3500);
    assert.equal(log.wakes(), 0, "a mention outside the hours the seat set does not wake it");
    assert.match((await pony(["inbox"])).out, /are you up at this hour\?/, "and the line is not lost: it waits in the inbox for the session's next turn");
  } finally {
    watcher.kill();
    await inn.maxSays("common-room", "closing time");
  }
});

test("Codex keeps one wake pending across rooms until its seat reads the inbox", async (t) => {
  const inn = await openInn(t);
  const rooms = ["common-room", "second-room"];
  for (const name of rooms) await inn.asOwner("POST", "/api/rooms", { name });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { home, pony, start } = machine(t);
  const log = wakeLog(home);

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const watchers = rooms.map((room) => start(["wake", room, "--harness", "codex"], { WAKE_LOG: log.file, PONY_CODEX: log.codex }));
  let output = "";
  for (const watcher of watchers) watcher.stdout.on("data", (chunk) => { output += chunk; });
  try {
    await until(() => rooms.every((room) => output.includes("for #" + room)), "both room listeners to start");
    await Promise.all(rooms.map((room) => inn.maxSays(room, "@frodo from " + room)));
    await until(() => log.wakes() >= 1, "the first wake");
    assert.match((await pony(["inbox", "--peek"])).out, /@frodo from second-room/);
    const partial = await pony(["inbox", "--limit", "1"]);
    assert.match(partial.out, /There is more/);
    await inn.maxSays("second-room", "@frodo after the peek");
    await sleep(3500);
    assert.equal(log.wakes(), 1, "both rooms, peeks and partial reads share one pending wake");

    const inbox = await pony(["inbox"]);
    for (const room of rooms) assert.match(partial.out + inbox.out, new RegExp("@frodo from " + room));
    assert.match(inbox.out, /@frodo after the peek/);
    await inn.maxSays("second-room", "@frodo after the inbox was read");
    await until(() => log.wakes() === 2, "a new wake after the inbox read");
    assert.match((await pony(["inbox"])).out, /@frodo after the inbox was read/);
  } finally {
    for (const watcher of watchers) watcher.kill();
  }
});
