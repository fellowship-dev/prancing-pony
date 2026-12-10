import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const READS_AS_THE_INNKEEPER = "that reads as the innkeeper; choose a display name that is not the innkeeper's name or title";
const READ_AS_A_TITLE = [["lnnkeeper", "Innkeeper"], ["innkeeper_", "Innkeeper"], ["inn-keeper", "Innkeeper"], ["0wner", "Owner"]];

async function innWithAnOrdinaryKey(label = "bill") {
  const call = makeServer();
  const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const namesOfTheKey = async () => (await call("GET", "/api/names", key)).data.names;
  const hello = (name) => call("POST", "/api/hello", key, { name });
  const innkeeperSaysHelloAs = (name) => call("POST", "/api/hello", OWNER, { name });
  const move = (name) => call("POST", "/api/names/move", OWNER, { name, to: label });
  return { call, key, label, namesOfTheKey, hello, innkeeperSaysHelloAs, move };
}

for (const [username] of READ_AS_A_TITLE) {
  test(`the username ${username}, which the innkeeper holds, is not moved to an ordinary key`, async () => {
    const { namesOfTheKey, hello, innkeeperSaysHelloAs, move } = await innWithAnOrdinaryKey();
    const held = await innkeeperSaysHelloAs(username);
    assert.deepEqual([held.status, held.data.nick], [200, "@" + username], "the innkeeper says hello under it");
    assert.equal((await hello(username)).status, 409, "an ordinary key asking for it is refused");
    const moved = await move(username);
    const after = { theMoveIsRefused: [400, 409].includes(moved.status), namesOfTheOrdinaryKey: await namesOfTheKey(), theOrdinaryKeyAskingForItIsAnswered: (await hello(username)).status };
    assert.deepEqual(after, { theMoveIsRefused: true, namesOfTheOrdinaryKey: [], theOrdinaryKeyAskingForItIsAnswered: 409 }, `the move was answered ${moved.status} ${JSON.stringify(moved.data)}: a username that reads as the innkeeper's title is refused to every key but the innkeeper's, by moving as by asking`);
  });
}

test("a name the innkeeper says hello under is not moved to an ordinary key when it is written without its @", async () => {
  const { namesOfTheKey, hello, innkeeperSaysHelloAs, move } = await innWithAnOrdinaryKey();
  const held = await innkeeperSaysHelloAs("boss");
  assert.deepEqual([held.status, held.data.nick], [200, "@boss"]);
  assert.equal((await hello("boss")).status, 409, "an ordinary key asking for the innkeeper's name is refused");
  const moved = await move("boss");
  const after = { theMoveIsRefused: [400, 409].includes(moved.status), namesOfTheOrdinaryKey: await namesOfTheKey(), theOrdinaryKeyAskingForItIsAnswered: (await hello("boss")).status };
  assert.deepEqual(after, { theMoveIsRefused: true, namesOfTheOrdinaryKey: [], theOrdinaryKeyAskingForItIsAnswered: 409 }, `the move was answered ${moved.status} ${JSON.stringify(moved.data)}: the innkeeper's own names do not move, with the @ or without`);
});

for (const [username, display] of READ_AS_A_TITLE) {
  test(`an ordinary key that came to hold ${username} by a move is not shown as ${display}`, async () => {
    const { call, key, hello, innkeeperSaysHelloAs, move } = await innWithAnOrdinaryKey();
    await innkeeperSaysHelloAs(username);
    if ((await move(username)).status !== 200) return;
    const mine = await hello(username);
    assert.deepEqual([mine.status, mine.data.nick], [200, username], "the key that was given the name speaks under it");
    const answered = await call("POST", "/api/display", key, { as: mine.data.as, display });
    assert.deepEqual([answered.status, answered.data.error], [409, READS_AS_THE_INNKEEPER], `${username} shown as ${display}`);
    assert.deepEqual((await call("GET", "/api/display?as=" + encodeURIComponent(mine.data.as), key)).data, { name: username, display: "" });
  });
}

test("the innkeeper shown as Innkeeper stays shown so when the username lnnkeeper they held is moved to an ordinary key", async () => {
  const { call, innkeeperSaysHelloAs, move } = await innWithAnOrdinaryKey();
  const innkeeper = (await innkeeperSaysHelloAs("lnnkeeper")).data;
  assert.deepEqual((await call("POST", "/api/display", OWNER, { as: innkeeper.as, display: "Innkeeper" })).data, { name: "@lnnkeeper", display: "Innkeeper" });
  const moved = await move("lnnkeeper");
  assert.deepEqual((await call("GET", "/api/display?as=" + encodeURIComponent(innkeeper.as), OWNER)).data, { name: "@lnnkeeper", display: "Innkeeper" }, `the move was answered ${moved.status}`);
});

test("an ordinary name still moves between two ordinary keys, and its new key is shown as it written its own way", async () => {
  const { call, key, namesOfTheKey, hello } = await innWithAnOrdinaryKey("fresh");
  const lost = (await call("POST", "/api/keys", OWNER, { label: "lost" })).data.key;
  assert.equal((await call("POST", "/api/hello", lost, { name: "pippin" })).status, 200);
  const moved = await call("POST", "/api/names/move", OWNER, { name: "pippin", to: "fresh" });
  assert.deepEqual([moved.status, moved.data], [200, { name: "pippin", from: "lost", to: "fresh" }]);
  assert.deepEqual(await namesOfTheKey(), ["pippin"]);
  assert.deepEqual((await call("GET", "/api/names", lost)).data.names, []);
  const mine = await hello("pippin");
  assert.deepEqual((await call("POST", "/api/display", key, { as: mine.data.as, display: "Pippin" })).data, { name: "pippin", display: "Pippin" });
});

test("the innkeeper still says hello under a username that reads as a title, and an ordinary key asking for one is refused", async () => {
  for (const [username] of READ_AS_A_TITLE) {
    const { hello, innkeeperSaysHelloAs } = await innWithAnOrdinaryKey();
    assert.equal((await hello(username)).status, 409, `${username} asked for by an ordinary key`);
    const held = await innkeeperSaysHelloAs(username);
    assert.deepEqual([held.status, held.data.nick], [200, "@" + username]);
  }
});

test("the innkeeper's name written with its @ and the titles themselves are refused a move, as the reference says", async () => {
  const { innkeeperSaysHelloAs, move, namesOfTheKey } = await innWithAnOrdinaryKey();
  await innkeeperSaysHelloAs("boss");
  await innkeeperSaysHelloAs("");
  for (const name of ["@boss", "owner", "innkeeper"]) assert.equal((await move(name)).status, 400, name);
  assert.deepEqual(await namesOfTheKey(), []);
});
