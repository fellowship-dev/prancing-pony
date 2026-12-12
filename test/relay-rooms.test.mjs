import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OWNER, serverOn } from "./inn.mjs";
import { openInn, relayOnce } from "./client-helpers.mjs";
import { DM_ROOM_PREFIX } from "../src/directory.ts";

const NO_SUCH_ROOM = 404;

async function twoHosts(t) {
  const first = await openInn(t);
  const second = await openInn(t);
  const hostOf = async (inn) => {
    const call = serverOn(inn.env);
    const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
    const opens = async (room) => assert.equal((await call("POST", "/api/rooms", OWNER, { name: room })).status, 201);
    const says = async (room, body) => assert.equal((await call("POST", `/api/rooms/${room}/messages`, OWNER, { as: max.as, body })).status, 201);
    const saidIn = async (room) => {
      const read = await call("GET", `/api/rooms/${room}/messages`, OWNER);
      return read.status === 200 ? read.data.messages.map((line) => line.body) : read.status;
    };
    return { call, max, opens, says, saidIn };
  };
  return { first, second, atFirst: await hostOf(first), atSecond: await hostOf(second) };
}

async function threeRoomsOnTheFirstAndOneOnTheSecond(t) {
  const hosts = await twoHosts(t);
  for (const room of ["lobby", "cellar", "attic"]) {
    await hosts.atFirst.opens(room);
    await hosts.atFirst.says(room, `said in the ${room}`);
  }
  await hosts.atSecond.opens("yard");
  await hosts.atSecond.says("yard", "said in the yard");
  return hosts;
}

