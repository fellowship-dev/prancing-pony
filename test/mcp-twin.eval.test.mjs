import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, dice, makeEnv, serverOn, readThroughTheFence } from "./inn.mjs";

const SEEDS = [1, 2, 3, 5, 8, 13];
const STEPS_A_SEED = 300;
const STEPS = ["propose", "value", "claim", "release", "prove", "accept", "reject", "cancel", "give"];

const throughHttp = (call) => async (who, step, { contract, ...said } = {}) => {
  const body = { as: who.as, ...said };
  const answered = step === "contracts" ? await call("GET", "/api/rooms/works/contracts", who.key)
    : step === "pints" ? await call("GET", "/api/pints", who.key)
    : step === "give" ? await call("POST", "/api/pints/give", who.key, body)
    : step === "propose" ? await call("POST", "/api/rooms/works/contracts", who.key, body)
    : await call("POST", `/api/rooms/works/contracts/${contract}/${step === "prove" ? "proof" : step}`, who.key, body);
  return answered.status < 300 ? answered.data : { refused: answered.data.error };
};

const throughMcp = (call) => async (who, step, said = {}) => {
  const { result } = (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: step, arguments: { room: "works", as: who.as, ...said } } })).data;
  const text = result.content[0].text;
  return result.isError ? { refused: text } : readThroughTheFence(text);
};

async function innOfRegulars(doorOver) {
  const call = serverOn(makeEnv({ PINTS: "true" }));
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const regulars = [
    { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data },
    await seat("barliman", "butterbur", ["human", "brewer"]),
    await seat("nob", "nob", ["moderator"]),
    await seat("gimli", "gimli", ["human", "moderator"]),
    await seat("sam", "samwise"),
    await seat("pip", "pippin"),
    await seat("merry", "merry"),
  ];
  return { call, regulars, door: doorOver(call) };
}

const SEATS = [0, 1, 2, 3, 4, 5, 6];
const BREWER = 1;
const MODERATORS = [0, 2, 3];
const HUMANS = [0, 1, 3];
const HANDS = [4, 5, 6];

