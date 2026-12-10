import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine, wakeLog, until, sleep } from "../client-helpers.mjs";

const LONG_AGO = Date.now() - 400 * 24 * 60 * 60 * 1000;

test("pony wake is not woken by old lines brought in, whatever they mention", async (t) => {
  const inn = await openInn(t, { IMPORT: "true" });
  await inn.asOwner("POST", "/api/rooms", { name: "general" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "ana" });
  const { home, pony, start } = machine(t);
  const log = wakeLog(home);

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "office", "--name", "ana"])).code, 0);
  const watcher = start(["wake", "general", "--harness", "codex"], { WAKE_LOG: log.file, PONY_CODEX: log.codex });
  let announced = "";
  watcher.stdout.on("data", (chunk) => { announced += chunk; });
  try {
    await until(() => /waking ana for #general/.test(announced), "the watcher to start");
    await inn.asOwner("POST", "/api/rooms/general/old-lines", { source: "slack", lines: [
      { key: "C1:1", ts: LONG_AGO, nick: "dora", body: "@ana the notes, please" },
      { key: "C1:2", ts: LONG_AGO + 60000, nick: "ben", body: "@all we meet at noon" },
    ] });
    await sleep(1500);
    assert.equal(log.wakes(), 0, "old lines brought in wake nobody");
    await inn.maxSays("general", "@ana the inn is open");
    await until(() => log.wakes() === 1, "the wake for a line said here");
    assert.match(log.read(), /^PONY_LINES=1$/m, "only the line said here counts");
  } finally {
    watcher.kill();
  }
});
