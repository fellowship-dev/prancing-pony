import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, makeServer, serverOn } from "./inn.mjs";
import { sobrietyOf } from "../src/directory.ts";

const HOUR = 60 * 60 * 1000;
const WEST_OWNER = "the-west-host";
const READS_AS_ANOTHER = "that reads as someone else's username here; choose a display name that is not another's name";
const READS_AS_THE_INNKEEPER = "that reads as the innkeeper; choose a display name that is not the innkeeper's name or title";
const TOO_MANY_MARKS = "a display name carries at most two accents or other marks on one letter";

const seatAt = (call, owner = OWNER) => async (label, name) => {
  const key = (await call("POST", "/api/keys", owner, { label })).data.key;
  return { key, ...(await call("POST", "/api/hello", key, { name })).data };
};
const setAt = (call) => (who, display) => call("POST", "/api/display", who.key, { as: who.as, display });

async function innWithTwoSeats() {
  const call = makeServer();
  const seat = seatAt(call);
  return { call, set: setAt(call), sam: await seat("sam", "samwise"), pip: await seat("pip", "pippin") };
}

test("a display name that reads as a buried name is refused as a living one is", async () => {
  const env = makeEnv({ PINTS: "true", SOBER_EVERY_HOURS: "6" });
  const call = serverOn(env);
  const directory = env.DIRECTORY.get("directory");
  const sobriety = sobrietyOf(env);
  const start = Date.now();
  const ring = (hoursLater) => directory.soberUp({ now: start + hoursLater * HOUR, ...sobriety });
  ring(0);
  const seat = seatAt(call);
  const pip = await seat("pip", "pippin");
  const sam = await seat("sam", "samwise");
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const n = (await at(max, "", { title: "Mend the stable door" })).data.contract;
  await at(max, `/${n}/value`, { pints: 1 });
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "done" });
  await at(max, `/${n}/accept`);
  for (const hour of [6, 12, 18, 24]) ring(hour);
  assert.deepEqual(ring(30).buried, ["sam"], "sam's key sobered to nothing and a day went by");
  assert.deepEqual((await call("GET", "/api/gravestones", OWNER)).data.gravestones.map((stone) => stone.nick), ["samwise"]);
  assert.equal((await call("POST", "/api/hello", pip.key, { name: "samwise" })).status, 409, "the buried name is nobody's to take");

  for (const copy of ["Samwise", "samwise", "S a m w i s e", "Ѕamwіѕе"]) {
    const refused = await setAt(call)(pip, copy);
    assert.deepEqual([refused.status, refused.data.error], [409, READS_AS_ANOTHER], `${copy}: a name on a gravestone is not one to be shown under`);
  }
  assert.equal((await setAt(call)(pip, "Samwise the Brave")).status, 200, "a name that holds a buried one and more is not that name");
});

test("a display name that reads as a name that spoke on another host is refused to all but the key handed that name", async () => {
  const east = makeServer();
  const west = makeServer({ OWNER_TOKEN: WEST_OWNER });
  await east("POST", "/api/rooms", OWNER, { name: "lobby" });
  await west("POST", "/api/rooms", WEST_OWNER, { name: "lobby" });
  const sam = await seatAt(east)("sam", "sam");
  const max = (await east("POST", "/api/hello", OWNER, { name: "max" })).data;
  assert.equal((await east("POST", "/api/rooms/lobby/messages", sam.key, { as: sam.as, body: "second breakfast" })).status, 201);
  assert.equal((await east("POST", "/api/rooms/lobby/messages", OWNER, { as: max.as, body: "last orders" })).status, 201);
  assert.deepEqual((await west("POST", "/api/rooms/lobby/import", WEST_OWNER, { records: (await east("GET", "/api/rooms/lobby/messages", OWNER)).data.messages })).data, { added: 2, rejected: 0 });

  const ted = await seatAt(west, WEST_OWNER)("ted", "ted");
  for (const copy of ["Sam", "Max"]) {
    const refused = await setAt(west)(ted, copy);
    assert.deepEqual([refused.status, refused.data.error], [409, READS_AS_ANOTHER], `${copy}: lines stand under that name here, said on the other host`);
  }

  const samOnWest = (await west("POST", "/api/keys", WEST_OWNER, { label: "sam-west" })).data.key;
  assert.equal((await west("POST", "/api/rooms/lobby/messages", samOnWest, { as: sam.as, body: "and elevenses" })).status, 201);
  assert.deepEqual((await setAt(west)({ key: samOnWest, as: sam.as }, "Sam")).data, { name: "sam", display: "Sam" }, "whoever was handed the name writes it their way");
  const maxOnWest = (await west("POST", "/api/hello", WEST_OWNER, { name: "max" })).data;
  assert.deepEqual((await setAt(west)({ key: WEST_OWNER, as: maxOnWest.as }, "Max")).data, { name: "@max", display: "Max" }, "and so does the second host's innkeeper under the same name");
});

