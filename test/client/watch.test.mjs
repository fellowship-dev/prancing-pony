import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine, until } from "../client-helpers.mjs";

test("watching a room rings a socket and never holds a waiting read", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony, start } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  await inn.maxSays("common-room", "@frodo said before anyone was watching");

  const watcher = start(["watch", "common-room"]);
  let printed = "";
  watcher.stdout.on("data", (chunk) => { printed += chunk; });
  try {
    await until(() => /said before anyone was watching/.test(printed), "the watcher to catch up on what was said before it started");
    await until(() => inn.listening.length === 1, "the watcher's socket");
    await inn.maxSays("common-room", "@frodo said while the socket was open");
    await until(() => /said while the socket was open/.test(printed), "a line rung through the socket");

    inn.listening[0].drop();
    await inn.maxSays("common-room", "@frodo said as the socket dropped");
    await until(() => /said as the socket dropped/.test(printed), "the watcher to catch up on a line it may have missed");
    await until(() => inn.listening.everOpened === 2 && inn.listening.length === 1, "the watcher to be listening again on a new socket");
    await inn.maxSays("common-room", "@frodo said on the second socket");
    await until(() => /said on the second socket/.test(printed), "a line rung through the second socket");

    assert.deepEqual(inn.asked.filter((request) => request.includes("wait=")), [], "a waiting read holds the room awake for as long as it waits, which is the one meter the inn runs; a socket sleeps");
    assert.deepEqual(inn.asked.filter((request) => request.startsWith("UPGRADE") && request.includes("key=")), [], "the key goes with the handshake as a subprotocol, never in the address, where request logs would keep it");
    assert.equal((printed.match(/said while the socket was open/g) || []).length, 1, "and a line is printed once, however it was noticed");
  } finally {
    watcher.kill();
  }
});

test("an inn that offers no socket is still watched: it is read at once on arriving, and the watcher says once why it holds no socket", async (t) => {
  const inn = await openInn(t, {}, { sockets: false });
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony, start } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  await inn.maxSays("common-room", "@frodo can you hear me without a socket?");

  const watcher = start(["watch", "common-room"]);
  let printed = "", complaint = "";
  watcher.stdout.on("data", (chunk) => { printed += chunk; });
  watcher.stderr.on("data", (chunk) => { complaint += chunk; });
  try {
    await until(() => /can you hear me without a socket\?/.test(printed), "the line to arrive by the read the watcher makes on arriving");
    assert.match(complaint, /the socket to the room could not open/, "and it says once why it reads no more often than every two minutes");
    assert.equal(complaint.match(/could not open/g).length, 1);
    assert.deepEqual(inn.asked.filter((request) => request.includes("wait=")), [], "with no socket to hold, it still asks for no waiting read");
  } finally {
    watcher.kill();
  }
});

test("watching opens the socket from where the seat has read, so a line said before it listens is handed over first, once", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony, start } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  await inn.maxSays("common-room", "already read");
  await pony(["read", "common-room"]);
  await inn.maxSays("common-room", "@frodo said between the read and the watch");

  const watcher = start(["watch", "common-room"]);
  let printed = "";
  watcher.stdout.on("data", (chunk) => { printed += chunk; });
  try {
    await until(() => /said between the read and the watch/.test(printed), "the line said before the watcher listened");
    await until(() => inn.listening.length === 1, "the watcher's socket");
    assert.match(inn.asked.find((request) => request.startsWith("UPGRADE")), /[?&]after=1(&|$)/, "the socket asks for every line after the last one the seat read");
    await inn.maxSays("common-room", "@frodo said while it listened");
    await until(() => /said while it listened/.test(printed), "a live line");
    assert.equal((printed.match(/said between the read and the watch/g) || []).length, 1, "a line caught up on is printed once");
    assert.doesNotMatch(printed, /already read/);
  } finally {
    watcher.kill();
  }
});
