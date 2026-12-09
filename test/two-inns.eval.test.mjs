import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, dice, makeEnv, serverOn } from "./inn.mjs";

const SEEDS = [1, 2, 3, 5, 8, 13];
const STEPS_A_SEED = 300;

// Each inn has people of its own: a record's id is made of its room, name, words and moment,
// so one name saying one thing in one millisecond at two inns would be one record.
async function innWithRegulars(of) {
  const call = serverOn(makeEnv({ PINTS: "true" }));
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: name + of })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: me.nick, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const regulars = [
    { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" + of })).data },
    await seat("barliman", "butterbur", ["human", "brewer"]),
    await seat("nob", "nob", ["moderator"]),
    await seat("gimli", "gimli", ["human", "moderator"]),
    await seat("sam", "samwise"),
    await seat("pip", "pippin"),
  ];
  return { call, regulars, brewed: 0, carriedUpTo: 0 };
}

test("two inns that carry one room back and forth each keep their own pints straight", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const letThrough = {};
  let freedByNewsFromElsewhere = 0;

  for (const seed of SEEDS) {
    const { upTo, oneOf, next } = dice(seed);
    const inns = [await innWithRegulars("-east"), await innWithRegulars("-west")];
    const done = [];

    const tally = async (inn) => (await inn.call("GET", "/api/pints", OWNER)).data;
    const contractsAt = async (inn) => (await inn.call("GET", "/api/rooms/works/contracts", OWNER)).data.contracts;
    const someContract = async (inn, ...ripeStates) => {
      const contracts = await contractsAt(inn);
      const ripe = contracts.filter((c) => ripeStates.includes(c.state));
      if (ripe.length && next() < 0.85) return oneOf(ripe);
      return contracts.length ? oneOf(contracts) : { contract: upTo(9), claimed_by: [] };
    };
    const onContract = (inn, who, contract, step, body = {}) => inn.call("POST", `/api/rooms/works/contracts/${contract}/${step}`, who.key, { as: who.as, ...body });
    const judge = (inn) => (next() < 0.8 ? oneOf([inn.regulars[0], inn.regulars[2], inn.regulars[3]]) : oneOf(inn.regulars));
    const person = (inn) => (next() < 0.8 ? oneOf([inn.regulars[0], inn.regulars[1], inn.regulars[3]]) : oneOf(inn.regulars));

    const moves = {
      brew: async (inn) => {
        const answered = await inn.call("POST", "/api/pints/brew", inn.regulars[1].key, { as: inn.regulars[1].as, pints: oneOf([3, 5, 8]) });
        if (answered.status === 201) inn.brewed += answered.data.brewed;
        return answered;
      },
      propose: async (inn) => { const who = oneOf(inn.regulars); return inn.call("POST", "/api/rooms/works/contracts", who.key, { as: who.as, title: "work " + upTo(9999) }); },
      value: async (inn) => onContract(inn, judge(inn), (await someContract(inn, "proposed", "open", "claimed")).contract, "value", { pints: oneOf([0, 1, 1, 2, 3, 5]) }),
      claim: async (inn) => onContract(inn, oneOf(inn.regulars.slice(4)), (await someContract(inn, "proposed", "open", "claimed")).contract, "claim"),
      proof: async (inn) => { const found = await someContract(inn, "claimed"); return onContract(inn, inn.regulars.find((who) => found.claimed_by.includes(who.nick)) || oneOf(inn.regulars), found.contract, "proof", { body: "done, see the yard" }); },
      accept: async (inn) => onContract(inn, person(inn), (await someContract(inn, "proven")).contract, "accept"),
      cancel: async (inn) => onContract(inn, judge(inn), (await someContract(inn, "proposed", "open", "claimed", "proven")).contract, "cancel", { body: "no longer wanted" }),
      // Anyone who can read a room may carry it, a page at a time, in either direction.
      carry: async (inn) => {
        const from = inns[1 - inns.indexOf(inn)];
        const carrier = oneOf(inn.regulars);
        const page = (await from.call("GET", `/api/rooms/works/messages?after=${inn.carriedUpTo}&limit=200`, OWNER)).data.messages;
        if (!page.length) return { status: 304 };
        const before = (await tally(inn)).set_aside;
        const answered = await inn.call("POST", "/api/rooms/works/import", carrier.key, { records: page.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref })) });
        assert.equal(answered.data?.rejected, 0, `seed ${seed}: an inn refused records its sister signed: ${JSON.stringify(answered)}`);
        inn.carriedUpTo = page.at(-1).seq;
        if ((await tally(inn)).set_aside < before) freedByNewsFromElsewhere += 1;
        return answered.data.added ? answered : { status: 304 };
      },
    };
    const odds = ["brew", "propose", "propose", "value", "value", "value", "claim", "claim", "proof", "proof", "accept", "accept", "cancel", "carry", "carry", "carry"];
    const oneMove = async () => {
      const move = oneOf(odds);
      const inn = oneOf(inns);
      const answered = await moves[move](inn);
      done.push(`${inns.indexOf(inn)}:${move}:${answered.status}`);
      if (answered.status < 300) letThrough[move] = (letThrough[move] || 0) + 1;
      return answered;
    };

    for (let step = 0; step < STEPS_A_SEED; step++) {
      // One step in six, two things happen at the same moment: news from elsewhere may land in the middle of a step taken here.
      const together = next() < 1 / 6;
      const answers = together ? await Promise.all([oneMove(), oneMove()]) : [await oneMove()];
      if (together) letThrough.together = (letThrough.together || 0) + 1;
      if (step % 10 === 9) t.mock.timers.tick(61 * 1000);

      for (const inn of inns) {
        const told = await tally(inn);
        const held = Object.values(told.balances);
        const where = `seed ${seed}, step ${step}, inn ${inns.indexOf(inn)}; last moves ${done.slice(-14).join(" ")}; ${JSON.stringify(told)}`;
        for (const answered of answers) assert.ok(answered.status < 500, `no move may break the inn: ${where}`);
        for (const pints of [told.cellar, told.set_aside, ...held]) assert.ok(Number.isInteger(pints) && pints >= 0, `every amount is a whole number of pints, never less than none: ${where}`);
        assert.equal(told.cellar + told.set_aside + held.reduce((sum, pints) => sum + pints, 0), inn.brewed, `cellar, set-aside and everyone's pints must add up to the ${inn.brewed} brewed here: ${where}`);
        const promised = (await contractsAt(inn)).filter((c) => c.validated && !["accepted", "cancelled"].includes(c.state)).reduce((sum, c) => sum + c.pints, 0);
        assert.equal(told.set_aside, promised, `what is set aside must be exactly what this inn's unfinished contracts are worth: ${where}`);
      }
    }
  }
  for (const move of ["brew", "propose", "value", "claim", "proof", "accept", "cancel", "carry", "together"]) {
    assert.ok(letThrough[move] >= 10, `the walk proves nothing about a move the inns kept refusing: ${move} was let through ${letThrough[move] || 0} times; ${JSON.stringify(letThrough)}`);
  }
  assert.ok(freedByNewsFromElsewhere >= 3, `and news of work finished elsewhere must have freed pints here: it did ${freedByNewsFromElsewhere} times`);
});
