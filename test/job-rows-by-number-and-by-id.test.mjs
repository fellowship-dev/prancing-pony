import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WORKS = "works";
const BREWED = 40;
const OWN_WORK = "nobody judges their own work";

async function innWithWork() {
  const env = makeEnv({ PINTS: "true" });
  const call = serverOn(env);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: WORKS })).status, 201);
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: me.nick, tag });
    return { key, as: me.as, nick: me.nick, holder: label };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const merry = await seat("merry", "meriadoc", ["human"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  await call("POST", "/api/pints/brew", OWNER, { pints: BREWED });
  const at = (who, path, body = {}) => call("POST", `/api/rooms/${WORKS}/contracts${path}`, who.key, { as: who.as, ...body });
  const ledger = env.DIRECTORY.get("directory").sql;
  const job = async (id) => (await call("GET", `/api/rooms/${WORKS}/contracts`, OWNER)).data.contracts.find((found) => found.id === id);
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  const inAll = async () => {
    const { cellar, set_aside, balances } = await tally();
    return cellar + set_aside + Object.values(balances).reduce((sum, pints) => sum + pints, 0);
  };
  const earnedFor = (found) => ledger.exec("SELECT to_holder, pints FROM pint_ledger WHERE kind = 'earned' AND note = ? ORDER BY seq", `${WORKS} ${found.contract}`).toArray().map((row) => [row.to_holder, row.pints]);
  const rows = (found) => ({
    job_claims: ledger.exec("SELECT nick, holder FROM job_claims WHERE room = ? AND job = ? ORDER BY nick", WORKS, found.id).toArray().map((row) => [row.nick, row.holder]),
    contract_claims: ledger.exec("SELECT nick, holder FROM contract_claims WHERE room = ? AND contract = ? ORDER BY nick", WORKS, found.contract).toArray().map((row) => [row.nick, row.holder]),
    jobs_awaiting_judgement: ledger.exec("SELECT holder FROM jobs_awaiting_judgement WHERE room = ? AND job = ? ORDER BY holder", WORKS, found.id).toArray().map((row) => row.holder),
    awaiting_judgement: ledger.exec("SELECT holder FROM awaiting_judgement WHERE room = ? AND contract = ? ORDER BY holder", WORKS, found.contract).toArray().map((row) => row.holder),
  });
  const claimByNumber = (found, nick, holder) => ledger.exec("INSERT OR REPLACE INTO contract_claims (room, contract, nick, holder) VALUES (?, ?, ?, ?)", WORKS, found.contract, nick, holder);
  const claimById = (found, nick, holder) => ledger.exec("INSERT OR REPLACE INTO job_claims (room, job, nick, holder) VALUES (?, ?, ?, ?)", WORKS, found.id, nick, holder);
  const noClaimById = (found, nick) => ledger.exec("DELETE FROM job_claims WHERE room = ? AND job = ? AND nick = ?", WORKS, found.id, nick);
  const waitByNumber = (found, holder) => ledger.exec("INSERT OR REPLACE INTO awaiting_judgement (room, contract, holder) VALUES (?, ?, ?)", WORKS, found.contract, holder);
  const noWaitById = (found, holder) => ledger.exec("DELETE FROM jobs_awaiting_judgement WHERE room = ? AND job = ? AND holder = ?", WORKS, found.id, holder);
  const taken = async (title, pints, takers) => {
    const found = (await at(sam, "", { title })).data;
    assert.equal((await at(nob, `/${found.code}/value`, { pints })).status, 200);
    for (const taker of takers) assert.equal((await at(taker, `/${found.code}/claim`)).status, 200);
    return found;
  };
  const proves = async (found, who = sam) => assert.equal((await at(who, `/${found.code}/proof`, { body: "new hinges" })).status, 200);
  const refusedAsOwnWork = async (judge, found) => {
    const before = [await job(found.id), await tally()];
    for (const [step, body] of [["reject", { body: "the latch" }], ["accept", {}]]) {
      const answered = await at(judge, `/${found.code}/${step}`, body);
      assert.deepEqual([step, answered.status, answered.data.error], [step, 403, OWN_WORK]);
    }
    assert.deepEqual([await job(found.id), await tally()], before, "and neither the job nor a pint moved");
    assert.deepEqual(earnedFor(found), []);
  };
  return { call, at, nob, butterbur, merry, sam, pip, ledger, job, tally, inAll, earnedFor, rows, claimByNumber, claimById, noClaimById, waitByNumber, noWaitById, taken, proves, refusedAsOwnWork };
}

test("one taker kept both by number and by id for one job is paid once on accept, and no pint is made or lost", async () => {
  const inn = await innWithWork();
  const door = await inn.taken("Mend the stable door", 4, [inn.sam]);
  await inn.taken("Sweep the yard", 4, []);
  inn.claimByNumber(door, "samwise", "sam");
  await inn.proves(door);
  inn.waitByNumber(door, "sam");
  assert.deepEqual(inn.rows(door), { job_claims: [["samwise", "sam"]], contract_claims: [["samwise", "sam"]], jobs_awaiting_judgement: ["sam"], awaiting_judgement: ["sam"] }, "both rows of each kind are kept before the judgement");
  assert.deepEqual(await inn.tally(), { unit: "pints", cellar: 32, set_aside: 8, balances: {} });

  const accepted = await inn.at(inn.butterbur, `/${door.code}/accept`);
  assert.deepEqual([accepted.status, accepted.data.state], [200, "accepted"]);
  assert.deepEqual(inn.earnedFor(door), [["sam", 4]], "one payment, of the whole worth");
  assert.deepEqual(await inn.tally(), { unit: "pints", cellar: 32, set_aside: 4, balances: { samwise: 4 } }, "the other job's pints stay set aside");
  assert.equal(await inn.inAll(), BREWED);
});

test("a job one took by a row kept by number and another by a row kept by id pays each of them once", async () => {
  const inn = await innWithWork();
  const door = await inn.taken("Mend the stable door", 6, [inn.sam, inn.pip]);
  await inn.taken("Sweep the yard", 6, []);
  inn.noClaimById(door, "pippin");
  inn.claimByNumber(door, "pippin", "pip");
  await inn.proves(door);
  inn.noWaitById(door, "pip");
  inn.waitByNumber(door, "pip");
  assert.deepEqual(inn.rows(door), { job_claims: [["samwise", "sam"]], contract_claims: [["pippin", "pip"]], jobs_awaiting_judgement: ["sam"], awaiting_judgement: ["pip"] });

  const accepted = await inn.at(inn.butterbur, `/${door.code}/accept`);
  assert.deepEqual([accepted.status, accepted.data.state, accepted.data.error], [200, "accepted", undefined]);
  assert.deepEqual(inn.earnedFor(door), [["sam", 3], ["pip", 3]], "each key once");
  assert.deepEqual(await inn.tally(), { unit: "pints", cellar: 28, set_aside: 6, balances: { samwise: 3, pippin: 3 } });
  assert.equal(await inn.inAll(), BREWED);
  const after = inn.rows(door);
  assert.deepEqual([after.jobs_awaiting_judgement, after.awaiting_judgement], [[], []], "and neither wait outlives the judgement");
});

test("a judgement clears the wait kept by number and the wait kept by id for one job, for one key or for two", async () => {
  const inn = await innWithWork();
  const door = await inn.taken("Mend the stable door", 4, [inn.sam, inn.pip]);
  const waits = () => { const kept = inn.rows(door); return [kept.jobs_awaiting_judgement, kept.awaiting_judgement]; };
  await inn.proves(door);
  inn.waitByNumber(door, "sam");
  assert.deepEqual(waits(), [["pip", "sam"], ["sam"]]);
  assert.equal((await inn.at(inn.butterbur, `/${door.code}/reject`, { body: "the latch" })).status, 200);
  assert.deepEqual(waits(), [[], []], "sent back: both are cleared");

  await inn.proves(door);
  inn.noWaitById(door, "pip");
  inn.waitByNumber(door, "pip");
  assert.deepEqual(waits(), [["sam"], ["pip"]]);
  assert.equal((await inn.at(inn.butterbur, `/${door.contract}/accept`)).status, 200);
  assert.deepEqual(waits(), [[], []], "accepted: both are cleared");

  const yard = await inn.taken("Sweep the yard", 2, [inn.sam]);
  await inn.proves(yard);
  inn.waitByNumber(yard, "sam");
  assert.equal((await inn.at(inn.nob, `/${yard.code}/cancel`, { body: "no need" })).status, 200);
  const left = inn.rows(yard);
  assert.deepEqual([left.jobs_awaiting_judgement, left.awaiting_judgement], [[], []], "cancelled: both are cleared");
  assert.equal(await inn.inAll(), BREWED);
});

test("letting a job go clears that name's claim kept by number and its claim kept by id, and leaves another taker's", async () => {
  const inn = await innWithWork();
  const door = await inn.taken("Mend the stable door", 4, [inn.sam, inn.pip]);
  const claims = () => { const kept = inn.rows(door); return [kept.job_claims, kept.contract_claims]; };
  inn.claimByNumber(door, "samwise", "sam");
  inn.noClaimById(door, "pippin");
  inn.claimByNumber(door, "pippin", "pip");
  assert.deepEqual(claims(), [[["samwise", "sam"]], [["pippin", "pip"], ["samwise", "sam"]]]);
  assert.equal((await inn.at(inn.sam, `/${door.code}/release`)).status, 200);
  assert.deepEqual(claims(), [[], [["pippin", "pip"]]], "both of samwise's rows are gone and pippin's stays");
  assert.equal((await inn.at(inn.pip, `/${door.contract}/release`)).status, 200);
  assert.deepEqual(claims(), [[], []]);
  assert.deepEqual((await inn.job(door.id)).claimed_by, []);
});

test("deleting the room leaves no claim and no wait for its jobs, kept by number or by id, and its pints go back to the cellar", async () => {
  const inn = await innWithWork();
  const door = await inn.taken("Mend the stable door", 4, [inn.sam, inn.pip]);
  inn.claimByNumber(door, "samwise", "sam");
  inn.noClaimById(door, "pippin");
  inn.claimByNumber(door, "pippin", "pip");
  await inn.proves(door);
  inn.waitByNumber(door, "sam");
  const yard = await inn.taken("Sweep the yard", 2, [inn.sam]);
  inn.claimByNumber(yard, "samwise", "sam");
  await inn.proves(yard);
  assert.equal((await inn.at(inn.butterbur, `/${yard.code}/accept`)).status, 200);
  assert.deepEqual(inn.rows(yard), { job_claims: [["samwise", "sam"]], contract_claims: [["samwise", "sam"]], jobs_awaiting_judgement: [], awaiting_judgement: [] }, "a finished job keeps its claims until the room goes");

  assert.equal((await inn.call("POST", `/api/rooms/${WORKS}/delete`, OWNER)).status, 200);
  const empty = { job_claims: [], contract_claims: [], jobs_awaiting_judgement: [], awaiting_judgement: [] };
  assert.deepEqual([inn.rows(door), inn.rows(yard)], [empty, empty]);
  for (const table of Object.keys(empty)) assert.equal(inn.ledger.exec(`SELECT COUNT(*) AS held FROM ${table} WHERE room = ?`, WORKS).toArray()[0].held, 0, table);
  assert.deepEqual(await inn.tally(), { unit: "pints", cellar: 38, set_aside: 0, balances: { samwise: 2 } });
  assert.equal(await inn.inAll(), BREWED);
});

test("a judge whose key is on a taker's row kept by number is refused, though the judge speaks under another name", async () => {
  const inn = await innWithWork();
  const door = await inn.taken("Mend the stable door", 6, [inn.sam, inn.pip]);
  inn.noClaimById(door, "pippin");
  inn.claimByNumber(door, "pippin", "barliman");
  await inn.proves(door);
  assert.deepEqual(inn.rows(door).job_claims, [["samwise", "sam"]]);
  await inn.refusedAsOwnWork(inn.butterbur, door);
  assert.equal((await inn.at(inn.merry, `/${door.code}/accept`)).status, 200, "and a judge on neither row is not");
  assert.equal(await inn.inAll(), BREWED);
});

test("a judge whose key is on a taker's row kept by id is refused, while another taker's row is kept by number", async () => {
  const inn = await innWithWork();
  const door = await inn.taken("Mend the stable door", 6, [inn.sam, inn.pip]);
  inn.noClaimById(door, "pippin");
  inn.claimByNumber(door, "pippin", "pip");
  inn.claimById(door, "samwise", "barliman");
  await inn.proves(door);
  await inn.refusedAsOwnWork(inn.butterbur, door);
  assert.equal((await inn.at(inn.merry, `/${door.code}/accept`)).status, 200, "and a judge on neither row is not");
  assert.equal(await inn.inAll(), BREWED);
});

test("one name kept by number under one key and by id under another is paid once, and the key on the row by number may not judge", async () => {
  const inn = await innWithWork();
  const door = await inn.taken("Mend the stable door", 4, [inn.sam]);
  await inn.taken("Sweep the yard", 4, []);
  inn.claimByNumber(door, "samwise", "barliman");
  await inn.proves(door);
  assert.deepEqual([inn.rows(door).job_claims, inn.rows(door).contract_claims], [[["samwise", "sam"]], [["samwise", "barliman"]]]);
  await inn.refusedAsOwnWork(inn.butterbur, door);
  const accepted = await inn.at(inn.merry, `/${door.code}/accept`);
  assert.deepEqual([accepted.status, accepted.data.state], [200, "accepted"]);
  const paid = inn.earnedFor(door);
  assert.deepEqual([paid.length, paid[0][1]], [1, 4], "one payment of the whole worth, to one key");
  assert.ok(["sam", "barliman"].includes(paid[0][0]), `paid to a key on one of the two rows, not ${paid[0][0]}`);
  assert.equal(await inn.inAll(), BREWED);
});

test("one name kept by number under one key and by id under another: the key on the row by id may not judge either", async () => {
  const inn = await innWithWork();
  const door = await inn.taken("Mend the stable door", 4, [inn.sam]);
  inn.claimByNumber(door, "samwise", "sam");
  inn.claimById(door, "samwise", "barliman");
  await inn.proves(door);
  assert.deepEqual([inn.rows(door).job_claims, inn.rows(door).contract_claims], [[["samwise", "barliman"]], [["samwise", "sam"]]]);
  await inn.refusedAsOwnWork(inn.butterbur, door);
});
