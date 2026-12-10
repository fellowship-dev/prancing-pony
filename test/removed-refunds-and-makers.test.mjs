import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";

const ARCHIVED = "this room is archived: it takes no new lines until a moderator or the innkeeper brings it back; it can still be read";

async function anInn(extra = {}) {
  const env = makeEnv(extra);
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, label, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const at = (who, path, body = {}) => call("POST", `/api/rooms/lobby${path}`, who.key, { as: who.as, ...body });
  const remove = async (name) => {
    const answered = await call("POST", "/api/people/remove", OWNER, { as: max.as, name });
    await settle();
    assert.deepEqual([answered.status, answered.data.removed], [200, name], `the innkeeper removes ${name}: ${JSON.stringify(answered.data)}`);
  };
  const brew = async (pints) => assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints })).status, 201);
  const work = async (title, pints, takers) => {
    const { code: contract } = (await at(max, "/contracts", { title })).data;
    const step = async (who, name, body = {}) => {
      const answered = await at(who, `/contracts/${contract}/${name}`, body);
      assert.equal(answered.status, 200, `${name} of ${title} by ${who.nick}: ${JSON.stringify(answered.data)}`);
    };
    await step(max, "value", { pints });
    for (const taker of takers) await step(taker, "claim");
    return step;
  };
  const tally = async () => {
    const { cellar, set_aside, balances } = (await call("GET", "/api/pints", OWNER)).data;
    return { cellar, set_aside, samwise: balances.samwise ?? 0, pippin: balances.pippin ?? 0 };
  };
  const whileTheBeerIsOnItsWay = (happens) => {
    const lobby = env.ROOMS.get(env.ROOMS.idFromName("lobby"));
    const inItsTurn = lobby.react.bind(lobby);
    lobby.react = async (reaction) => {
      lobby.react = inItsTurn;
      await happens();
      return inItsTurn(reaction);
    };
  };
  const everyMakerOnRecord = () => env.DIRECTORY.get(env.DIRECTORY.idFromName("directory")).sql.exec("SELECT holder FROM invite_makers").toArray().map((row) => row.holder);
  const forgetWhoMadeEveryInvitation = () => env.DIRECTORY.get(env.DIRECTORY.idFromName("directory")).sql.exec("DELETE FROM invite_makers");
  return { call, at, remove, brew, work, tally, whileTheBeerIsOnItsWay, everyMakerOnRecord, forgetWhoMadeEveryInvitation, max, sam: await seat("sam", "samwise"), pip: await seat("pip", "pippin") };
}

async function aBeerRefusedAfterItsPintWasGiven(removedMeanwhile) {
  const { call, at, remove, brew, work, tally, whileTheBeerIsOnItsWay, max, sam, pip } = await anInn({ PINTS: "true", PINT_REACTION: "🍺" });
  await brew(2);
  const step = await work("Sweep the yard", 2, [pip]);
  await step(pip, "proof", { body: "swept, see the yard" });
  await step(max, "accept");
  const line = (await at(sam, "/messages", { body: "I fixed the stable door" })).data.seq;
  assert.deepEqual(await tally(), { cellar: 0, set_aside: 0, samwise: 0, pippin: 2 });

  let onItsWay = null;
  whileTheBeerIsOnItsWay(async () => {
    onItsWay = await tally();
    await remove(removedMeanwhile);
    assert.equal((await at(max, "/archive")).status, 200);
  });
  const beer = await at(pip, "/reactions", { to: line, emoji: "🍺" });
  assert.deepEqual(onItsWay, { cellar: 0, set_aside: 0, samwise: 1, pippin: 1 }, "the pint is with the author of the line before the beer is put on it");
  assert.deepEqual([beer.status, beer.data.error], [409, ARCHIVED], "the room was put away meanwhile, so the beer is refused");
  return { call, tally, sam, pip };
}

test("a beer refused after its pint was given: the pint goes back to the giver though the one it was given to was removed meanwhile", async () => {
  const { call, tally, sam } = await aBeerRefusedAfterItsPintWasGiven("samwise");
  assert.equal((await call("GET", "/api/rooms", sam.key)).status, 401, "the receiver's key is refused");
  assert.deepEqual(await tally(), { cellar: 0, set_aside: 0, samwise: 0, pippin: 2 }, "a removed key keeps no pint for a beer that never reached the line, and the giver has it back");
});

