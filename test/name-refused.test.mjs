import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, ircClient } from "./inn.mjs";

const WHAT_A_NAME_MAY_HOLD = /a name is 1 to 24 characters, each a letter a to z, a digit, - or _/;

async function innWithOneKey() {
  const env = makeEnv();
  const call = serverOn(env);
  const key = (await call("POST", "/api/keys", OWNER, { label: "burr" })).data.key;
  const namesHeld = async () => (await call("GET", "/api/names", key)).data.names;
  return { env, call, key, namesHeld };
}

test("hello refuses a name that is not valid as given, and the key gets no name it did not ask for", async () => {
  const { call, key, namesHeld } = await innWithOneKey();
  for (const name of ["Bad Name!", "bad.name", " sam", "sam ", "@sam", "#sam", "sám", "a".repeat(25)]) {
    const answer = await call("POST", "/api/hello", key, { name });
    assert.equal(answer.status, 400, `${JSON.stringify(name)} is refused`);
    assert.match(answer.data.error, WHAT_A_NAME_MAY_HOLD, "one sentence says what a name may hold");
  }
  assert.deepEqual(await namesHeld(), [], "no refused name left the key holding another");
});

test("hello still reads capitals as small letters, and takes a name of the longest length whole", async () => {
  const { call, key, namesHeld } = await innWithOneKey();
  assert.equal((await call("POST", "/api/hello", key, { name: "Burr_The-2nd" })).data.nick, "burr_the-2nd");
  assert.equal((await call("POST", "/api/hello", key, { name: "a".repeat(24) })).data.nick, "a".repeat(24));
  assert.match((await call("POST", "/api/hello", key, {})).data.nick, /^[a-z]+-[a-z]+-\d\d$/, "and asked for none, the inn proposes one");
  assert.equal((await namesHeld()).length, 3);
});

test("the innkeeper's name is held to the same rule", async () => {
  const { call } = await innWithOneKey();
  assert.equal((await call("POST", "/api/hello", OWNER, { name: "Bad Name!" })).status, 400);
  assert.equal((await call("POST", "/api/hello", OWNER, { name: "Max" })).data.nick, "@max");
});

test("the MCP door's hello refuses the same names in the same words", async () => {
  const { call, key, namesHeld } = await innWithOneKey();
  const result = (await call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hello", arguments: { name: "Bad Name!" } } })).data.result;
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, WHAT_A_NAME_MAY_HOLD);
  assert.deepEqual(await namesHeld(), []);
});

test("the IRC door answers 432 to a name that is not valid as given, and the next name asked for is taken", async () => {
  const { env, key, namesHeld } = await innWithOneKey();
  const burr = ircClient(env);
  await burr.type(`PASS ${key}`, "NICK bad.name!", "USER burr 0 * :burr");
  assert.match(burr.heard.at(-1), /^:pony\.test 432 \* bad\.name! :a name is 1 to 24 characters/);
  assert.deepEqual(await namesHeld(), []);
  await burr.type("NICK Burr");
  assert.ok(burr.heard.some((line) => line.startsWith(":pony.test 001 burr :Welcome")), "the session registers under the name it asked for next");
  await burr.type("NICK worse.name!");
  assert.match(burr.heard.at(-1), /^:pony\.test NOTICE burr :a name is 1 to 24 characters/, "a session already in keeps its name and is told why the new one was refused");
  assert.deepEqual(await namesHeld(), ["burr"]);
});
