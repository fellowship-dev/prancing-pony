import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const WEST_OWNER = "the-west-host";
const NAME_IS_TAKEN = "that name is taken; ask for another, or for none and the inn will propose one";
const READS_AS_ANOTHER = "that reads as someone else's username here; choose a display name that is not another's name";
const READS_AS_THE_INNKEEPER = "that reads as the innkeeper; choose a display name that is not the innkeeper's name or title";

const seatAt = (call, owner = OWNER) => async (label, name) => {
  const key = (await call("POST", "/api/keys", owner, { label })).data.key;
  return { key, ...(await call("POST", "/api/hello", key, { name })).data };
};
const setAt = (call) => (who, display) => call("POST", "/api/display", who.key, { as: who.as, display });

async function innWithBillAndPippin() {
  const call = makeServer();
  const seat = seatAt(call);
  return { call, set: setAt(call), bill: await seat("bill", "bill"), pip: await seat("pip", "pippin") };
}

for (const title of ["innkeeper", "owner"]) {
  test(`an ordinary key that asks for the username ${title} is refused as it is for a taken name`, async () => {
    const call = makeServer();
    const key = (await call("POST", "/api/keys", OWNER, { label: "bill" })).data.key;
    const answered = await call("POST", "/api/hello", key, { name: title });
    assert.deepEqual([answered.status, answered.data.error], [409, NAME_IS_TAKEN], `${title}: who shows the tag innkeeper beside the innkeeper, whose lines stand under @owner unless another name was asked for`);
  });
}

test("an ordinary key that asks for a free username gets it, and the innkeeper is shown as Innkeeper when nobody holds that username", async () => {
  const call = makeServer();
  const key = (await call("POST", "/api/keys", OWNER, { label: "bill" })).data.key;
  const answered = await call("POST", "/api/hello", key, { name: "bill" });
  assert.deepEqual([answered.status, answered.data.nick], [200, "bill"], "a free name that is nobody's title is given");
  const unnamed = (await call("POST", "/api/hello", OWNER, {})).data;
  assert.equal(unnamed.nick, "@owner", "what the innkeeper is shown as when no name was asked for");
  assert.deepEqual((await setAt(call)({ key: OWNER, as: unnamed.as }, "Innkeeper")).data, { name: "@owner", display: "Innkeeper" }, "the innkeeper may be shown as what they are");
});

test("a display name in plain Latin letters that reads as the innkeeper is refused as Innkeeper is", async () => {
  const { set, bill } = await innWithBillAndPippin();
  const copies = ["lnnkeeper", "0wner", "Innkeeper_", "Inn-keeper"];
  const answered = [];
  for (const copy of copies) {
    const { status, data } = await set(bill, copy);
    answered.push([copy, status, data.error]);
  }
  assert.deepEqual(answered, copies.map((copy) => [copy, 409, READS_AS_THE_INNKEEPER]), "a lowercase L for a capital i, a zero for an o, a trailing underscore and a hyphen between the words each read as the innkeeper");
});

test("a display name with capital i for the lowercase L of another's username is refused as reading as it", async () => {
  const { set, pip } = await innWithBillAndPippin();
  const refused = await set(pip, "BiII");
  assert.deepEqual([refused.status, refused.data.error], [409, READS_AS_ANOTHER], "BiII: on a page a capital i is drawn as a lowercase L, and bill is another's username here");
});

test("ordinary display names are still taken as written", async () => {
  const { set, bill } = await innWithBillAndPippin();
  for (const own of ["Pippin Took", "Bill Ferny", "Việt"]) {
    assert.deepEqual((await set(bill, own)).data, { name: "bill", display: own }, `${JSON.stringify(own)}: a name that holds a username and more, or carries two marks on a letter, is how people write`);
  }
});

async function westWhereTedIsShownAs(display) {
  const east = makeServer();
  const west = makeServer({ OWNER_TOKEN: WEST_OWNER });
  await east("POST", "/api/rooms", OWNER, { name: "lobby" });
  await west("POST", "/api/rooms", WEST_OWNER, { name: "lobby" });
  const ted = await seatAt(west, WEST_OWNER)("ted", "ted");
  await west("GET", "/api/rooms/lobby/messages?as=" + encodeURIComponent(ted.as), ted.key);
  const shownAs = async () => (await west("GET", "/api/rooms/lobby/who", ted.key)).data.here.find((person) => person.nick === "ted")?.display;
  assert.deepEqual((await setAt(west)(ted, display)).data, { name: "ted", display }, "nobody is sam on this host yet, so the display name is taken");
  assert.equal(await shownAs(), display, "and who shows it beside ted");
  const sam = await seatAt(east)("sam", "sam");
  assert.equal((await east("POST", "/api/rooms/lobby/messages", sam.key, { as: sam.as, body: "second breakfast" })).status, 201);
  assert.deepEqual((await west("POST", "/api/rooms/lobby/import", WEST_OWNER, { records: (await east("GET", "/api/rooms/lobby/messages", OWNER)).data.messages })).data, { added: 1, rejected: 0 });
  return shownAs;
}

test("a display name that reads as a name whose lines are carried in from another host is cleared by the carry", async () => {
  const shownAs = await westWhereTedIsShownAs("Sam");
  assert.equal(await shownAs(), undefined, "sam's line now stands in the room, so ted is no longer shown as Sam beside it");
});

test("a display name that reads as nobody carried in survives the carry", async () => {
  const shownAs = await westWhereTedIsShownAs("Teddy");
  assert.equal(await shownAs(), "Teddy");
});