async function walkTheTwins(clock, otherDoor, letThrough = {}) {
  for (const seed of SEEDS) {
    const { upTo, oneOf, next } = dice(seed);
    const twins = [await innOfRegulars(throughHttp), await innOfRegulars(otherDoor)];
    const done = [];

    const atBoth = async (seat, step, said) => {
      const answers = [];
      for (const inn of twins) answers.push(await inn.door(inn.regulars[seat], step, said));
      return answers;
    };
    const nicks = twins[0].regulars.map((who) => who.nick);
    const someContract = async (...ripeStates) => {
      const { contracts } = await twins[0].door(twins[0].regulars[0], "contracts");
      const ripe = contracts.filter((c) => ripeStates.includes(c.state));
      if (ripe.length && next() < 0.85) return oneOf(ripe);
      return contracts.length && next() < 0.9 ? oneOf(contracts) : { contract: upTo(60), claimed_by: [], pints: 0 };
    };
    const mostly = (seats) => (next() < 0.8 ? oneOf(seats) : oneOf(SEATS));
    const oneWhoTookIt = (found) => {
      const tookIt = SEATS.filter((seat) => found.claimed_by.includes(nicks[seat]));
      return tookIt.length && next() < 0.8 ? oneOf(tookIt) : oneOf(SEATS);
    };

    const moves = {
      propose: async (step) => [oneOf(SEATS), { title: "work of step " + step }],
      value: async () => [mostly(MODERATORS), { contract: (await someContract("proposed", "open", "claimed")).contract, pints: oneOf([0, 1, 1, 2, 3, 5, 8]) }],
      claim: async () => [mostly(HANDS), { contract: (await someContract("proposed", "open", "claimed")).contract }],
      release: async () => { const found = await someContract("claimed"); return [oneWhoTookIt(found), { contract: found.contract }]; },
      prove: async (step) => { const found = await someContract("claimed"); return [oneWhoTookIt(found), { contract: found.contract, body: "done at step " + step }]; },
      accept: async () => {
        const found = await someContract("proven");
        const lastTakesAll = found.claimed_by.length > 1 && next() < 0.6;
        return [mostly(HUMANS), { contract: found.contract, ...(lastTakesAll ? { split: Object.fromEntries(found.claimed_by.map((nick, index) => [nick, index === found.claimed_by.length - 1 ? found.pints : 0])) } : {}) }];
      },
      reject: async (step) => [mostly(HUMANS), { contract: (await someContract("proven")).contract, body: "not yet, at step " + step }],
      cancel: async () => [mostly(MODERATORS), { contract: (await someContract("proposed", "open", "claimed", "proven")).contract, body: "no longer wanted" }],
      give: async () => {
        const { balances } = await twins[0].door(twins[0].regulars[0], "pints");
        const flush = SEATS.filter((seat) => balances[nicks[seat]] > 0);
        return [flush.length && next() < 0.8 ? oneOf(flush) : oneOf(SEATS), { to: next() < 0.9 ? oneOf(nicks) : "nobody-here", pints: oneOf([1, 1, 2]) }];
      },
    };
    const odds = ["propose", "propose", "value", "value", "value", "claim", "claim", "claim", "claim", "release", "prove", "prove", "accept", "accept", "accept", "reject", "cancel", "give", "give"];

    for (let step = 0; step < STEPS_A_SEED; step++) {
      if (step % 25 === 0) {
        for (const inn of twins) await inn.call("POST", "/api/pints/brew", inn.regulars[BREWER].key, { as: inn.regulars[BREWER].as, pints: 8 });
      }
      const move = oneOf(odds);
      const [seat, said] = await moves[move](step);
      const [overHttp, overTheOther] = await atBoth(seat, move, said);
      done.push(`${nicks[seat]}:${move}:${overHttp.refused ? "refused" : "done"}`);
      const where = `seed ${seed}, step ${step}: ${nicks[seat]} ${move} ${JSON.stringify(said)}; last moves ${done.slice(-12).join(" ")}`;

      assert.notEqual(overHttp.refused, "server error", `no step may break the inn: ${where}`);
      assert.deepEqual(overTheOther, overHttp, `one step gets the same answer at either door: ${where}`);
      for (const asked of ["contracts", "pints"]) {
        const [toldOverHttp, toldOverTheOther] = await atBoth(0, asked);
        assert.deepEqual(toldOverTheOther, toldOverHttp, `after the same steps both doors show the same ${asked}: ${where}`);
      }
      if (!overHttp.refused) {
        letThrough[move] = (letThrough[move] || 0) + 1;
        if (said.split) letThrough.split = (letThrough.split || 0) + 1;
      }
      clock.tick(7 * 1000);
    }

    const [linesHere, linesThere] = await Promise.all(twins.map(async (inn) => (await inn.call("GET", "/api/rooms/works/messages?limit=200", OWNER)).data.messages.map(({ seq, id, nick, body }) => ({ seq, id, nick, body }))));
    assert.deepEqual(linesThere, linesHere, `seed ${seed}: the room reads the same, line for line and record for record, whichever door the steps came through`);
  }
  return letThrough;
}

test("the same walk of work and pints through the MCP door and through HTTP leaves twin inns in the same state", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const letThrough = await walkTheTwins(t.mock.timers, throughMcp);
  for (const step of [...STEPS, "split"]) {
    assert.ok(letThrough[step] >= 10, `the walk proves nothing about a step the inns kept refusing: ${step} was let through ${letThrough[step] || 0} times; ${JSON.stringify(letThrough)}`);
  }
});

test("the walk catches a door that loses the split on its way in", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const losingTheSplit = (call) => {
    const door = throughMcp(call);
    return (who, step, { split, ...said } = {}) => door(who, step, said);
  };
  await assert.rejects(walkTheTwins(t.mock.timers, losingTheSplit), /one step gets the same answer at either door/, "a walk that passes a door which drops what it was told would pass any door");
});