test("a beer refused after its pint was given: the pint goes back to the giver though the giver was removed meanwhile, and stays on their account", async () => {
  const { call, tally, pip } = await aBeerRefusedAfterItsPintWasGiven("pippin");
  assert.equal((await call("GET", "/api/rooms", pip.key)).status, 401, "the giver's key is refused");
  assert.deepEqual(await tally(), { cellar: 0, set_aside: 0, samwise: 0, pippin: 2 }, "the pint was the giver's own and is theirs again: nobody else keeps a pint for a beer that never reached the line");
});

test("work shared with someone since removed: at acceptance whoever still stands is paid their share and the removed taker's share returns to the cellar, and work of theirs that is cancelled returns all of its pints", async () => {
  const { remove, brew, work, tally, max, sam, pip } = await anInn({ PINTS: "true" });
  await brew(7);
  const mend = await work("Mend the gate", 5, [sam, pip]);
  await mend(sam, "proof", { body: "mended, see the gate" });
  const sweep = await work("Sweep the yard", 2, [pip]);
  assert.deepEqual(await tally(), { cellar: 0, set_aside: 7, samwise: 0, pippin: 0 });

  await remove("pippin");
  assert.deepEqual(await tally(), { cellar: 0, set_aside: 7, samwise: 0, pippin: 0 }, "removal moves no pints set aside for work the removed person took");
  await mend(max, "accept");
  assert.deepEqual(await tally(), { cellar: 2, set_aside: 2, samwise: 3, pippin: 0 }, "shared equally, three of five are the first taker's and are paid; the removed taker's two return to the cellar");
  await sweep(max, "cancel", { body: "nobody is left to do it" });
  assert.deepEqual(await tally(), { cellar: 4, set_aside: 0, samwise: 3, pippin: 0 }, "cancelled work taken by someone removed returns what was set aside for it");
});

test("it is the maker of an invitation that counts, not who opened the room: one the innkeeper made to a bounded room still lets someone in after whoever opened the room is removed", async () => {
  const { call, remove, sam } = await anInn({ ROOM_INVITES: "true" });
  assert.equal((await call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" })).status, 201);
  const ofTheOpener = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc", uses: 2 })).data.code;
  const ofTheInnkeeper = (await call("POST", "/api/invites", OWNER, { room: "hunt", stem: "warg", uses: 2 })).data.code;
  const redeem = (code) => call("POST", "/api/invites/redeem", null, { code });

  await remove("samwise");
  assert.equal((await redeem(ofTheOpener)).status, 410, "the removed opener's own invitation lets nobody in");
  const letIn = await redeem(ofTheInnkeeper);
  assert.deepEqual([letIn.status, letIn.data.nick, letIn.data.only], [201, "warg-1", "hunt"], `the innkeeper's invitation to the same room still does: ${JSON.stringify(letIn.data.error)}`);
  assert.equal((await call("GET", "/api/rooms/hunt/messages", letIn.data.key)).status, 200, "and the key it hands out opens the room");
});

test("the innkeeper is on record as the maker of an invitation the innkeeper makes, and an invitation with no maker on record, as one made before makers were recorded, still lets someone in", async () => {
  const { call, remove, everyMakerOnRecord, forgetWhoMadeEveryInvitation } = await anInn();
  const { code } = (await call("POST", "/api/invites", OWNER, { rooms: ["lobby"], uses: 2 })).data;
  assert.deepEqual(everyMakerOnRecord(), ["owner"], "the innkeeper's key is recorded as the maker");
  forgetWhoMadeEveryInvitation();
  assert.deepEqual(everyMakerOnRecord(), []);

  await remove("samwise");
  const letIn = await call("POST", "/api/invites/redeem", null, { code });
  assert.deepEqual([letIn.status, typeof letIn.data.key, letIn.data.rooms], [201, "string", ["lobby"]], `with no maker on record there is nobody whose removal ends it: ${JSON.stringify(letIn.data.error)}`);
  assert.equal((await call("GET", "/api/rooms", letIn.data.key)).status, 200, "and the key it hands out opens the door");
});
