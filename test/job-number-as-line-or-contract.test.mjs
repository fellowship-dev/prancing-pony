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
  return { call, at, nob, sam, proposes, job, says, everyRecord, takesIn, room: env.ROOMS.get(WORKS), directory, ledger, claimByNumber, waitByNumber, claimsByNumber, waitsByNumber };
}

test("the inn's ledger says who took a job whether its number is given as line or as contract", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  const yard = await inn.proposes("Sweep the yard");
  assert.equal((await inn.at(inn.sam, `/${door.code}/claim`)).status, 200);
  inn.claimByNumber(door.contract, "pippin", "pip");
  inn.claimByNumber(yard.contract, "meriadoc", "merry");
  const both = { samwise: "sam", pippin: "pip" };
  for (const shape of SHAPES) {
    assert.deepEqual([shape, await inn.directory.whoTook({ room: WORKS, id: door.id, [shape]: door.contract })], [shape, both]);
    assert.deepEqual([shape, await inn.directory.whoTook({ room: WORKS, id: yard.id, [shape]: yard.contract })], [shape, { meriadoc: "merry" }]);
  }
  assert.deepEqual(await inn.directory.whoTook({ room: WORKS, id: door.id, line: door.contract, contract: yard.contract }), both, "given both, line is the one read");
});

test("letting a job go clears the claim kept by number whether the number is given as line or as contract", async () => {
  for (const shape of SHAPES) {
    const inn = await innWithWork();
    const door = await inn.proposes("Mend the stable door");
    const yard = await inn.proposes("Sweep the yard");
    for (const number of [door.contract, yard.contract]) {
      inn.claimByNumber(number, "samwise", "sam");
      inn.claimByNumber(number, "pippin", "pip");
    }
    await inn.directory.workWasLetGo({ room: WORKS, id: door.id, [shape]: door.contract, nick: "samwise" });
    assert.deepEqual([shape, inn.claimsByNumber()], [shape, [[door.contract, "pippin"], [yard.contract, "pippin"], [yard.contract, "samwise"]]], "that name's claim on that job, and no other");
  }
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  const yard = await inn.proposes("Sweep the yard");
  for (const number of [door.contract, yard.contract]) inn.claimByNumber(number, "samwise", "sam");
  await inn.directory.workWasLetGo({ room: WORKS, id: door.id, line: door.contract, contract: yard.contract, nick: "samwise" });
  assert.deepEqual(inn.claimsByNumber(), [[yard.contract, "samwise"]], "given both, line is the one read");
});

test("a judgement clears the wait kept by number whether the number is given as line or as contract", async () => {
  for (const shape of SHAPES) {
    const inn = await innWithWork();
    const door = await inn.proposes("Mend the stable door");
    const yard = await inn.proposes("Sweep the yard");
    for (const number of [door.contract, yard.contract]) inn.waitByNumber(number, "sam");
    await inn.directory.workWasJudged({ room: WORKS, id: door.id, [shape]: door.contract });
    assert.deepEqual([shape, inn.waitsByNumber()], [shape, [[yard.contract, "sam"]]], "that job's wait, and not the other's");
  }
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  const yard = await inn.proposes("Sweep the yard");
  for (const number of [door.contract, yard.contract]) inn.waitByNumber(number, "sam");
  await inn.directory.workWasJudged({ room: WORKS, id: door.id, line: door.contract, contract: yard.contract });
  assert.deepEqual(inn.waitsByNumber(), [[yard.contract, "sam"]], "given both, line is the one read");
});

test("a room asked for a job by name gives its number as line and as contract, and no answer at a door gains line", async () => {
  const inn = await innWithWork();
  await inn.says("the ponies are fed");
  const door = await inn.proposes("Mend the stable door");
  const named = await inn.room.contractNamed(door.code);
  assert.deepEqual([named.id, named.contract, named.line], [door.id, door.contract, door.contract]);
  const { line, ...asAtADoor } = named;
  assert.deepEqual(asAtADoor, await inn.job(door.id), "beside line it is the job as the list gives it");
  assert.deepEqual(await inn.room.contractNamed("abcdefab"), { error: "no such contract", status: 404 });

  assert.equal((await inn.at(inn.sam, `/${door.code}/claim`)).status, 200);
  inn.ledger.exec("DELETE FROM job_claims");
  const takenAgain = await inn.at(inn.sam, `/${door.code}/claim`);
  assert.equal(takenAgain.status, 200, "a taker with no key on record takes it again and is answered with the job as it stands");
  assert.deepEqual(takenAgain.data, await inn.job(door.id));
  assert.equal("line" in takenAgain.data, false);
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
  assert.deepEqual(taken.judgedElsewhere, [{ id: door.id, contract: onWest.contract, line: onWest.contract }]);
});
