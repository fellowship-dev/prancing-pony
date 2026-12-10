import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, dice } from "./inn.mjs";
import { ROOM, carriedShuffled, hostWithTheRoom, same, walkOn } from "./carry-walk.mjs";

const SEEDS = Array.from({ length: 40 }, (_, index) => index + 1);
const STARTED = 1_800_000_000_000;
const A_MINUTE_AND_MORE_MS = 61_000;
const FEWEST_ACTIONS_TOGETHER = 24;
const MOST_MORE_ACTIONS_TOGETHER = 12;
const FEWEST_ACTIONS_APART = 30;
const MOST_MORE_ACTIONS_APART = 30;
const SHARE_OF_ACTIONS_MADE_IN_ONE_MOMENT = 0.15;
const OPENING = ["propose", "propose", "say"];
const TOGETHER = ["say", "react", "propose", "propose", "propose", "value", "value", "claim", "claim", "claim", "claim", "release", "proof", "proof", "proof", "reject"];
const APART = ["say", "react", "react", "unreact", "propose", "value", "claim", "claim", "release", "proof", "proof", "reject", "reject", "accept", "accept", "accept", "accept", "cancel", "cancel"];
const HOSTS = ["east", "west"];
const JUDGE = ["human", "moderator"];
const letThrough = { east: {}, west: {} };
const HISTORIES_WANTED = ["two acceptances of one piece of work", "an acceptance and a cancel made before it", "an acceptance and a cancel made after it", "a sending back made on the other host before the acceptance that stands", "a taking or a letting go made after the acceptance that stands", "a proof given after the acceptance that stands", "work accepted on a host before the other's records came"];
const worldsWith = Object.fromEntries(HISTORIES_WANTED.map((history) => [history, 0]));

async function hostWithRegulars(of) {
  const host = await hostWithTheRoom();
  assert.equal((await host.call("POST", "/api/pints/brew", OWNER, { pints: 1000 })).status, 201);
  const seated = async (label, name, tags) => {
    const who = await host.seat(label, name, tags);
    assert.equal(who.nick, name, `the ${of} host gave the name asked for`);
    return who;
  };
  const judges = [await seated("nob", `nob-${of}`, JUDGE), await seated("gimli", `gimli-${of}`, JUDGE), await seated("strider", "strider", JUDGE)];
  const hands = [await seated("sam", `samwise-${of}`, []), await seated("pip", `pippin-${of}`, []), await seated("merry", "merry", [])];
  const pints = async () => {
    const { cellar, set_aside, balances } = (await host.call("GET", "/api/pints", OWNER)).data;
    return { cellar, set_aside, balances, inAll: cellar + set_aside + Object.values(balances).reduce((sum, held) => sum + held, 0) };
  };
  const promised = async () => (await host.contracts()).filter((contract) => contract.validated && !["accepted", "cancelled"].includes(contract.state)).reduce((sum, contract) => sum + contract.pints, 0);
  const lines = async () => (await host.call("GET", `/api/rooms/${ROOM}/messages?after=0&limit=200`, OWNER)).data.messages.map(({ seq }) => seq);
  return { ...host, of, judges, hands, people: [...judges, ...hands], pints, promised, lines };
}

const codesOn = async (host) => Object.fromEntries((await host.contracts()).map(({ id, code }) => [id, code]));
const asMade = (one, other) => one.ts - other.ts || (one.id < other.id ? -1 : one.id > other.id ? 1 : 0);
const jobOf = (record) => (record.kind === "propose" ? record.id : JSON.parse(record.ref).contract);
const STEPS_AFTER_A_PROPOSAL = ["value", "claim", "proof", "accept", "reject", "cancel", "release"];

function stepsByJob(records) {
  const byJob = {};
  for (const record of records.filter(({ kind }) => STEPS_AFTER_A_PROPOSAL.includes(kind)).toSorted(asMade)) (byJob[jobOf(record)] ||= []).push(record);
  return byJob;
}

function acceptedAsTheReferenceSays(steps) {
  const first = steps.findIndex(({ kind }) => kind === "accept");
  if (first < 0) return null;
  const before = steps.slice(0, first);
  let takers = [];
  for (const { kind, nick } of before) {
    if (kind === "claim" && !takers.includes(nick)) takers.push(nick);
    if (kind === "release") takers = takers.filter((taker) => taker !== nick);
  }
  const proof = before.findLast(({ kind }) => kind === "proof");
  return { state: "accepted", claimed_by: takers, proof: proof ? JSON.parse(proof.ref).proof : "", accepted_by: steps[first].nick, split: JSON.parse(steps[first].ref).split, cancelled_by: "" };
}

