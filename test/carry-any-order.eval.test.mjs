import test from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { OWNER, dice, makeEnv, serverOn } from "./inn.mjs";

const SEEDS = Array.from({ length: 64 }, (_, index) => index + 1);
const ROOM = "works";
const FEWEST_ACTIONS = 30;
const MOST_MORE_ACTIONS = 30;
const MOST_RECORDS_A_BATCH = 8;
const EMOJIS = ["👍", "❤️", "🎉"];
const PLACES = ["the stable", "the yard", "the cellar"];
const UNFINISHED = ["proposed", "open", "claimed", "proven"];
const ODDS = ["say", "say", "say", "react", "react", "react", "react", "unreact", "unreact", "propose", "propose", "value", "value", "claim", "claim", "claim", "release", "proof", "proof", "reject", "accept", "accept", "accept", "cancel"];
const OPENING = ["say", "propose"];
const NOTHING_TO_ACT_ON = { status: 404, data: {} };
const letThrough = {};

async function hostWithTheRoom() {
  const call = serverOn(makeEnv({ PINTS: "true" }));
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: ROOM })).status, 201);
  const contracts = async () => (await call("GET", `/api/rooms/${ROOM}/contracts`, OWNER)).data.contracts;
  const everything = async () => {
    const { messages, events } = (await call("GET", `/api/rooms/${ROOM}/messages?after=0&limit=200`, OWNER)).data;
    assert.ok(messages.length < 200, "the room's lines fit in one read");
    return { messages, events };
  };
  const jobs = async () => Object.fromEntries((await contracts()).map(({ id, title, proposed_by, state, validated, claimed_by, where, proof, accepted_by, cancelled_by, split, times }) => [id, { title, proposed_by, state, validated, claimed_by, where, proof, accepted_by, cancelled_by, split, times }]));
  const reactions = async () => Object.fromEntries((await everything()).messages.map(({ id, reactions: onIt = {} }) => [id, Object.fromEntries(Object.entries(onIt).map(([emoji, nicks]) => [emoji, nicks.toSorted()]))]));
  const everyRecord = async () => {
    const { messages, events } = await everything();
    return [...messages, ...events].sort((one, other) => one.seq - other.seq).map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  };
  const takesIn = async (records) => {
    const answered = await call("POST", `/api/rooms/${ROOM}/import`, OWNER, { records });
    assert.ok(answered.status < 300, `a host refused a carry: ${JSON.stringify(answered)}`);
    assert.equal(answered.data.rejected, 0, `a host rejected records its sister signed: ${JSON.stringify(answered)}`);
    return answered.data.added;
  };
  return { call, contracts, jobs, reactions, everyRecord, takesIn };
}

async function eastWithRegulars() {
  const east = await hostWithTheRoom();
  const seat = async (label, name, tags) => {
    const key = (await east.call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await east.call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) assert.equal((await east.call("POST", "/api/tags", OWNER, { name: me.nick, tag })).status, 201);
    return { key, as: me.as, nick: me.nick };
  };
  assert.equal((await east.call("POST", "/api/pints/brew", OWNER, { pints: 1000 })).status, 201);
  const judges = [await seat("nob", "nob-east", ["human", "moderator"]), await seat("gimli", "gimli-east", ["human", "moderator"])];
  const hands = [await seat("sam", "samwise-east", []), await seat("pip", "pippin-east", [])];
  return { ...east, judges, hands, people: [...judges, ...hands] };
}

