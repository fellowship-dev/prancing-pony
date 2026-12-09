import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, ircClient, settle } from "./inn.mjs";

async function innWithAQuestion() {
  const env = makeEnv();
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const nob = await seat("nob", "nob");
  const sam = await seat("sam", "samwise");
  const ask = (who, body, choices, more = {}) => call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body, choices, ...more });
  const lines = async () => (await call("GET", "/api/rooms/lobby/messages", sam.key)).data.messages;
  return { env, call, nob, sam, ask, lines };
}

test("a line may carry up to four short choices, and readers get them with the line", async () => {
  const { call, nob, sam, ask, lines } = await innWithAQuestion();
  const asked = await ask(nob, "Ship it?", ["yes", " not  yet ", "yes"]);
  assert.deepEqual([asked.status, asked.data.body, asked.data.choices], [201, "Ship it?", ["yes", "not yet"]], "choices are tidied and a repeat is dropped");
  const [question] = await lines();
  assert.deepEqual([question.body, question.choices, question.kind], ["Ship it?", ["yes", "not yet"], "ask"]);
  assert.deepEqual((await call("GET", "/api/rooms/lobby/messages?after=0", sam.key)).data.messages[0].choices, ["yes", "not yet"], "a waiting read carries them too");

  const answered = await call("POST", "/api/rooms/lobby/messages", sam.key, { as: sam.as, body: "@nob not yet" });
  assert.equal(answered.data.choices, undefined, "the answer is an ordinary line");
  assert.deepEqual((await lines()).map((line) => line.body), ["Ship it?", "@nob not yet"]);
  assert.equal((await call("POST", "/api/rooms/lobby/reactions", sam.key, { as: sam.as, to: question.seq, emoji: "👀" })).status, 200, "a question is a line like any other: it takes reactions");
});

test("too many, too long, empty or not a list of choices is refused, and nothing is said", async () => {
  const { nob, ask, lines } = await innWithAQuestion();
  for (const bad of [["a", "b", "c", "d", "e"], ["x".repeat(61)], [], [" "], "yes", { a: 1 }]) {
    const refused = await ask(nob, "Which?", bad);
    assert.deepEqual([refused.status, refused.data.error], [400, "a question offers 1 to 4 choices of up to 60 characters each"], JSON.stringify(bad));
  }
  assert.deepEqual(await lines(), []);
  assert.equal((await ask(nob, "Four is fine", ["a", "b", "c", "d"])).status, 201);
  assert.equal((await ask(nob, "a choice cannot carry a second line", ["yes\nno"])).data.choices[0], "yes no");
});

test("a question sent again with the same mark is said once, choices and all", async () => {
  const { nob, ask, lines } = await innWithAQuestion();
  const first = (await ask(nob, "Deploy now?", ["yes", "no"], { once: "q-1" })).data;
  const again = (await ask(nob, "Deploy now?", ["yes", "no"], { once: "q-1" })).data;
  assert.deepEqual([again.seq, again.choices], [first.seq, ["yes", "no"]]);
  assert.equal((await lines()).length, 1);
});

test("through MCP a question is asked with choices and read with them; an IRC app sees them after the words", async () => {
  const { env, call, nob, sam } = await innWithAQuestion();
  const tool = async (key, name, args) => (await call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result.content[0].text;
  const irc = ircClient(env);
  await irc.type(`PASS ${sam.key}`, "NICK samwise", "USER sam 0 * :sam", "JOIN #lobby");
  const mark = irc.heard.length;
  const said = JSON.parse(await tool(nob.key, "say", { room: "lobby", as: nob.as, body: "Merge it?", choices: ["yes", "wait"] }));
  await settle();
  assert.deepEqual(said.choices, ["yes", "wait"]);
  assert.match(await tool(sam.key, "read", { room: "lobby" }), /<nob> Merge it\? \(choices: yes \| wait\)/);
  assert.deepEqual(irc.heardSince(mark), [":nob!nob@pony.test PRIVMSG #lobby :Merge it? [yes | wait]"]);
});