function historiesIn(byJob, madeOn, acceptedBefore) {
  const found = new Set();
  if (acceptedBefore) found.add("work accepted on a host before the other's records came");
  for (const steps of Object.values(byJob)) {
    const first = steps.findIndex(({ kind }) => kind === "accept");
    if (first < 0) continue;
    const before = steps.slice(0, first);
    const after = steps.slice(first + 1);
    if (after.some(({ kind }) => kind === "accept")) found.add("two acceptances of one piece of work");
    if (before.some(({ kind }) => kind === "cancel")) found.add("an acceptance and a cancel made before it");
    if (after.some(({ kind }) => kind === "cancel")) found.add("an acceptance and a cancel made after it");
    if (before.some(({ kind, id }) => kind === "reject" && madeOn(id) !== madeOn(steps[first].id))) found.add("a sending back made on the other host before the acceptance that stands");
    if (after.some(({ kind }) => kind === "claim" || kind === "release")) found.add("a taking or a letting go made after the acceptance that stands");
    if (after.some(({ kind }) => kind === "proof")) found.add("a proof given after the acceptance that stands");
  }
  return found;
}

for (const seed of SEEDS) {
  for (const first of HOSTS) {
    test(`seed ${seed}, ${first} takes in first: two hosts that each worked on the same jobs read them the same once each holds the other's records, and neither moved a pint to do so`, async (t) => {
      t.mock.timers.enable({ apis: ["Date"], now: STARTED });
      const rolls = dice(seed);
      const { next, upTo, oneOf } = rolls;
      const east = await hostWithRegulars("east");
      const west = await hostWithRegulars("west");
      const done = [];

      const moveOn = { east: walkOn(east, rolls, letThrough.east) };
      const together = FEWEST_ACTIONS_TOGETHER + upTo(MOST_MORE_ACTIONS_TOGETHER);
      for (let action = 0; action < together; action++) {
        done.push("east:" + (await moveOn.east(OPENING[action] || oneOf(TOGETHER))));
        t.mock.timers.tick(1);
      }
      const start = await east.everyRecord();
      assert.equal(await west.takesIn(start), start.length, `seed ${seed}: the shared start is carried west whole`);
      same(await west.jobs(), await east.jobs(), start, start, `seed ${seed}: the two hosts do not start from the same work`);
      t.mock.timers.tick(A_MINUTE_AND_MORE_MS);

      moveOn.west = walkOn(west, rolls, letThrough.west, await west.lines());
      const apart = FEWEST_ACTIONS_APART + upTo(MOST_MORE_ACTIONS_APART);
      for (let action = 0; action < apart; action++) {
        const on = oneOf(HOSTS);
        done.push(`${on}:` + (await moveOn[on](oneOf(APART))));
        if (next() >= SHARE_OF_ACTIONS_MADE_IN_ONE_MOMENT) t.mock.timers.tick(1);
      }

      const held = { east: await east.everyRecord(), west: await west.everyRecord() };
      const ids = { east: new Set(held.east.map(({ id }) => id)), west: new Set(held.west.map(({ id }) => id)), start: new Set(start.map(({ id }) => id)) };
      const madeOn = (id) => (ids.start.has(id) ? "east" : ids.east.has(id) && ids.west.has(id) ? "both" : ids.east.has(id) ? "east" : "west");
      const all = [...held.east, ...held.west.filter(({ id }) => !ids.east.has(id))].toSorted(asMade);
      const byJob = stepsByJob(all);
      const where = `seed ${seed}, ${first} takes in first, ${all.length} records from ${together} actions together and ${apart} apart`;
      const told = () => `${where}; ${done.join(" ")}`;
      assert.ok(held.east.length > start.length && held.west.length > start.length, `each host made records of its own after the start: ${told()}`);

      const before = {};
      for (const host of [east, west]) before[host.of] = { jobs: await host.jobs(), pints: await host.pints() };
      const acceptedBefore = Object.values(before).some(({ jobs }) => Object.values(jobs).some(({ state }) => state === "accepted"));
      for (const history of historiesIn(byJob, madeOn, acceptedBefore)) worldsWith[history] += 1;

      const takers = first === "east" ? [east, west] : [west, east];
      for (const [host, other] of [takers, takers.toReversed()]) {
        const brought = await other.everyRecord();
        const newHere = brought.filter(({ id }) => !ids[host.of].has(id)).length;
        const { added, batches } = await carriedShuffled(host, brought, upTo);
        assert.equal(added, newHere, `the ${host.of} host, taking in ${brought.length} records shuffled in ${batches} batches, adds each one it did not hold once: ${where}`);

        const after = { jobs: await host.jobs(), pints: await host.pints() };
        assert.equal(after.pints.inAll, before[host.of].pints.inAll, `the ${host.of} host holds as many pints in all after the carry as before, cellar, set aside and everyone's: ${where}; before ${JSON.stringify(before[host.of].pints)}, after ${JSON.stringify(after.pints)}`);
        assert.deepEqual(after.pints.balances, before[host.of].pints.balances, `a carry pays nobody on the ${host.of} host and takes nobody's pints: ${where}`);
        assert.equal(after.pints.set_aside, await host.promised(), `what the ${host.of} host has set aside after the carry is what its unfinished work is worth there: ${where}`);
        for (const [id, job] of Object.entries(before[host.of].jobs)) {
          if (job.state !== "accepted") continue;
          const { state, cancelled_by } = after.jobs[id];
          assert.deepEqual({ state, cancelled_by }, { state: "accepted", cancelled_by: "" }, `work ${id.slice(0, 8)} accepted on the ${host.of} host before the carry is still accepted after it: ${where}; its steps as made: ${byJob[id].map((step) => `${step.kind} by ${step.nick} on ${madeOn(step.id)} +${step.ts - STARTED}ms`).join(", ")}`);
        }
      }

      assert.deepEqual((await east.everyRecord()).map(({ id }) => id).toSorted(), all.map(({ id }) => id).toSorted(), `the east host holds every record either host made: ${where}`);
      assert.deepEqual((await west.everyRecord()).map(({ id }) => id).toSorted(), all.map(({ id }) => id).toSorted(), `the west host holds every record either host made: ${where}`);
      const jobs = { east: await east.jobs(), west: await west.jobs() };
      same(jobs.east, jobs.west, all, all, `${where}: the east host reads work one way and the west host another`);
      const codes = { east: await codesOn(east), west: await codesOn(west) };
      assert.deepEqual(codes.east, codes.west, `${where}: a job has one code on the east host and another on the west`);
      for (const [id, code] of Object.entries(codes.east)) assert.ok(/^[0-9a-f]{8,}$/.test(code) && id.startsWith(code), `work ${id.slice(0, 8)} has the code ${code}, which is not a start of its id of 8 characters or more: ${where}`);
      same(await east.reactions(), await west.reactions(), all, all, `${where}: the east host shows reactions one way and the west host another`);

      for (const [id, steps] of Object.entries(byJob)) {
        const wanted = acceptedAsTheReferenceSays(steps);
        if (!wanted) continue;
        for (const side of HOSTS) {
          const { state, claimed_by, proof, accepted_by, split, cancelled_by } = jobs[side][id];
          assert.deepEqual({ state, claimed_by, proof, accepted_by, split, cancelled_by }, wanted, `work ${id.slice(0, 8)} on the ${side} host is not as its first acceptance left it: ${where}; its steps as made: ${steps.map((step) => `${step.kind} by ${step.nick} on ${madeOn(step.id)} +${step.ts - STARTED}ms`).join(", ")}`);
        }
      }
    });
  }
}

test("each host's walks let every kind of action through often enough to say something about it", () => {
  for (const side of HOSTS) {
    for (const move of new Set([...TOGETHER, ...APART])) {
      if (side === "west" && !APART.includes(move)) continue;
      assert.ok(letThrough[side][move] >= 10, `the eval proves nothing about an action the ${side} host kept refusing: ${move} was let through ${letThrough[side][move] || 0} times; ${JSON.stringify(letThrough)}`);
    }
  }
});

test("the walks made every history the eval is for often enough to say something about it", (t) => {
  t.diagnostic(`worlds holding each history, of ${SEEDS.length * HOSTS.length}: ${JSON.stringify(worldsWith)}`);
  for (const history of HISTORIES_WANTED) {
    assert.ok(worldsWith[history] >= 6, `the eval proves nothing about a history its walks seldom make: ${history} was in ${worldsWith[history]} of ${SEEDS.length * HOSTS.length} worlds; ${JSON.stringify(worldsWith)}`);
  }
});
