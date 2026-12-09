import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, dice, makeEnv, serverOn } from "./inn.mjs";
import { sobrietyOf } from "../src/directory.js";

const HOUR = 60 * 60 * 1000;
const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34];
const STEPS_A_SEED = 400;

async function innOfRegulars() {
  const env = makeEnv({ PINTS: "true", SOBER_EVERY_HOURS: "6", PINT_REACTION: "🍺" });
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
  const letThrough = {};
  let buried = 0;
  let gifts = 0;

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
    const someContract = async (...ripeStates) => {
      const { contracts } = (await call("GET", "/api/rooms/works/contracts", OWNER)).data;
      const ripe = contracts.filter((c) => ripeStates.includes(c.state));
      if (ripe.length && next() < 0.8) return oneOf(ripe);
      return contracts.length && next() < 0.9 ? oneOf(contracts) : { contract: upTo(60), claimed_by: [], pints: 0 };
    };
    const oneWhoTookIt = (found) => regulars.find((who) => found.claimed_by.includes(who.nick)) || anyone();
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
      value: async () => onContract(next() < 0.7 ? oneOf([regulars[0], regulars[2], regulars[3]]) : anyone(), (await someContract("proposed", "open", "claimed")).contract, "value", { pints: oddAmount() }),
      claim: async () => onContract(anyone(), (await someContract("proposed", "open", "claimed")).contract, "claim"),
      proof: async () => { const found = await someContract("claimed"); return onContract(next() < 0.8 ? oneWhoTookIt(found) : anyone(), found.contract, "proof", { body: "done, see the yard" }); },
      accept: async () => {
        const found = await someContract("proven");
        const split = next() < 0.3 && found.claimed_by.length ? Object.fromEntries(found.claimed_by.concat(next() < 0.2 ? ["stranger"] : []).map((nick, index) => [nick, index === 0 ? found.pints - upTo(1) : upTo(1)])) : undefined;
        return onContract(next() < 0.7 ? oneOf([regulars[0], regulars[1], regulars[3]]) : anyone(), found.contract, "accept", split ? { split } : {});
      },
      reject: async () => onContract(next() < 0.7 ? oneOf([regulars[0], regulars[1], regulars[3]]) : anyone(), (await someContract("proven")).contract, "reject", { body: "not yet" }),
      cancel: async () => onContract(next() < 0.7 ? oneOf([regulars[0], regulars[2], regulars[3]]) : anyone(), (await someContract("proposed", "open", "claimed", "proven")).contract, "cancel", { body: "no longer wanted" }),
      give: async () => {
        const { balances } = (await call("GET", "/api/pints", OWNER)).data;
        const flush = regulars.filter((who) => balances[who.nick] > 0);
        const who = flush.length && next() < 0.8 ? oneOf(flush) : anyone();
        return call("POST", "/api/pints/give", who.key, { as: who.as, to: next() < 0.9 ? anyone().nick : "nobody-here", pints: next() < 0.6 ? 1 : oddAmount() });
      },
      say: async () => { const who = anyone(); return call("POST", "/api/rooms/works/messages", who.key, { as: who.as, body: "a round for the house " + upTo(9999) }); },
      // A beer on a line is one pint from the one who reacts to the one who wrote it; now and then two at the same moment.
      beer: async () => {
        const { balances } = (await call("GET", "/api/pints", OWNER)).data;
        const flush = regulars.filter((who) => balances[who.nick] > 0);
        const who = flush.length && next() < 0.8 ? oneOf(flush) : anyone();
        const lines = (await call("GET", "/api/rooms/works/messages?limit=200", OWNER)).data.messages;
        const beerOn = (line) => call("POST", "/api/rooms/works/reactions", who.key, { as: who.as, to: line ? line.seq : upTo(9999), emoji: "🍺", on: next() < 0.9 });
        const pocket = who === regulars[0] ? "@innkeeper" : who.nick;
        const before = balances[pocket] || 0;
        const answers = await Promise.all(next() < 0.3 ? [beerOn(oneOf(lines)), beerOn(oneOf(lines))] : [beerOn(oneOf(lines))]);
        const said = answers.filter((answered) => answered.data?.gave).length;
        const after = (await call("GET", "/api/pints", OWNER)).data.balances[pocket] || 0;
        assert.equal(before - after, said, `seed ${seed}: ${who.nick} was told ${said} pints were given and holds ${before - after} fewer; last moves ${done.slice(-12).join(" ")}`);
        if (said) gifts += said;
        return answers.find((answered) => answered.data?.gave) || answers[0];
      },
      sober: async () => { hours += oneOf([1, 6, 6, 12, 30, 200]); const told = directory.soberUp({ now: startedAt + hours * HOUR, ...sobriety }); buried += told.buried.length; return { status: told.sobered.length || told.buried.length ? 200 : 304 }; },
      revoke: async () => (next() < 0.15 ? call("POST", "/api/keys/revoke", OWNER, { label: oneOf(regulars.slice(1)).label }) : { status: 304 }),
    };
    const odds = ["brew", "brew", "propose", "propose", "propose", "value", "value", "value", "claim", "claim", "claim", "proof", "proof", "accept", "accept", "accept", "reject", "cancel", "give", "give", "say", "say", "beer", "beer", "beer", "sober", "revoke"];

    for (let step = 0; step < STEPS_A_SEED; step++) {
      const move = oneOf(odds);
      const answered = await moves[move]();
      done.push(`${move}:${answered.status}`);
      if (answered.status >= 500) assert.fail(`seed ${seed}, step ${step}: ${move} answered ${answered.status}; last moves ${done.slice(-12).join(" ")}`);
      if (answered.status < 300) letThrough[move] = (letThrough[move] || 0) + 1;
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
  for (const move of ["brew", "propose", "value", "claim", "proof", "accept", "reject", "cancel", "give", "sober", "revoke"]) {
    assert.ok(letThrough[move] >= 10, `the walk proves nothing about a move the inn kept refusing: ${move} was let through ${letThrough[move] || 0} times; ${JSON.stringify(letThrough)}`);
  }
  assert.ok(gifts >= 10, `and beers must have moved pints: ${gifts} did`);
  assert.ok(buried >= 3, `and it must reach the graveyard: ${buried} keys were buried`);
});
