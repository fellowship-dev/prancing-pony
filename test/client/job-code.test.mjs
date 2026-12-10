import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

const ROOM = "common-room";
const SHARED = "a1b2c3d4";
const idStarting = (start, fill) => start + fill.repeat(64 - start.length);

async function innWithTwoSeats(t, options) {
  const inn = await openInn(t, {}, options);
  await inn.asOwner("POST", "/api/rooms", { name: ROOM });
  const seated = async (name, tags = []) => {
    const { key } = await inn.asOwner("POST", "/api/keys", { label: name });
    const { pony } = machine(t);
    assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", name])).code, 0);
    for (const tag of tags) await inn.asOwner("POST", "/api/tags", { name, tag });
    return (...words) => pony(["work", ROOM, ...words]);
  };
  const frodo = await seated("frodo");
  const butterbur = await seated("butterbur", ["human", "moderator"]);
  const jobs = async () => JSON.parse((await frodo("--json")).out);
  const renamed = (number, id) => inn.env.ROOMS.get(ROOM).sql.exec("UPDATE contracts SET id = ? WHERE seq = ?", id, number);
  const stepsAsked = () => inn.asked.filter((request) => /\/contracts\/[^/]+\/[a-z]+$/.test(request));
  return { inn, frodo, butterbur, jobs, renamed, stepsAsked };
}

test("pony work takes, proves and accepts a job named by its code alone, and each answer and the list show the code", async (t) => {
  const { inn, frodo, butterbur, jobs, stepsAsked } = await innWithTwoSeats(t);
  const proposed = await frodo("propose", "Mend", "the", "stable", "door");
  const [{ code, contract, id }] = await jobs();
  assert.deepEqual([code, id.length], [id.slice(0, 8), 64], "the inn gives the job a code, the first 8 characters of its id");
  assert.equal(proposed.out, `proposed as contract ${contract} (code ${code})`, "proposing answers with the code, and the number while the inn still gives one");
  assert.match((await frodo()).out, new RegExp(`^${contract}  ${code}  proposed  Mend the stable door  proposed \\d+s ago$`, "m"), "the list shows the code beside the number");

  for (const [who, step, words, state] of [[butterbur, "value", ["0"], "open"], [frodo, "claim", [], "claimed"], [frodo, "prove", ["new", "hinges"], "proven"], [butterbur, "reject", ["the", "latch"], "claimed"], [frodo, "release", [], "open"], [frodo, "claim", [], "claimed"], [frodo, "prove", ["latch", "and", "hinges"], "proven"], [butterbur, "accept", [], "accepted"]]) {
    const answered = await who(step, code, ...words);
    assert.deepEqual([step, answered.code, answered.out, answered.err], [step, 0, `contract ${contract} (code ${code}) is now ${state}`, ""], "the step is taken by the code, and its answer names the job by the code the inn gave back");
  }
  assert.deepEqual((await jobs()).map((job) => [job.id, job.state, job.claimed_by, job.proof, job.accepted_by]), [[id, "accepted", ["frodo"], "latch and hinges", "butterbur"]]);
  assert.deepEqual(stepsAsked().map((request) => request.split("/contracts/")[1].split("/")[0]), Array(8).fill(code), "every step went to the inn under the code and none under the number");
  assert.ok(inn.asked.includes(`POST /api/rooms/${ROOM}/contracts/${code}/proof`), "prove is asked at the inn's proof door");

  const dropped = await frodo("propose", "Dig a second well");
  const well = (await jobs())[1];
  assert.equal(dropped.out, `proposed as contract ${well.contract} (code ${well.code})`);
  assert.equal((await butterbur("cancel", well.code.toUpperCase())).out, `contract ${well.contract} (code ${well.code}) is now cancelled`, "a code typed in capitals goes as typed, and the answer shows the code as the inn writes it");
  assert.equal(stepsAsked().at(-1), `POST /api/rooms/${ROOM}/contracts/${well.code.toUpperCase()}/cancel`);
});

test("what is typed for the job reaches the inn as typed: 00123456 is a code there, and is not turned into the number 123456", async (t) => {
  const { inn, frodo, jobs, renamed, stepsAsked } = await innWithTwoSeats(t);
  await frodo("propose", "Mend the stable door");
  await frodo("propose", "Sweep the yard");
  const [door, yard] = await jobs();
  renamed(yard.contract, idStarting("00123456", "e"));

  const taken = await frodo("claim", "00123456");
  assert.deepEqual(stepsAsked(), [`POST /api/rooms/${ROOM}/contracts/00123456/claim`], "the inn was asked with the eight characters typed");
  assert.deepEqual([taken.code, taken.out], [0, `contract ${yard.contract} (code 00123456) is now claimed`]);
  assert.deepEqual((await jobs()).map((job) => [job.contract, job.claimed_by]), [[door.contract, []], [yard.contract, ["frodo"]]], "and the job whose id starts with them was taken");

  const padded = String(door.contract).padStart(7, "0");
  assert.equal((await frodo("claim", padded)).out, `contract ${door.contract} (code ${door.code}) is now claimed`, "up to 7 digits are a number to the inn, zeros in front or not");
  assert.equal(stepsAsked().at(-1), `POST /api/rooms/${ROOM}/contracts/${padded}/claim`, "and the zeros reached the inn too");

  const before = stepsAsked().length;
  const odd = await frodo("claim", "12 34/../5?x=#y");
  assert.deepEqual([odd.code, odd.err], [3, `pony: ${inn.url} said 404: not found`], "words that are neither a code nor a number are refused by the inn, not by the client");
  assert.equal(inn.asked.at(-1), `POST /api/rooms/${ROOM}/contracts/12%2034%2F..%2F5%3Fx%3D%23y/claim`, "and they reach it as one piece of the address, unable to name another door");
  assert.equal(stepsAsked().length, before + 1);
});

