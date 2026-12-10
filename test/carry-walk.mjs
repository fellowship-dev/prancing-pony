import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

export const ROOM = "works";
export const ODDS = ["say", "say", "say", "react", "react", "react", "react", "unreact", "unreact", "propose", "propose", "value", "value", "claim", "claim", "claim", "release", "proof", "proof", "reject", "accept", "accept", "accept", "cancel"];
const MOST_RECORDS_A_BATCH = 8;
const EMOJIS = ["👍", "❤️", "🎉"];
const PLACES = ["the stable", "the yard", "the cellar"];
const UNFINISHED = ["proposed", "open", "claimed", "proven"];
const NOTHING_TO_ACT_ON = { status: 404, data: {} };

export async function hostWithTheRoom() {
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
  const seat = async (label, name, tags) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) assert.equal((await call("POST", "/api/tags", OWNER, { name: me.nick, tag })).status, 201);
    return { key, as: me.as, nick: me.nick };
  };
  return { call, contracts, jobs, reactions, everyRecord, takesIn, seat };
}

export function walkOn(east, { next, upTo, oneOf }, letThrough, linesKnown = []) {
  const { call, judges, hands, people } = east;
  const lines = [...linesKnown];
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

export function same(one, other, made, arrived, what) {
  const difference = firstDifference(one, other, made, arrived);
  assert.ok(!difference, `${what}: ${difference}`);
}

export async function carriedShuffled(to, records, upTo) {
  const shuffled = [...records];
  for (let last = shuffled.length - 1; last > 0; last--) {
    const other = upTo(last);
    [shuffled[last], shuffled[other]] = [shuffled[other], shuffled[last]];
  }
  let added = 0;
  let batches = 0;
  for (let from = 0; from < shuffled.length; batches++) {
    const size = 1 + upTo(MOST_RECORDS_A_BATCH - 1);
    added += await to.takesIn(shuffled.slice(from, from + size));
    from += size;
  }
  return { shuffled, added, batches };
}
