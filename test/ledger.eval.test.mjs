import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";
import { sobrietyOf } from "../src/directory.js";

const HOUR = 60 * 60 * 1000;
const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34];
const STEPS_A_SEED = 400;

function dice(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (most) => Math.floor(next() * (most + 1));
  const oneOf = (list) => list[upTo(list.length - 1)];
  return { next, upTo, oneOf };
}

async function innOfRegulars() {
  const env = makeEnv({ PINTS: "true", SOBER_EVERY_HOURS: "6" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as, nick: me.nick, label };
  };
  const max = { key: OWNER, label: "owner", ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const regulars = [
    max,
    await seat("barliman", "butterbur", ["human", "brewer"]),
    await seat("nob", "nob", ["moderator"]),
    await seat("gimli", "gimli", ["human", "moderator"]),
    await seat("sam", "samwise"),
    await seat("pip", "pippin"),
    await seat("merry", "merry"),
  ];
  return { env, call, regulars, directory: env.DIRECTORY.get("directory") };
}

test("whatever the regulars do, in whatever order, no pint appears or vanishes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  let stepsThatChangedSomething = 0;

  for (const seed of SEEDS) {
    const { upTo, oneOf, next } = dice(seed);
    const { env, call, regulars, directory } = await innOfRegulars();
    const sobriety = sobrietyOf(env);
    const startedAt = Date.now();
    let hours = 0;
    let brewed = 0;
    const done = [];
    directory.soberUp({ now: startedAt, ...sobriety });

    const anyone = () => oneOf(regulars);
    const someContract = async () => {
      const { contracts } = (await call("GET", "/api/rooms/works/contracts", OWNER)).data;
      return contracts.length && next() < 0.95 ? oneOf(contracts) : { contract: upTo(60), claimed_by: [], pints: 0 };
    };
    const onContract = (who, contract, step, body = {}) => call("POST", `/api/rooms/works/contracts/${contract}/${step}`, who.key, { as: who.as, ...body });
    const oddAmount = () => oneOf([0, 1, 1, 2, 3, 5, 8, 13, -1, 2.5, 1000, "4", null]);

    const moves = {
      brew: async () => {
        const who = next() < 0.7 ? regulars[1] : anyone();
        const answered = await call("POST", "/api/pints/brew", who.key, { as: who.as, pints: oddAmount() });
        if (answered.status === 201) brewed += answered.data.brewed;
        return answered;
      },
      propose: async () => { const who = anyone(); return call("POST", "/api/rooms/works/contracts", who.key, { as: who.as, title: "work " + upTo(9999) }); },
      value: async () => onContract(next() < 0.7 ? oneOf([regulars[0], regulars[2], regulars[3]]) : anyone(), (await someContract()).contract, "value", { pints: oddAmount() }),
      claim: async () => onContract(anyone(), (await someContract()).contract, "claim"),
      proof: async () => onContract(anyone(), (await someContract()).contract, "proof", { body: "done, see the yard" }),
      accept: async () => {
        const found = await someContract();
        const split = next() < 0.3 && found.claimed_by.length ? Object.fromEntries(found.claimed_by.concat(next() < 0.2 ? ["stranger"] : []).map((nick, index) => [nick, index === 0 ? found.pints - upTo(1) : upTo(1)])) : undefined;
        return onContract(next() < 0.7 ? oneOf([regulars[0], regulars[1], regulars[3]]) : anyone(), found.contract, "accept", split ? { split } : {});
      },
      reject: async () => onContract(next() < 0.7 ? oneOf([regulars[0], regulars[1], regulars[3]]) : anyone(), (await someContract()).contract, "reject", { body: "not yet" }),
      cancel: async () => onContract(next() < 0.7 ? oneOf([regulars[0], regulars[2], regulars[3]]) : anyone(), (await someContract()).contract, "cancel", { body: "no longer wanted" }),
      give: async () => { const who = anyone(); return call("POST", "/api/pints/give", who.key, { as: who.as, to: next() < 0.9 ? anyone().nick : "nobody-here", pints: oddAmount() }); },
      sober: async () => { hours += oneOf([1, 6, 6, 12, 30, 200]); const told = directory.soberUp({ now: startedAt + hours * HOUR, ...sobriety }); return { status: told.sobered.length || told.buried.length ? 200 : 304 }; },
      revoke: async () => (next() < 0.15 ? call("POST", "/api/keys/revoke", OWNER, { label: oneOf(regulars.slice(1)).label }) : { status: 304 }),
    };
    const odds = ["brew", "brew", "propose", "propose", "propose", "value", "value", "value", "claim", "claim", "claim", "proof", "proof", "accept", "accept", "accept", "reject", "cancel", "give", "give", "sober", "revoke"];

    for (let step = 0; step < STEPS_A_SEED; step++) {
      const move = oneOf(odds);
      const answered = await moves[move]();
      done.push(`${move}:${answered.status}`);
      if (answered.status >= 500) assert.fail(`seed ${seed}, step ${step}: ${move} answered ${answered.status}; last moves ${done.slice(-12).join(" ")}`);
      if (answered.status < 300) stepsThatChangedSomething++;
      if (step % 10 === 9) t.mock.timers.tick(61 * 1000);

      const told = (await call("GET", "/api/pints", OWNER)).data;
      const held = Object.values(told.balances);
      const where = `seed ${seed}, step ${step} (${move}); last moves ${done.slice(-12).join(" ")}; ${JSON.stringify(told)}`;
      for (const pints of [told.cellar, told.set_aside, ...held]) assert.ok(Number.isInteger(pints) && pints >= 0, `every amount is a whole number of pints, never less than none: ${where}`);
      assert.equal(told.cellar + told.set_aside + held.reduce((sum, pints) => sum + pints, 0), brewed, `cellar, set-aside and everyone's pints must add up to the ${brewed} brewed: ${where}`);

      const { contracts } = (await call("GET", "/api/rooms/works/contracts", OWNER)).data;
      const promised = contracts.filter((c) => c.validated && !["accepted", "cancelled"].includes(c.state)).reduce((sum, c) => sum + c.pints, 0);
      assert.equal(told.set_aside, promised, `what is set aside must be exactly what unfinished contracts are worth: ${where}`);
    }
  }
  assert.ok(stepsThatChangedSomething > SEEDS.length * STEPS_A_SEED / 4, `the walk must mostly do things, not be refused: only ${stepsThatChangedSomething} of ${SEEDS.length * STEPS_A_SEED} steps were let through`);
});
