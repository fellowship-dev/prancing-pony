import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WORKS = "works";
const SHAPES = ["line", "contract"];

async function innWithWork(side = "") {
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
  const sam = await seat("sam", "samwise");
  await call("POST", "/api/pints/brew", OWNER, { pints: 40 });
  const at = (who, path, body = {}) => call("POST", `/api/rooms/${WORKS}/contracts${path}`, who.key, { as: who.as, ...body });
  const proposes = async (title) => (await at(sam, "", { title })).data;
  const job = async (id) => (await call("GET", `/api/rooms/${WORKS}/contracts`, OWNER)).data.contracts.find((found) => found.id === id);
  const says = (body) => call("POST", `/api/rooms/${WORKS}/messages`, sam.key, { as: sam.as, body });
  const everyRecord = async () => (await call("GET", `/api/rooms/${WORKS}/messages?after=0&limit=200`, OWNER)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const takesIn = async (records) => assert.equal((await call("POST", `/api/rooms/${WORKS}/import`, OWNER, { records })).data.rejected, 0);
  const directory = env.DIRECTORY.get("directory");
  const ledger = directory.sql;
  const claimByNumber = (number, nick, holder) => ledger.exec("INSERT OR REPLACE INTO contract_claims (room, contract, nick, holder) VALUES (?, ?, ?, ?)", WORKS, number, nick, holder);
  const waitByNumber = (number, holder) => ledger.exec("INSERT OR REPLACE INTO awaiting_judgement (room, contract, holder) VALUES (?, ?, ?)", WORKS, number, holder);
  const claimsByNumber = () => ledger.exec("SELECT contract, nick FROM contract_claims WHERE room = ? ORDER BY contract, nick", WORKS).toArray().map((row) => [row.contract, row.nick]);
  const waitsByNumber = () => ledger.exec("SELECT contract, holder FROM awaiting_judgement WHERE room = ? ORDER BY contract, holder", WORKS).toArray().map((row) => [row.contract, row.holder]);
  const claimsById = () => ledger.exec("SELECT job, nick FROM job_claims WHERE room = ? ORDER BY job, nick", WORKS).toArray().map((row) => [row.job, row.nick]);
  return { call, at, nob, sam, proposes, job, says, everyRecord, takesIn, room: env.ROOMS.get(WORKS), directory, ledger, claimByNumber, waitByNumber, claimsByNumber, claimsById, waitsByNumber };
}

test("the inn's ledger says who took a job whether its number is given as line or as contract", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  const yard = await inn.proposes("Sweep the yard");
  assert.equal((await inn.at(inn.sam, `/${door.code}/claim`)).status, 200);
  inn.claimByNumber(door.line, "pippin", "pip");
  inn.claimByNumber(yard.line, "meriadoc", "merry");
  const both = { samwise: "sam", pippin: "pip" };
  for (const shape of SHAPES) {
    assert.deepEqual([shape, await inn.directory.whoTook({ room: WORKS, id: door.id, [shape]: door.line })], [shape, both]);
    assert.deepEqual([shape, await inn.directory.whoTook({ room: WORKS, id: yard.id, [shape]: yard.line })], [shape, { meriadoc: "merry" }]);
  }
  assert.deepEqual(await inn.directory.whoTook({ room: WORKS, id: door.id, line: door.line, contract: yard.line }), both, "given both, line is the one read");
});

test("letting a job go clears the claim kept by number whether the number is given as line or as contract", async () => {
  for (const shape of SHAPES) {
    const inn = await innWithWork();
    const door = await inn.proposes("Mend the stable door");
    const yard = await inn.proposes("Sweep the yard");
    for (const number of [door.line, yard.line]) {
      inn.claimByNumber(number, "samwise", "sam");
      inn.claimByNumber(number, "pippin", "pip");
    }
    await inn.directory.workWasLetGo({ room: WORKS, id: door.id, [shape]: door.line, nick: "samwise" });
    assert.deepEqual([shape, inn.claimsByNumber()], [shape, [[door.line, "pippin"], [yard.line, "pippin"], [yard.line, "samwise"]]], "that name's claim on that job, and no other");
  }
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  const yard = await inn.proposes("Sweep the yard");
  for (const number of [door.line, yard.line]) inn.claimByNumber(number, "samwise", "sam");
  await inn.directory.workWasLetGo({ room: WORKS, id: door.id, line: door.line, contract: yard.line, nick: "samwise" });
  assert.deepEqual(inn.claimsByNumber(), [[yard.line, "samwise"]], "given both, line is the one read");
});

test("a judgement clears the wait kept by number whether the number is given as line or as contract", async () => {
  for (const shape of SHAPES) {
    const inn = await innWithWork();
    const door = await inn.proposes("Mend the stable door");
    const yard = await inn.proposes("Sweep the yard");
    for (const number of [door.line, yard.line]) inn.waitByNumber(number, "sam");
    await inn.directory.workWasJudged({ room: WORKS, id: door.id, [shape]: door.line });
    assert.deepEqual([shape, inn.waitsByNumber()], [shape, [[yard.line, "sam"]]], "that job's wait, and not the other's");
  }
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  const yard = await inn.proposes("Sweep the yard");
  for (const number of [door.line, yard.line]) inn.waitByNumber(number, "sam");
  await inn.directory.workWasJudged({ room: WORKS, id: door.id, line: door.line, contract: yard.line });
  assert.deepEqual(inn.waitsByNumber(), [[yard.line, "sam"]], "given both, line is the one read");
});