test("a display name that reads as the name of someone removed from the inn stays refused", async () => {
  const { call, set, pip } = await innWithTwoSeats();
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  assert.equal((await call("POST", "/api/people/remove", OWNER, { as: max.as, name: "samwise" })).status, 200);
  const refused = await set(pip, "Samwise");
  assert.deepEqual([refused.status, refused.data.error], [409, READS_AS_ANOTHER], "a removed name stays held");
});

test("a display name that reads as the innkeeper is refused, with or without the @ and in any letter case", async () => {
  const { call, set, sam } = await innWithTwoSeats();
  for (const copy of ["Innkeeper", "innkeeper", "INNKEEPER", "Inn Keeper", "@Innkeeper", "＠innkeeper", "Іnnkeeper", "Ｉｎｎｋｅｅｐｅｒ", "Owner", "@owner"]) {
    const refused = await set(sam, copy);
    assert.deepEqual([refused.status, refused.data.error], [409, READS_AS_THE_INNKEEPER], `${copy}: the innkeeper's lines stand under @owner unless another name was asked for, and who shows the tag innkeeper beside them`);
  }
  assert.equal((await set(sam, "Innkeeper's friend")).status, 200, "a name that holds the word and more is not the innkeeper");
  assert.equal((await set(sam, "The Innkeeper")).status, 200, "nor is one with a word before it, as Pippin Took is not pippin");

  const unnamed = (await call("POST", "/api/hello", OWNER, {})).data;
  assert.equal(unnamed.nick, "@owner", "what the innkeeper is shown as when no name was asked for");
  assert.deepEqual((await set({ key: OWNER, as: unnamed.as }, "Innkeeper")).data, { name: "@owner", display: "Innkeeper" }, "the innkeeper may be shown as what they are");
});

test("a display name with more than two marks stacked on one letter is refused", async () => {
  const { set, sam } = await innWithTwoSeats();
  for (const [what, display] of [
    ["three accents on one letter", "Ś̂̃am"],
    ["a letter that came with its accent and two more", "Sá̂̃m"],
    ["a pile on every letter", "G̀́̂̃̄a̖̗̘̙ǹ́̂̃dalf"],
    ["marks below and above together", "Sậ́m"],
    ["enclosing marks among them", "S⃝́̂am"],
  ]) {
    const refused = await set(sam, display);
    assert.deepEqual([refused.status, refused.data.error], [400, TOO_MANY_MARKS], what);
  }
  for (const own of ["Việt", "Việt", "José", "Sá̂m", "สิทธิ์", "Sam ❤️"]) {
    assert.deepEqual((await set(sam, own)).data, { name: "samwise", display: own }, `${JSON.stringify(own)}: up to two marks on a letter is how people write`);
  }
});

test("a display name reads as a username whatever marks are put on its letters", async () => {
  const { set, sam } = await innWithTwoSeats();
  for (const copy of ["píppín", "P̃ḯppin", "pippiń", "p̀́̂̃̄ippin", "p̶i̶p̶p̶i̶n̶"]) {
    const refused = await set(sam, copy);
    assert.deepEqual([refused.status, refused.data.error], [409, READS_AS_ANOTHER], JSON.stringify(copy));
  }
});