function walkOn(east, { next, upTo, oneOf }) {
  const { call, judges, hands, people } = east;
  const lines = [];
  let marks = [];
  let made = 0;
  const some = async (...ripeStates) => {
    const all = await east.contracts();
    const ripe = all.filter((contract) => ripeStates.includes(contract.state));
    if (ripe.length && next() < 0.9) return oneOf(ripe);
    return all.length ? oneOf(all) : null;
  };
  const onContract = (who, found, step, body = {}) => (found ? call("POST", `/api/rooms/${ROOM}/contracts/${found.contract}/${step}`, who.key, { as: who.as, ...body }) : NOTHING_TO_ACT_ON);
  const judge = () => (next() < 0.85 ? oneOf(judges) : oneOf(people));
  const hand = () => (next() < 0.8 ? oneOf(hands) : oneOf(people));
  const oneWhoTook = (found) => {
    const took = people.filter((who) => found && found.claimed_by.includes(who.nick));
    return took.length ? oneOf(took) : oneOf(people);
  };
  const reaction = async ({ who, to, emoji }, on) => {
    const answered = await call("POST", `/api/rooms/${ROOM}/reactions`, who.key, { as: who.as, to, emoji, on });
    return answered.status === 200 && !answered.data.seq ? { status: 304, data: answered.data } : answered;
  };
  const sameMark = (one, other) => one.who === other.who && one.to === other.to && one.emoji === other.emoji;
  const moves = {
    say: async () => {
      const who = oneOf(people);
      const answered = await call("POST", `/api/rooms/${ROOM}/messages`, who.key, { as: who.as, body: `word ${++made} from ${who.nick}` });
      if (answered.status === 201) lines.push(answered.data.seq);
      return answered;
    },
    react: async () => {
      if (!lines.length) return NOTHING_TO_ACT_ON;
      const mark = { who: oneOf(people), to: oneOf(lines), emoji: oneOf(EMOJIS) };
      const answered = await reaction(mark, true);
      if (answered.status === 200) marks.push(mark);
      return answered;
    },
    unreact: async () => {
      if (!lines.length) return NOTHING_TO_ACT_ON;
      const mark = marks.length && next() < 0.85 ? oneOf(marks) : { who: oneOf(people), to: oneOf(lines), emoji: oneOf(EMOJIS) };
      const answered = await reaction(mark, false);
      if (answered.status === 200) marks = marks.filter((held) => !sameMark(held, mark));
      return answered;
    },
    propose: async () => {
      const who = oneOf(people);
      const answered = await call("POST", `/api/rooms/${ROOM}/contracts`, who.key, { as: who.as, title: `work ${++made}` });
      if (answered.status === 201) lines.push(answered.data.contract);
      return answered;
    },
    value: async () => onContract(judge(), await some("proposed", "open", "claimed", "proven"), "value", { pints: oneOf([0, 1, 2, 3]) }),
    claim: async () => onContract(hand(), await some("proposed", "open", "claimed"), "claim", next() < 0.5 ? { at: oneOf(PLACES) } : {}),
    release: async () => {
      const found = await some("claimed");
      return onContract(oneWhoTook(found), found, "release");
    },
    proof: async () => {
      const found = await some("claimed", "proven");
      return onContract(oneWhoTook(found), found, "proof", { body: `done ${++made}, see the yard` });
    },
    reject: async () => onContract(judge(), await some("proven"), "reject", { body: `not yet ${++made}` }),
    accept: async () => onContract(judge(), await some("proven"), "accept"),
    cancel: async () => onContract(judge(), await some(...UNFINISHED), "cancel", { body: "no longer wanted" }),
  };
  return async (opening) => {
    const move = opening || oneOf(ODDS);
    const answered = await moves[move]();
    assert.ok(answered.status < 500, `no move may break the inn: ${move} ${JSON.stringify(answered)}`);
    if (answered.status < 300) letThrough[move] = (letThrough[move] || 0) + 1;
    return `${move}:${answered.status}`;
  };
}

const touches = (record, id) => record.id === id || record.ref === id || (record.ref && record.ref.startsWith("{") && JSON.parse(record.ref).contract === id);

function firstDifference(one, other, made, arrived) {
  const id = [...new Set([...Object.keys(one), ...Object.keys(other)])].find((key) => !isDeepStrictEqual(one[key], other[key]));
  if (!id) return null;
  const started = made[0].ts;
  const told = (records) => records.filter((record) => touches(record, id)).map((record) => `${record.kind || "say"} by ${record.nick} +${record.ts - started}ms ${record.kind === "react" || record.kind === "unreact" ? record.body : ""}`.trim()).join(", ");
  return `${id.slice(0, 8)} is ${JSON.stringify(one[id])} where the other holds ${JSON.stringify(other[id])}; made as: ${told(made)}; arrived as: ${told(arrived)}`;
}

function same(one, other, made, arrived, what) {
  const difference = firstDifference(one, other, made, arrived);
  assert.ok(!difference, `${what}: ${difference}`);
}

for (const seed of SEEDS) {
  test(`seed ${seed}: a room carried in any order, in any batches, arrives as the work and the reactions the room has where it was made`, async () => {
    const rolls = dice(seed);
    const { upTo } = rolls;
    const east = await eastWithRegulars();
    const oneMove = walkOn(east, rolls);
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

    const shuffled = [...records];
    for (let last = shuffled.length - 1; last > 0; last--) {
      const other = upTo(last);
      [shuffled[last], shuffled[other]] = [shuffled[other], shuffled[last]];
    }
    const anyOrder = await hostWithTheRoom();
    let added = 0;
    let batches = 0;
    for (let from = 0; from < shuffled.length; batches++) {
      const size = 1 + upTo(MOST_RECORDS_A_BATCH - 1);
      added += await anyOrder.takesIn(shuffled.slice(from, from + size));
      from += size;
    }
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
