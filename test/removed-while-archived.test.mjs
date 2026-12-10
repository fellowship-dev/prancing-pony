import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";

const SAYS_WHO_REMOVED = (by, name) => `${by}: 🚪 removes ${name} from the inn`;
const SAYS_ARCHIVED = (by) => `${by}: 📦 archives this room: it leaves the room list and takes no new lines, and it can still be read`;
const SAYS_BROUGHT_BACK = (by) => `${by}: 📂 brings this room back from the archive`;

async function anInn() {
  const env = makeEnv();
  const call = serverOn(env);
  for (const name of ["lobby", "yard"]) await call("POST", "/api/rooms", OWNER, { name });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, label, ...me };
  };
  const at = (who, room, path, body = {}) => call("POST", `/api/rooms/${room}${path}`, who.key, { as: who.as, ...body });
  const says = (who, room, body) => at(who, room, "/messages", { body });
  const archive = (who, room) => at(who, room, "/archive");
  const unarchive = (who, room) => at(who, room, "/unarchive");
  const remove = async (who, name) => {
    const answered = await call("POST", "/api/people/remove", who.key, { as: who.as, name });
    await settle();
    return answered;
  };
  const records = async (room) => (await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages;
  const lines = async (room) => (await records(room)).map((line) => `${line.nick}: ${line.body}`);
  const here = async (room) => (await call("GET", `/api/rooms/${room}/who`, OWNER)).data.here.map((person) => person.nick);
  return {
    call, says, archive, unarchive, remove, records, lines, here,
    nob: await seat("nob", "nob", ["moderator"]), rosie: await seat("rosie", "rosie", ["moderator"]),
    sam: await seat("sam", "samwise"), pip: await seat("pip", "pippin"),
  };
}

test("someone removed while a room they spoke in is archived: the archived room takes no line then, and it is told once it is brought back, after the line that says so, and never a second time", async () => {
  const { call, says, archive, unarchive, remove, records, lines, here, nob, rosie, pip } = await anInn();
  for (const room of ["lobby", "yard"]) assert.equal((await says(pip, room, `in the ${room}`)).status, 201);
  assert.equal((await archive(nob, "lobby")).status, 200);

  const removal = await remove(nob, "pippin");
  assert.deepEqual([removal.status, removal.data.removed, removal.data.by], [200, "pippin", "nob"], `an archived room is not one that could not be told: ${JSON.stringify(removal.data)}`);
  assert.equal((await call("GET", "/api/rooms/lobby/messages", pip.key)).status, 401, "the removed key no longer reads the archived room");
  assert.deepEqual(await lines("lobby"), ["pippin: in the lobby", SAYS_ARCHIVED("nob")], "an archived room takes no new line, so it is not told while it is archived");
  assert.deepEqual(await lines("yard"), ["pippin: in the yard", SAYS_WHO_REMOVED("nob", "pippin")], "a room that is open is told at once");

  const back = await unarchive(rosie, "lobby");
  assert.deepEqual([back.status, back.data.unarchived, back.data.by, Object.keys(back.data).sort()], [200, "lobby", "rosie", ["at", "by", "unarchived"]], JSON.stringify(back.data));
  const told = ["pippin: in the lobby", SAYS_ARCHIVED("nob"), SAYS_BROUGHT_BACK("rosie"), SAYS_WHO_REMOVED("nob", "pippin")];
  assert.deepEqual(await lines("lobby"), told, "brought back, the room is told who was removed while it was put away, in a line said by whoever removed them");
  const said = (await records("lobby")).at(-1);
  assert.deepEqual([said.kind, said.ref], ["remove", JSON.stringify({ names: ["pippin"] })], "the line is the signed record a room open at the removal was given");
  assert.deepEqual(await here("lobby"), [], "whoever was removed is no longer shown in the room, and telling it puts the moderator who removed them in no room they were not in");
  assert.deepEqual(await lines("yard"), ["pippin: in the yard", SAYS_WHO_REMOVED("nob", "pippin")], "the room told at the removal is not told again");

  assert.deepEqual((await remove(rosie, "pippin")).data, removal.data, "removing them again is answered with the removal that stands");
  assert.deepEqual(await lines("lobby"), told, "and tells the room nothing more");
  assert.equal((await archive(rosie, "lobby")).status, 200);
  assert.equal((await unarchive(rosie, "lobby")).status, 200);
  assert.deepEqual(await lines("lobby"), [...told, SAYS_ARCHIVED("rosie"), SAYS_BROUGHT_BACK("rosie")], "put away and brought back once more, the room is not told a second time");
});

test("a room brought back is told of each person removed while it was archived who had spoken in it, in the order they were removed and each by whoever removed them, and of nobody who was never in it", async () => {
  const { says, archive, unarchive, remove, lines, nob, rosie, sam, pip } = await anInn();
  assert.equal((await says(pip, "lobby", "elevenses at eleven")).status, 201);
  assert.equal((await says(rosie, "lobby", "the kettle is on")).status, 201);
  assert.equal((await says(sam, "yard", "the gate sticks")).status, 201);
  assert.equal((await archive(nob, "lobby")).status, 200);

  assert.equal((await remove(nob, "samwise")).status, 200);
  assert.equal((await remove(rosie, "pippin")).status, 200);
  assert.equal((await remove(nob, "rosie")).status, 200);
  assert.equal((await unarchive(nob, "lobby")).status, 200);
  assert.deepEqual(await lines("lobby"), [
    "pippin: elevenses at eleven", "rosie: the kettle is on", SAYS_ARCHIVED("nob"), SAYS_BROUGHT_BACK("nob"),
    SAYS_WHO_REMOVED("rosie", "pippin"), SAYS_WHO_REMOVED("nob", "rosie"),
  ]);
  assert.deepEqual(await lines("yard"), ["samwise: the gate sticks", SAYS_WHO_REMOVED("nob", "samwise")], "the room that was open is told of the one who spoke there, and of nobody else");
});
