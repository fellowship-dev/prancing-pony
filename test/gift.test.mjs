import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWhereABeerIsAPint(extra = { PINTS: "true", PINT_REACTION: "🍺" }) {
  const call = makeServer(extra);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const say = async (who, body) => (await call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body })).data.seq;
  const react = (who, to, emoji = "🍺", on) => call("POST", "/api/rooms/lobby/reactions", who.key, { as: who.as, to, emoji, on });
  const balances = async () => (await call("GET", "/api/pints", OWNER)).data.balances;
  const earn = async (who, pints) => {
    await call("POST", "/api/pints/brew", OWNER, { pints });
    const at = (by, path, body = {}) => call("POST", "/api/rooms/lobby/contracts" + path, by.key, { as: by.as, ...body });
    const n = (await at(max, "", { title: "work for " + who.nick })).data.contract;
    await at(max, `/${n}/value`, { pints });
    await at(who, `/${n}/claim`);
    await at(who, `/${n}/proof`, { body: "done" });
    await at(max, `/${n}/accept`);
  };
  return { call, max, sam, pip, say, react, balances, earn };
}

test("a beer on a line gives its author one of your pints", async () => {
  const { call, sam, pip, say, react, balances, earn } = await innWhereABeerIsAPint();
  assert.equal((await call("GET", "/api/rooms", sam.key)).data.pint_reaction, "🍺", "the inn tells a page which reaction is a pint");
  await earn(sam, 2);
  const line = await say(pip, "I fixed the stable door");

  const gift = await react(sam, line);
  assert.deepEqual([gift.status, gift.data.gave], [200, { to: "pippin", pints: 1, unit: "pints" }]);
  assert.deepEqual(await balances(), { samwise: 1, pippin: 1 });
  assert.equal((await react(sam, line)).data.gave, undefined, "the same beer twice is one pint");
  assert.deepEqual(await balances(), { samwise: 1, pippin: 1 });

  assert.equal((await react(sam, line, "🍺", false)).status, 200);
  assert.deepEqual(await balances(), { samwise: 1, pippin: 1 }, "taking the beer off does not take the pint back: a gift is final");
  assert.equal((await react(sam, line, "🎉")).data.gave, undefined, "any other reaction is only a reaction");
});

test("an empty pocket, your own line, and a name with no key give nothing", async () => {
  const { call, sam, pip, say, react, balances, earn } = await innWhereABeerIsAPint({ PINTS: "true", PINT_REACTION: "🍺", OPEN_DOOR: "true" });
  const pipsLine = await say(pip, "anyone buying?");
  const broke = await react(sam, pipsLine);
  assert.deepEqual([broke.status, broke.data.error], [409, "you hold no pints to give"]);
  assert.equal((await call("GET", "/api/rooms/lobby/messages", sam.key)).data.messages.at(-1).reactions, undefined, "and no beer is left on the line");

  await earn(sam, 1);
  const own = await say(sam, "what a fine job I did");
  assert.equal((await react(sam, own)).status, 400, "you cannot buy yourself a pint");

  const guest = (await call("POST", "/api/hello", null, {})).data;
  const guestLine = (await call("POST", "/api/rooms/lobby/messages", null, { as: guest.as, body: "hello from the road" })).data.seq;
  assert.equal((await react(sam, guestLine)).status, 409, "a guest's name has no key to hold a pint");
  assert.equal((await call("POST", "/api/rooms/lobby/reactions", null, { as: guest.as, to: pipsLine, emoji: "🍺" })).status, 403, "guests hold no pints to give");
  assert.equal((await react(sam, 999)).status, 404);
  assert.deepEqual(await balances(), { samwise: 1 });
});

test("unless the inn says so, a beer is only a beer", async () => {
  const { call, sam, pip, say, react, balances, earn } = await innWhereABeerIsAPint({ PINTS: "true" });
  assert.equal((await call("GET", "/api/rooms", sam.key)).data.pint_reaction, null);
  await earn(sam, 1);
  const line = await say(pip, "thirsty work");
  assert.equal((await react(sam, line)).data.gave, undefined);
  assert.deepEqual(await balances(), { samwise: 1 });

  const noPints = await innWhereABeerIsAPint({ PINT_REACTION: "🍺" });
  assert.equal((await noPints.call("GET", "/api/rooms", noPints.sam.key)).data.pint_reaction, null, "without the pints pack there is nothing to give");
  const offPalette = await innWhereABeerIsAPint({ PINTS: "true", PINT_REACTION: "🥃" });
  assert.equal((await offPalette.call("GET", "/api/rooms", offPalette.sam.key)).data.pint_reaction, null, "a reaction that is not in the palette cannot be the pint");
});

test("two beers at the same moment from one pint: one is given, one is refused, and the room says no more than the ledger", async () => {
  const { call, sam, pip, max, say, react, balances, earn } = await innWhereABeerIsAPint();
  await earn(sam, 1);
  const first = await say(pip, "one");
  const second = await say(max, "two");
  const answers = await Promise.all([react(sam, first), react(sam, second)]);
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
  assert.equal(answers.filter((a) => a.data.gave).length, 1, "one answer says a pint was given");
  const lines = (await call("GET", "/api/rooms/lobby/messages", sam.key)).data.messages;
  assert.equal(lines.filter((line) => line.reactions && line.reactions["🍺"]).length, 1, "one beer is on a line");
  const held = await balances();
  assert.equal((held.pippin || 0) + (held["@innkeeper"] || 0), 1, "one pint moved");
  assert.equal(held.samwise, undefined);
});

test("a beer that cannot be put on the line gives its pint back", async () => {
  const { sam, pip, say, react, balances, earn } = await innWhereABeerIsAPint();
  await earn(sam, 40);
  const line = await say(pip, "generous today");
  const lines = [];
  for (let n = 0; n < 31; n++) lines.push(await say(pip, "line " + n).catch(() => null));
  let refused = 0;
  for (const to of [line, ...lines.filter(Boolean)]) refused += (await react(sam, to)).status === 429 ? 1 : 0;
  assert.ok(refused > 0, "the line limit stops a run of beers");
  const held = await balances();
  assert.equal(held.samwise + held.pippin, 40, "and a refused beer's pint is back in the pocket it came from");
});