async function directMessagesOnTheFirst({ atFirst }) {
  const key = (await atFirst.call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = (await atFirst.call("POST", "/api/hello", key, { name: "samwise" })).data;
  assert.equal((await atFirst.call("POST", "/api/dm/setting", key, { as: sam.as, dms: "open" })).status, 200);
  const opened = await atFirst.call("POST", "/api/dm", OWNER, { as: atFirst.max.as, to: "samwise" });
  assert.match(String(opened.data.room), /^dm-[0-9a-f]{24}$/, `no direct messages were opened: ${JSON.stringify(opened)}`);
  await atFirst.says(opened.data.room, "between the two of us");
  return opened.data.room;
}

test("a relay told --rooms carries the rooms it names and no others, either way", async (t) => {
  const { first, second, atFirst, atSecond } = await threeRoomsOnTheFirstAndOneOnTheSecond(t);

  const relayed = await relayOnce(first, second, "--rooms", "lobby, #attic");

  assert.equal(relayed.code, 0, `the relay gave up: ${relayed.err}`);
  assert.equal(relayed.err, "", "it had nothing to complain of");
  assert.deepEqual(await atSecond.saidIn("lobby"), ["said in the lobby"], "the lobby was named and carried");
  assert.deepEqual(await atSecond.saidIn("attic"), ["said in the attic"], "the attic was named, with a # and a space, and carried");
  assert.equal(await atSecond.saidIn("cellar"), NO_SUCH_ROOM, "the cellar was not named and stayed on the first host");
  assert.equal(await atFirst.saidIn("yard"), NO_SUCH_ROOM, "the yard was not named and stayed on the second host");
});

test("a relay told no rooms carries every room, as it did", async (t) => {
  const { first, second, atFirst, atSecond } = await threeRoomsOnTheFirstAndOneOnTheSecond(t);

  const relayed = await relayOnce(first, second);

  assert.equal(relayed.code, 0, `the relay gave up: ${relayed.err}`);
  for (const room of ["lobby", "cellar", "attic"]) assert.deepEqual(await atSecond.saidIn(room), [`said in the ${room}`], `the ${room} was carried`);
  assert.deepEqual(await atFirst.saidIn("yard"), ["said in the yard"], "and the yard came the other way");
});

test("a relay told to carry direct messages refuses in words and carries nothing", async (t) => {
  const hosts = await threeRoomsOnTheFirstAndOneOnTheSecond(t);
  const between = await directMessagesOnTheFirst(hosts);

  const relayed = await relayOnce(hosts.first, hosts.second, "--rooms", `lobby,${between}`);

  assert.equal(relayed.code, 2, `the relay did not refuse: ${relayed.out} ${relayed.err}`);
  assert.equal(relayed.err, `${between}: direct messages are never carried, named or not; they stay on the host where they were said. Name only rooms in --rooms`);
  assert.equal(await hosts.atSecond.saidIn(between), NO_SUCH_ROOM, "the direct messages did not travel");
  assert.equal(await hosts.atSecond.saidIn("lobby"), NO_SUCH_ROOM, "and the relay did not start on the room named beside them");
});

test("a relay told a room neither host has says so, and still carries the rooms it was told that are there", async (t) => {
  const { first, second, atSecond } = await threeRoomsOnTheFirstAndOneOnTheSecond(t);

  const relayed = await relayOnce(first, second, "--rooms", "lobby,no-such-room");

  assert.equal(relayed.code, 1, `one round that left a named room uncarried should not end well: ${relayed.out} ${relayed.err}`);
  assert.equal(relayed.err, "neither host has a room named no-such-room that a relay carries, so nothing is carried for it: check the name in --rooms (a bounded room is never carried)");
  assert.deepEqual(await atSecond.saidIn("lobby"), ["said in the lobby"], "the lobby was carried all the same");
  assert.equal(await atSecond.saidIn("cellar"), NO_SUCH_ROOM, "and the rooms not named were not");
});

test("a relay told --rooms and no name says how it is used", async (t) => {
  const { first, second, atSecond } = await threeRoomsOnTheFirstAndOneOnTheSecond(t);

  for (const more of [["--rooms"], ["--rooms", ","]]) {
    const relayed = await relayOnce(first, second, ...more);
    assert.equal(relayed.code, 2, `${more.join(" ")}: ${relayed.out} ${relayed.err}`);
    assert.match(relayed.err, /^usage: .*\[--rooms <room>,<room>\]$/);
  }
  assert.equal(await atSecond.saidIn("lobby"), NO_SUCH_ROOM, "it did not fall back to carrying every room");
});

test("a relay told --rooms=lobby carries the lobby and no other room", async (t) => {
  const { first, second, atFirst, atSecond } = await threeRoomsOnTheFirstAndOneOnTheSecond(t);

  const relayed = await relayOnce(first, second, "--rooms=lobby");

  assert.equal(relayed.code, 0, `the relay gave up: ${relayed.err}`);
  assert.deepEqual(await atSecond.saidIn("lobby"), ["said in the lobby"], "the lobby was named and carried");
  assert.equal(await atSecond.saidIn("cellar"), NO_SUCH_ROOM, "the cellar was not named and stayed on the first host");
  assert.equal(await atFirst.saidIn("yard"), NO_SUCH_ROOM, "the yard was not named and stayed on the second host");
});

test("a relay told a flag it does not know says which and carries nothing", async (t) => {
  const { first, second, atSecond } = await threeRoomsOnTheFirstAndOneOnTheSecond(t);

  for (const more of [["--room", "lobby"], ["--room=lobby"], ["--rooms", "lobby", "--onse"]]) {
    const relayed = await relayOnce(first, second, ...more);
    const unknown = more.find((word) => word.startsWith("--") && word !== "--rooms");
    assert.equal(relayed.code, 2, `${more.join(" ")}: ${relayed.out} ${relayed.err}`);
    const [said, usage] = relayed.err.split("\n");
    assert.equal(said, `${unknown}: not a flag the relay knows, so it does not start`);
    assert.match(usage, /^usage: .*\[--rooms <room>,<room>\]$/);
  }
  assert.equal(await atSecond.saidIn("lobby"), NO_SUCH_ROOM, "it did not start, with every room or with one");
});

test("the relay, which runs on its own, knows direct messages by the prefix the inn gives them", () => {
  const relay = readFileSync(new URL("../bin/relay.mjs", import.meta.url), "utf8");
  assert.equal(relay.match(/^const DM_ROOM_PREFIX = "([^"]+)";$/m)?.[1], DM_ROOM_PREFIX);
});