test("a code two jobs share is refused by the inn with 409: pony work says so, exits 2 and no job changes", async (t) => {
  const { inn, frodo, butterbur, jobs, renamed } = await innWithTwoSeats(t);
  await frodo("propose", "Mend the stable door");
  await frodo("propose", "Sweep the yard");
  const [door, yard] = await jobs();
  renamed(door.contract, idStarting(SHARED, "0"));
  renamed(yard.contract, idStarting(SHARED, "1"));
  const before = await jobs();
  assert.deepEqual(before.map((job) => job.code), [SHARED + "0", SHARED + "1"], "two jobs whose ids share 8 characters each have a longer code");
  assert.match((await frodo()).out, new RegExp(`^${door.contract}  ${SHARED}0  proposed  Mend the stable door.*\\n${yard.contract}  ${SHARED}1  proposed  Sweep the yard`, "m"), "and the list shows each job's own code");

  const refusal = `pony: ${inn.url} said 409: more than one job here starts with ${SHARED}: give more characters`;
  for (const [who, step, words] of [[frodo, "claim", []], [frodo, "release", []], [frodo, "prove", ["done"]], [butterbur, "value", ["0"]], [butterbur, "accept", []], [butterbur, "reject", ["no"]], [butterbur, "cancel", []]]) {
    const answered = await who(step, SHARED, ...words);
    assert.deepEqual([step, answered.code, answered.out, answered.err], [step, 2, "", refusal]);
  }
  assert.deepEqual(await jobs(), before, "no job changed");

  assert.equal((await frodo("claim", SHARED + "1")).out, `contract ${yard.contract} (code ${SHARED}1) is now claimed`, "one more character names one of them");
  assert.deepEqual((await jobs()).map((job) => job.claimed_by), [[], ["frodo"]]);
});

test("a job named by its number is still taken, and the answer shows its code beside the number", async (t) => {
  const { frodo, jobs, stepsAsked } = await innWithTwoSeats(t);
  const number = (await frodo("propose", "Mend the stable door")).out.match(/\d+/)[0];
  const [{ code, contract }] = await jobs();
  assert.equal(String(contract), number, "the first digits of the answer to a proposal are still the job's number");
  const taken = await frodo("claim", number);
  assert.deepEqual([taken.code, taken.out], [0, `contract ${number} (code ${code}) is now claimed`]);
  assert.deepEqual(stepsAsked(), [`POST /api/rooms/${ROOM}/contracts/${number}/claim`]);
  assert.deepEqual((await jobs())[0].claimed_by, ["frodo"]);
});

test("pony work names a job by its code alone when the inn gives no number, and by its number alone when the inn gives no code", async (t) => {
  const without = (left) => (path, answer) => {
    if (!/\/contracts(\/|\?|$)/.test(path)) return answer;
    const strip = (job) => Object.fromEntries(Object.entries(job).filter(([name]) => name !== left));
    const told = JSON.parse(answer);
    return Buffer.from(JSON.stringify(told.contracts ? { contracts: told.contracts.map(strip) } : strip(told)));
  };

  const later = await innWithTwoSeats(t, { shaped: without("contract") });
  const proposed = await later.frodo("propose", "Mend the stable door");
  const [{ code }] = await later.jobs();
  assert.equal(proposed.out, `proposed as job ${code}`, "an inn that has stopped giving numbers has its job named by the code");
  assert.match((await later.frodo()).out, new RegExp(`^${code}  proposed  Mend the stable door  proposed \\d+s ago$`, "m"));
  assert.equal((await later.frodo("claim", code)).out, `job ${code} is now claimed`);

  const earlier = await innWithTwoSeats(t, { shaped: without("code") });
  const old = await earlier.frodo("propose", "Mend the stable door");
  const [{ contract }] = await earlier.jobs();
  assert.equal(old.out, `proposed as contract ${contract}`, "an inn not yet redeployed gives no code, and the client says what it said before");
  assert.equal((await earlier.frodo()).out.split("\n")[1].replace(/\d+s ago$/, "<long> ago"), `${contract}  proposed  Mend the stable door  proposed <long> ago`);
  assert.equal((await earlier.frodo("claim", String(contract))).out, `contract ${contract} is now claimed`);
});
