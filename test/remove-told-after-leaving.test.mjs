import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";

const SAYS_WHO_REMOVED = (by, name) => `${by}: 🚪 removes ${name} from the inn`;

async function anInn() {
  const env = makeEnv();
  const call = serverOn(env);
  for (const name of ["lobby", "yard", "attic"]) await call("POST", "/api/rooms", OWNER, { name });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, ...me };
  };
  const says = (who, room, body) => call("POST", `/api/rooms/${room}/messages`, who.key, { as: who.as, body });
  const reads = (who, room) => call("GET", `/api/rooms/${room}/messages?as=${encodeURIComponent(who.as)}`, who.key);
  const leaves = (who, room) => call("POST", `/api/rooms/${room}/leave`, who.key, { as: who.as });
  const remove = async (who, name) => {
    const answered = await call("POST", "/api/people/remove", who.key, { as: who.as, name });
    await settle();
    return answered;
  };
  const lines = async (room) => (await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages.map((line) => `${line.nick}: ${line.body}`);
  const here = async (room) => (await call("GET", `/api/rooms/${room}/who`, OWNER)).data.here.map((person) => person.nick);
  const failsOnceToTell = (name) => {
    const room = env.ROOMS.get(env.ROOMS.idFromName(name));
    const inItsTurn = room.sayWhoWasRemoved.bind(room);
    room.sayWhoWasRemoved = async () => {
      room.sayWhoWasRemoved = inItsTurn;
      throw new Error("the room fell over");
    };
  };
  return { call, says, reads, leaves, remove, lines, here, failsOnceToTell, nob: await seat("nob", "nob", ["moderator"]), rosie: await seat("rosie", "rosie", ["moderator"]), pip: await seat("pip", "pippin") };
}

test("a room someone spoke in and then left is told when they are removed; a room they only read and left, and one they never entered, are not", async () => {
  const { call, says, reads, leaves, remove, lines, here, nob, pip } = await anInn();
  assert.equal((await says(pip, "lobby", "elevenses at eleven")).status, 201);
  await reads(pip, "yard");
  for (const room of ["lobby", "yard"]) assert.deepEqual((await leaves(pip, room)).data, { left: true }, `pippin leaves the ${room}`);
  assert.deepEqual(await here("lobby"), [], "having left, they are not shown in the room");

  const removal = await remove(nob, "pippin");
  assert.deepEqual([removal.status, removal.data.removed, removal.data.by], [200, "pippin", "nob"], JSON.stringify(removal.data));
  assert.equal((await call("GET", "/api/rooms", pip.key)).status, 401, "their key is refused");
  assert.deepEqual(await lines("lobby"), ["pippin: elevenses at eleven", SAYS_WHO_REMOVED("nob", "pippin")], "the room that holds a line of theirs is told, though they had left it");
  assert.deepEqual(await lines("yard"), [], "a room they only read and then left keeps no trace of them and is not told");
  assert.deepEqual(await lines("attic"), [], "a room they never entered is not told");
  assert.deepEqual(await here("lobby"), [], "and telling the room puts neither of them in it");
});

test("removing someone a second time tells no room twice, whoever asks, even a room they had spoken in and left", async () => {
  const { says, reads, leaves, remove, lines, nob, rosie, pip } = await anInn();
  await says(pip, "lobby", "elevenses at eleven");
  await leaves(pip, "lobby");
  await reads(pip, "yard");
  const once = await remove(nob, "pippin");
  for (const who of [nob, rosie]) assert.deepEqual((await remove(who, "pippin")).data, once.data, "the removal that stands is the answer");
  assert.deepEqual(await lines("lobby"), ["pippin: elevenses at eleven", SAYS_WHO_REMOVED("nob", "pippin")]);
  assert.deepEqual(await lines("yard"), [SAYS_WHO_REMOVED("nob", "pippin")]);
});

test("when one room cannot be told the others still are, the answer says the removal stands and asks for it again, and asking again tells the room that was missed and no other", async () => {
  const { call, says, remove, lines, failsOnceToTell, nob, rosie, pip } = await anInn();
  for (const room of ["attic", "lobby", "yard"]) await says(pip, room, `in the ${room}`);
  failsOnceToTell("lobby");

  const first = await remove(nob, "pippin");
  assert.deepEqual([first.status, /is removed and their key is refused, but a room could not be told; remove them again/.test(first.data.error)], [503, true], JSON.stringify(first.data));
  assert.equal((await call("GET", "/api/rooms", pip.key)).status, 401, "the key is refused all the same");
  assert.deepEqual(await lines("attic"), ["pippin: in the attic", SAYS_WHO_REMOVED("nob", "pippin")], "the room before the one that failed is told");
  assert.deepEqual(await lines("lobby"), ["pippin: in the lobby"], "the room that failed is not");
  assert.deepEqual(await lines("yard"), ["pippin: in the yard", SAYS_WHO_REMOVED("nob", "pippin")], "and the room after it is told too");

  const again = await remove(rosie, "pippin");
  assert.deepEqual([again.status, again.data.removed, again.data.by], [200, "pippin", "nob"], JSON.stringify(again.data));
  assert.deepEqual(await lines("lobby"), ["pippin: in the lobby", SAYS_WHO_REMOVED("nob", "pippin")], "the room that was missed is told, by whoever removed them");
  assert.deepEqual(await lines("attic"), ["pippin: in the attic", SAYS_WHO_REMOVED("nob", "pippin")], "and the rooms already told are not told again");
  assert.deepEqual(await lines("yard"), ["pippin: in the yard", SAYS_WHO_REMOVED("nob", "pippin")]);
});
