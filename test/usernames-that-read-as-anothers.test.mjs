import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const READS_AS_ANOTHER = "that reads as someone else's username here; choose a display name that is not another's name";
const READS_AS_THE_INNKEEPER = "that reads as the innkeeper; choose a display name that is not the innkeeper's name or title";

const helloAt = (call) => async (label, name) => {
  const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const answered = await call("POST", "/api/hello", key, { name });
  return { key, status: answered.status, ...answered.data };
};
const setAt = (call) => (who, display) => call("POST", "/api/display", who.key, { as: who.as, display });
const shownAt = (call) => async (who) => (await call("GET", "/api/display?as=" + encodeURIComponent(who.as), who.key)).data;

async function innWhereTheInnkeeperIsShownAsInnkeeper() {
  const call = makeServer();
  const innkeeper = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, {})).data };
  assert.deepEqual((await setAt(call)(innkeeper, "Innkeeper")).data, { name: "@owner", display: "Innkeeper" }, "the innkeeper is shown as what they are");
  return { call, innkeeper, hello: helloAt(call), set: setAt(call), shown: shownAt(call) };
}

for (const [username, display] of [["innkeeper_", "Innkeeper"], ["lnnkeeper", "Innkeeper"], ["inn-keeper", "Innkeeper"], ["0wner", "Owner"]]) {
  test(`an ordinary key whose username is ${username} is not shown as ${display}`, async () => {
    const call = makeServer();
    const copy = await helloAt(call)("bill", username);
    if (copy.status === 409) return;
    assert.deepEqual([copy.status, copy.nick], [200, username], "the username is given, or refused with 409");
    const answered = await setAt(call)(copy, display);
    assert.deepEqual([answered.status, answered.data.error], [409, READS_AS_THE_INNKEEPER], `${username} shown as ${display}: a username that reads as the innkeeper's title does not make the title that key's own name to be shown under`);
  });
}

test("the innkeeper shown as Innkeeper stays shown so when an ordinary key takes the username lnnkeeper", async () => {
  const { innkeeper, hello, shown } = await innWhereTheInnkeeperIsShownAsInnkeeper();
  const copy = await hello("bill", "lnnkeeper");
  assert.deepEqual(await shown(innkeeper), { name: "@owner", display: "Innkeeper" }, `an ordinary key asked for the username lnnkeeper and was answered ${copy.status}: no ordinary key takes the innkeeper's title off the innkeeper`);
});

test("the innkeeper may be shown as Innkeeper after an ordinary key took the username lnnkeeper", async () => {
  const { innkeeper, hello, set } = await innWhereTheInnkeeperIsShownAsInnkeeper();
  const copy = await hello("bill", "lnnkeeper");
  const again = await set(innkeeper, "Innkeeper");
  assert.deepEqual([again.status, again.data], [200, { name: "@owner", display: "Innkeeper" }], `an ordinary key asked for the username lnnkeeper and was answered ${copy.status}: the title stays the innkeeper's to be shown under`);
});

for (const display of ["blll", "BLLL", "b1ll"]) {
  test(`bill is not shown as ${display} when blll is another key's username`, async () => {
    const call = makeServer();
    const hello = helloAt(call);
    const bill = await hello("bill", "bill");
    const other = await hello("bell", "blll");
    if (other.status === 409) return;
    assert.deepEqual([other.status, other.nick], [200, "blll"], "the username blll is given to another key, or refused with 409");
    const answered = await setAt(call)(bill, display);
    assert.deepEqual([answered.status, answered.data.error], [409, READS_AS_ANOTHER], `${display}: it is written as another key's username is, though it also reads as bill's own`);
  });
}

test("a key is shown as its own username written its way", async () => {
  const call = makeServer();
  const hello = helloAt(call);
  const bill = await hello("bill", "bill");
  await hello("pip", "pippin");
  for (const own of ["Bill", "BILL", "B i l l", "Bill_", "b-i-l-l"]) {
    assert.deepEqual((await setAt(call)(bill, own)).data, { name: "bill", display: own }, `${JSON.stringify(own)}: bill's own username in other capitals, spacing and marks`);
  }
  assert.deepEqual(await shownAt(call)(bill), { name: "bill", display: "b-i-l-l" });
});

test("a key shown as its own username stays shown so when another key takes a username that reads as nobody's", async () => {
  const call = makeServer();
  const hello = helloAt(call);
  const bill = await hello("bill", "bill");
  assert.deepEqual((await setAt(call)(bill, "Bill")).data, { name: "bill", display: "Bill" });
  assert.equal((await hello("pip", "pippin")).status, 200);
  assert.deepEqual(await shownAt(call)(bill), { name: "bill", display: "Bill" });
});

test("the innkeeper is shown as Innkeeper, and stays shown so when an ordinary key takes an ordinary username", async () => {
  const { innkeeper, hello, set, shown } = await innWhereTheInnkeeperIsShownAsInnkeeper();
  assert.equal((await hello("bill", "bill")).status, 200);
  assert.deepEqual(await shown(innkeeper), { name: "@owner", display: "Innkeeper" });
  assert.deepEqual((await set(innkeeper, "Innkeeper")).data, { name: "@owner", display: "Innkeeper" }, "and may set it again");
});

test("an ordinary key with an ordinary username is refused the display name Innkeeper", async () => {
  const call = makeServer();
  const bill = await helloAt(call)("bill", "bill");
  for (const title of ["Innkeeper", "Owner"]) {
    const answered = await setAt(call)(bill, title);
    assert.deepEqual([answered.status, answered.data.error], [409, READS_AS_THE_INNKEEPER], title);
  }
});
