import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WORKS = "works";

async function innOf(side) {
  const env = makeEnv({ PINTS: "true" });
  const call = serverOn(env);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: WORKS })).status, 201);
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: name + side })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: me.nick, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const sam = await seat("sam", "samwise");
  const at = (who, path, body = {}) => call("POST", `/api/rooms/${WORKS}/contracts${path}`, who.key, { as: who.as, ...body });
  const step = async (who, path, body = {}) => {
    const answered = await at(who, path, body);
    assert.ok(answered.status < 300, `${who.nick} was refused at ${path || "proposing"}: ${JSON.stringify(answered)}`);
    return answered.data;
  };
  const brews = async (pints) => assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints })).status, 201);
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  const numberOf = async (title) => (await call("GET", `/api/rooms/${WORKS}/contracts`, OWNER)).data.contracts.find((contract) => contract.title === title).contract;
  const everyRecord = async () => (await call("GET", `/api/rooms/${WORKS}/messages?after=0&limit=200`, OWNER)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const takesIn = async (records) => (await call("POST", `/api/rooms/${WORKS}/import`, OWNER, { records })).data;
  const room = env.ROOMS.get(env.ROOMS.idFromName(WORKS));
  return { nob, butterbur, sam, at, step, brews, tally, numberOf, everyRecord, takesIn, room };
}

test("a cancel carried in while a judge here accepts the same work waits for the accept, so the work's pints are paid once and not also returned to the cellar", async () => {
  const west = await innOf("-west");
  const east = await innOf("-east");
  await west.brews(5);
  const door = (await west.step(west.nob, "", { title: "Mend the stable door" })).contract;
  await west.step(west.nob, `/${door}/value`, { pints: 5 });
  await west.step(west.sam, `/${door}/claim`);
  await west.step(west.sam, `/${door}/proof`, { body: "new hinges" });
  assert.deepEqual(await east.takesIn(await west.everyRecord()), { added: 4, rejected: 0 });
  await east.step(east.nob, `/${await east.numberOf("Mend the stable door")}/cancel`, { body: "the stable burnt down" });
  const cancelled = (await east.everyRecord()).filter((record) => record.kind === "cancel");
  assert.equal(cancelled.length, 1);

  const { room } = west;
  const importAsTheRoomDoes = room.importVerifiedRecords.bind(room);
  let reachedTheRoom;
  const theCarryReachesTheRoom = new Promise((resolve) => { reachedTheRoom = resolve; });
  room.importVerifiedRecords = (...asked) => {
    const carriedIn = importAsTheRoomDoes(...asked);
    reachedTheRoom();
    return carriedIn;
  };
  const takersAsTheRoomFindsThem = room.takersOf.bind(room);
  let carried;
  room.takersOf = async (...asked) => {
    room.takersOf = takersAsTheRoomFindsThem;
    carried = west.takesIn(cancelled);
    await theCarryReachesTheRoom;
    return takersAsTheRoomFindsThem(...asked);
  };

  const accepted = await west.at(west.butterbur, `/${door}/accept`);
  assert.equal(accepted.status, 200, "the judge read the work as proven and the room had not yet taken the cancel in when it decided");
  assert.deepEqual(await carried, { added: 1, rejected: 0 }, "the cancel reached the room between the judge's reading and the judge's step, and is taken in after that step");
  assert.deepEqual((await west.everyRecord()).map((record) => record.kind).slice(-2), ["accept", "cancel"], "the room finished the judge's step before it took the carried cancel in");
  assert.equal((await west.room.contracts()).contracts.find((contract) => contract.contract === door).state, "accepted", "work accepted and paid here stays accepted once the cancel is taken in");
  assert.deepEqual(await west.tally(), { unit: "pints", cellar: 0, set_aside: 0, balances: { "samwise-west": 5 } }, "the pints set aside for the work went to its taker, and the carry returned none of them to the cellar");
});
