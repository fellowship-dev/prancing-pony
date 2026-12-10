import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine, wakeLog, until, sleep } from "../client-helpers.mjs";

const ROOM = "common-room";
const LINE_THAT_NAMES_FRODO = "@frodo supper is ready";
const QUIET_WHILE_A_SOCKET_IS_HELD_MS = 2500;
const WATCHED_INSIDE_THE_FLOOR_MS = 4000;

const COMMANDS_THAT_USED_TO_HOLD_A_READ = [
  {
    name: "pony read --wait",
    heldLong: ["read", ROOM, "--wait", "10"],
    heldBriefly: ["read", ROOM, "--wait", "3"],
    readsOnArriving: 1,
    endsBrieflyWith: 0,
    heard: ({ seen }) => seen.out.includes(LINE_THAT_NAMES_FRODO),
  },
  {
    name: "pony wait",
    readsWhenTheSocketSaysNothingWasMissed: 0,
    heldLong: ["wait", ROOM, "--for", "1"],
    heldBriefly: ["wait", ROOM, "--for", "0.05"],
    readsOnArriving: 1,
    endsBrieflyWith: 6,
    heard: ({ seen }) => seen.code === 0 && seen.out.includes(LINE_THAT_NAMES_FRODO),
  },
  {
    name: "pony watch",
    readsWhenTheSocketSaysNothingWasMissed: 0,
    heldLong: ["watch", ROOM],
    heldBriefly: ["watch", ROOM],
    readsOnArriving: 1,
    heard: ({ seen }) => seen.out.includes(LINE_THAT_NAMES_FRODO),
  },
  {
    name: "pony wake",
    heldLong: ["wake", ROOM, "--harness", "codex"],
    heldBriefly: ["wake", ROOM, "--harness", "codex"],
    readsOnArriving: 2,
    heard: ({ log }) => log.wakes() === 1,
  },
];

async function seated(t, { sockets }) {
  const inn = await openInn(t, {}, { sockets });
  await inn.asOwner("POST", "/api/rooms", { name: ROOM });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { home, pony, start } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  assert.equal((await pony(["read", ROOM])).code, 0, "a first read sets where frodo has read up to");
  const log = wakeLog(home);
  const from = inn.asked.length;
  const asked = () => inn.asked.slice(from);
  const reads = () => asked().filter((request) => request.startsWith(`GET /api/rooms/${ROOM}/messages`));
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
  return { inn, asked, reads, run };
}

const withWait = (requests) => requests.filter((request) => /[?&]wait=/.test(request));

for (const command of COMMANDS_THAT_USED_TO_HOLD_A_READ) {
  test(`${command.name} asks the inn nothing with wait on it, though the inn offers no socket`, async (t) => {
    const { asked, reads, run } = await seated(t, { sockets: false });
    run(command.heldBriefly);
    await until(() => reads().length >= command.readsOnArriving, `${command.name} to read on arriving`);
    await sleep(1000);
    assert.deepEqual(withWait(asked()), [], "a read that waits keeps the room awake for as long as it waits; the client asks for none");
  });

  test(`${command.name} holds a socket where the inn offers one, asks nothing while the room is quiet and hears a new line through the socket`, async (t) => {
    const { inn, asked, reads, run } = await seated(t, { sockets: true });
    const running = run(command.heldLong);
    await until(() => inn.listening.length === 1, `${command.name} to hold a socket to the room`);
    const readsOnArriving = command.readsWhenTheSocketSaysNothingWasMissed ?? command.readsOnArriving;
    await until(() => reads().length >= readsOnArriving, `${command.name} to read on arriving`);
    await sleep(QUIET_WHILE_A_SOCKET_IS_HELD_MS);
    assert.equal(reads().length, readsOnArriving, "while it holds a socket and nobody speaks, it does not read again; a socket opened with after that says nothing was missed needs no read at all");
    await inn.maxSays(ROOM, LINE_THAT_NAMES_FRODO);
    await until(() => command.heard(running), `${command.name} to hear the line the socket rang for`);
    assert.deepEqual(withWait(asked()), [], "and none of what it asked had wait on it");
  });

  test(`${command.name}, where the inn offers no socket, reads once on arriving and not again inside the floor`, async (t) => {
    const { inn, reads, run } = await seated(t, { sockets: false });
    const running = run(command.heldBriefly);
    await until(() => reads().length >= command.readsOnArriving, `${command.name} to read on arriving`);
    await inn.maxSays(ROOM, LINE_THAT_NAMES_FRODO);
    await sleep(WATCHED_INSIDE_THE_FLOOR_MS);
    assert.equal(reads().length, command.readsOnArriving, "with no socket to ring, it does not ask again for as long as it was watched here, which is well inside the floor of two minutes");
    assert.equal(command.heard(running), false, "so a line said after it read is not heard inside the floor");
    if (command.endsBrieflyWith !== undefined) assert.equal(running.seen.code, command.endsBrieflyWith, "and it still ends when its time is up, with the exit code it always had");
  });
}
