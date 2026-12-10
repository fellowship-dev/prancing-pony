import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, dice } from "./inn.mjs";
import { ODDS, carriedShuffled, hostWithTheRoom, same, walkOn } from "./carry-walk.mjs";

const SEEDS = Array.from({ length: 64 }, (_, index) => index + 1);
const FEWEST_ACTIONS = 30;
const MOST_MORE_ACTIONS = 30;
const OPENING = ["say", "propose"];
const letThrough = {};

async function eastWithRegulars() {
  const east = await hostWithTheRoom();
  assert.equal((await east.call("POST", "/api/pints/brew", OWNER, { pints: 1000 })).status, 201);
  const judges = [await east.seat("nob", "nob-east", ["human", "moderator"]), await east.seat("gimli", "gimli-east", ["human", "moderator"])];
  const hands = [await east.seat("sam", "samwise-east", []), await east.seat("pip", "pippin-east", [])];
  return { ...east, judges, hands, people: [...judges, ...hands] };
}

for (const seed of SEEDS) {
  test(`seed ${seed}: a room carried in any order, in any batches, arrives as the work and the reactions the room has where it was made`, async () => {
    const rolls = dice(seed);
    const { upTo } = rolls;
    const east = await eastWithRegulars();
    const oneMove = walkOn(east, rolls, letThrough);
    const actions = FEWEST_ACTIONS + upTo(MOST_MORE_ACTIONS);
    const done = [];
    for (let action = 0; action < actions; action++) done.push(await oneMove(OPENING[action]));

    const records = await east.everyRecord();
    const where = `seed ${seed}, ${records.length} records from ${actions} actions`;
    assert.ok(records.length >= 10, `the walk made too few records to carry: ${where}; ${done.join(" ")}`);
    assert.equal(new Set(records.map(({ ts }) => ts)).size, records.length, `no two of one room's records share a moment: ${where}`);

    const inOrder = await hostWithTheRoom();
    assert.equal(await inOrder.takesIn(records), records.length, `carried once in the order made, every record is new: ${where}`);
    const jobsMade = await east.jobs();
    const reactionsMade = await east.reactions();
    same(await inOrder.jobs(), jobsMade, records, records, `seed ${seed}: work carried in the order made differs from where it was made`);
    same(await inOrder.reactions(), reactionsMade, records, records, `seed ${seed}: reactions carried in the order made differ from where they were made`);

    const anyOrder = await hostWithTheRoom();
    const { shuffled, added, batches } = await carriedShuffled(anyOrder, records, upTo);
    assert.equal(added, records.length, `carried shuffled in ${batches} batches, every record is new once: ${where}`);
    const jobsShuffled = await anyOrder.jobs();
    const reactionsShuffled = await anyOrder.reactions();
    same(jobsShuffled, await inOrder.jobs(), records, shuffled, `seed ${seed}: work carried shuffled in ${batches} batches differs from work carried in the order made`);
    same(reactionsShuffled, await inOrder.reactions(), records, shuffled, `seed ${seed}: reactions carried shuffled in ${batches} batches differ from reactions carried in the order made`);

    assert.equal(await anyOrder.takesIn(records), 0, `carried a second time, no record is new: ${where}`);
    same(await anyOrder.jobs(), jobsShuffled, records, records, `seed ${seed}: a second carry of records already held changed the work`);
    same(await anyOrder.reactions(), reactionsShuffled, records, records, `seed ${seed}: a second carry of records already held changed the reactions`);
  });
}

test("the walks let every kind of action through often enough to say something about it", () => {
  for (const move of new Set(ODDS)) {
    assert.ok(letThrough[move] >= 10, `the eval proves nothing about an action the inn kept refusing: ${move} was let through ${letThrough[move] || 0} times; ${JSON.stringify(letThrough)}`);
  }
});