const asBeforeLine = ({ line, ...job }) => ({ ...job, contract: line });

test("a job let go in a room still running the code that answered contract and no line has its claim kept by that number cleared", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  const yard = await inn.proposes("Sweep the yard");
  const releaseAsNow = inn.room.release.bind(inn.room);
  inn.room.release = async (...given) => {
    const answered = await releaseAsNow(...given);
    return answered.error ? answered : asBeforeLine(answered);
  };
  assert.equal((await inn.at(inn.sam, `/${door.code}/claim`)).status, 200);
  for (const number of [door.line, yard.line]) inn.claimByNumber(number, "samwise", "sam");
  const released = await inn.at(inn.sam, `/${door.code}/release`);
  assert.deepEqual([released.status, released.data.line, "contract" in released.data], [200, door.line, false], "the number the older room called contract goes out as line");
  assert.deepEqual([inn.claimsById(), inn.claimsByNumber()], [[], [[yard.line, "samwise"]]], "and the claim kept by that number is cleared, and no other job's");
});

test("a room asked for a job by name still gives its number as contract beside line, for the doors of the deploy before, and no answer at a door carries contract", async () => {
  const inn = await innWithWork();
  await inn.says("the ponies are fed");
  const door = await inn.proposes("Mend the stable door");
  assert.equal("contract" in door, false);
  const named = await inn.room.contractNamed(door.code);
  assert.deepEqual([named.id, named.line, named.contract], [door.id, door.line, door.line]);
  const { contract, ...asAtADoor } = named;
  assert.deepEqual(asAtADoor, await inn.job(door.id), "without contract it is the job as the list gives it");
  assert.deepEqual(await inn.room.contractNamed("abcdefab"), { error: "no such contract", status: 404 });

  assert.equal((await inn.at(inn.sam, `/${door.code}/claim`)).status, 200);
  inn.ledger.exec("DELETE FROM job_claims");
  const takenAgain = await inn.at(inn.sam, `/${door.code}/claim`);
  assert.equal(takenAgain.status, 200, "a taker with no key on record takes it again and is answered with the job as it stands");
  assert.deepEqual(takenAgain.data, await inn.job(door.id));
  assert.deepEqual([takenAgain.data.line, takenAgain.data.code, takenAgain.data.id, "contract" in takenAgain.data], [door.line, door.code, door.id, false]);
});

test("a room that takes in a judgement made on another host names the job judged with its number as line and as contract", async () => {
  const west = await innWithWork("-west");
  const east = await innWithWork("-east");
  const door = await east.proposes("Mend the stable door");
  await west.says("the ponies are fed");
  await west.takesIn(await east.everyRecord());
  await west.at(west.nob, `/${door.code}/value`, { pints: 4 });
  await west.at(west.sam, `/${door.code}/claim`);
  await west.at(west.sam, `/${door.code}/proof`, { body: "new hinges" });
  const onWest = await west.job(door.id);
  await east.takesIn(await west.everyRecord());
  assert.equal((await east.at(east.nob, `/${door.code}/cancel`, { body: "no need" })).status, 200);
  const taken = await west.room.importVerifiedRecords(await east.everyRecord(), WORKS);
  assert.deepEqual(taken.judgedElsewhere, [{ id: door.id, line: onWest.line, contract: onWest.line }]);
});

test("every step the room answers the doors with still carries the job's number as contract beside line, and the door gives line alone", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  const yard = await inn.proposes("Sweep the yard");
  const butterbur = (await inn.call("POST", "/api/hello", OWNER, { name: "butterbur" })).data;
  const max = { key: OWNER, as: butterbur.as };
  const fromTheRoom = [];
  for (const step of ["value", "claim", "release", "prove", "reject", "accept", "cancel"]) {
    const asNow = inn.room[step].bind(inn.room);
    inn.room[step] = async (...given) => {
      const answered = await asNow(...given);
      fromTheRoom.push([step, answered]);
      return answered;
    };
  }
  const atTheDoor = [];
  const does = async (who, job, step, body) => {
    const answered = await inn.at(who, `/${job.code}/${step}`, body);
    assert.deepEqual([step, answered.status], [step, 200]);
    atTheDoor.push([step, answered.data.line, "contract" in answered.data]);
  };
  await does(inn.nob, door, "value", { pints: 4 });
  await does(inn.sam, door, "claim");
  await does(inn.sam, door, "release");
  await does(inn.sam, door, "claim");
  await does(inn.sam, door, "proof", { body: "new hinges" });
  await does(max, door, "reject", { body: "it still creaks" });
  await does(inn.sam, door, "proof", { body: "oiled" });
  await does(max, door, "accept");
  await does(inn.nob, yard, "cancel", { body: "the rain did it" });

  const numbers = [door.line, door.line, door.line, door.line, door.line, door.line, door.line, door.line, yard.line];
  const steps = ["value", "claim", "release", "claim", "prove", "reject", "prove", "accept", "cancel"];
  assert.deepEqual(fromTheRoom.map(([step, answered]) => [step, (answered.accepted ?? answered).line, (answered.accepted ?? answered).contract]), steps.map((step, at) => [step, numbers[at], numbers[at]]));
  assert.deepEqual(atTheDoor, ["value", "claim", "release", "claim", "proof", "reject", "proof", "accept", "cancel"].map((step, at) => [step, numbers[at], false]));
  assert.equal((await inn.job(door.id)).state, "accepted");
});
