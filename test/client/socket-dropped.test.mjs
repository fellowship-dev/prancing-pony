import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine, wakeLog, until, sleep } from "../client-helpers.mjs";

const ROOM = "common-room";
const LINE_THAT_NAMES_FRODO = "@frodo supper is ready";
const WATCHED_WHILE_EVERY_SOCKET_DROPS_MS = 4000;
const MOST_READS_AFTER_ARRIVING_WHILE_EVERY_SOCKET_DROPS = 1;
const MOST_SOCKETS_ASKED_FOR_WHILE_EVERY_SOCKET_DROPS = 4;
const A_SOCKET_DROPPED_ONCE_IS_HELD_AGAIN_INSIDE_MS = 5000;

const COMMANDS_THAT_HOLD_A_SOCKET = [
  { name: "pony read --wait", args: ["read", ROOM, "--wait", "10"], readsOnArriving: 1, heard: ({ seen }) => seen.out.includes(LINE_THAT_NAMES_FRODO) },
  { name: "pony wait", args: ["wait", ROOM, "--for", "1"], readsOnArriving: 1, heard: ({ seen }) => seen.code === 0 && seen.out.includes(LINE_THAT_NAMES_FRODO) },
  { name: "pony watch", args: ["watch", ROOM], readsOnArriving: 1, heard: ({ seen }) => seen.out.includes(LINE_THAT_NAMES_FRODO) },
  { name: "pony wake", args: ["wake", ROOM, "--harness", "codex"], readsOnArriving: 2, heard: ({ log }) => log.wakes() === 1 },
];

async function seated(t, dropsTheSocket) {
  const inn = await openInn(t, {}, { dropsTheSocket });
  await inn.asOwner("POST", "/api/rooms", { name: ROOM });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { home, pony, start } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  assert.equal((await pony(["read", ROOM])).code, 0, "a first read sets where frodo has read up to");
  const log = wakeLog(home);
  const from = inn.asked.length;
  const asked = () => inn.asked.slice(from);
  const reads = () => asked().filter((request) => request.startsWith(`GET /api/rooms/${ROOM}/messages`));
  const socketsAskedFor = () => asked().filter((request) => request.startsWith("UPGRADE "));
  const run = (args) => {
    const child = start(args, { WAKE_LOG: log.file, PONY_CODEX: log.codex });
    const seen = { out: "", err: "", code: undefined };
    child.stdout.on("data", (chunk) => { seen.out += chunk; });
    child.stderr.on("data", (chunk) => { seen.err += chunk; });
    child.on("close", (code) => { seen.code = code; });
    child.stdin.on("error", () => {});
    child.stdin.end();
    t.after(() => child.kill());
    return { seen, log };
  };
  return { inn, reads, socketsAskedFor, run };
}

for (const command of COMMANDS_THAT_HOLD_A_SOCKET) {
  test(`${command.name}, at an inn that opens every socket and drops it at once, reads at most once more than on arriving and asks for few sockets`, async (t) => {
    const { reads, socketsAskedFor, run } = await seated(t, () => true);
    run(command.args);
    await until(() => reads().length >= command.readsOnArriving, `${command.name} to read on arriving`);
    await sleep(WATCHED_WHILE_EVERY_SOCKET_DROPS_MS);
    const readsAfterArriving = reads().length - command.readsOnArriving;
    assert.ok(readsAfterArriving <= MOST_READS_AFTER_ARRIVING_WHILE_EVERY_SOCKET_DROPS, `a socket that drops as it opens is no socket held, so the room is read no sooner than every two minutes; in ${WATCHED_WHILE_EVERY_SOCKET_DROPS_MS} ms it was read ${readsAfterArriving} times after arriving, and at most ${MOST_READS_AFTER_ARRIVING_WHILE_EVERY_SOCKET_DROPS} is allowed, for the first socket that drops`);
    assert.ok(socketsAskedFor().length <= MOST_SOCKETS_ASKED_FOR_WHILE_EVERY_SOCKET_DROPS, `and it asks for a socket again more and more slowly; in ${WATCHED_WHILE_EVERY_SOCKET_DROPS_MS} ms it asked for ${socketsAskedFor().length}, and at most ${MOST_SOCKETS_ASKED_FOR_WHILE_EVERY_SOCKET_DROPS} are allowed`);
  });

  test(`${command.name}, at an inn that drops its first socket and holds the second, is soon listening again and hears a new line through the socket`, async (t) => {
    const { inn, reads, socketsAskedFor, run } = await seated(t, (nth) => nth === 1);
    const started = Date.now();
    const running = run(command.args);
    await until(() => socketsAskedFor().length === 2 && inn.listening.length === 1, `${command.name} to hold a second socket`);
    assert.ok(Date.now() - started < A_SOCKET_DROPPED_ONCE_IS_HELD_AGAIN_INSIDE_MS, `one socket that drops does not keep it away for long: the second was held after ${Date.now() - started} ms`);
    await until(() => reads().length >= command.readsOnArriving, `${command.name} to read on arriving`);
    await inn.maxSays(ROOM, LINE_THAT_NAMES_FRODO);
    await until(() => command.heard(running), `${command.name} to hear the line the second socket rang for`);
    assert.equal(socketsAskedFor().length, 2, "and it asked for no third socket while the second held");
  });
}
