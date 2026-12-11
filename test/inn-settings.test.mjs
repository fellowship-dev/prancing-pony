import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";
import { Directory } from "../src/index.ts";

const PAUSED = "this inn is paused: it can be read, and nothing can be said or changed until its host resumes it";
const OWNER_ONLY = "owner only";
const NAME_ASKED = "say name as one line of up to 60 characters, or as null to go back to the inn's INN_NAME setting";
const ABOUT_ASKED = "say about as one line of up to 200 characters, or as null to go back to the inn's INN_ABOUT setting";
const TINT_ASKED = "say tint as one of hall, dusk, moss, plum, ember, or as null for hall, the Great Hall";
const PAUSED_ASKED = "say paused as true or false, or as null to go back to the inn's PAUSED setting";

class DirectoryFromBeforeTheInnSettings extends Directory {
  innSettings = undefined;
  setInnSettings = undefined;
}

async function anInn(settings = {}, classes = {}) {
  const env = makeEnv(settings, classes);
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, ...me };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const set = (who, asked) => call("POST", "/api/inn", who.key, asked);
  const info = async () => {
    const { data } = await call("GET", "/api/info");
    return { ...data, statement: JSON.parse(data.manifest) };
  };
  const says = (who, body) => call("POST", "/api/rooms/lobby/messages", who.key, { as: who.as, body });
  const tool = async (who, name, args) => (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result;
  return { env, call, max, nob, sam, set, info, says, tool };
}

const signedByTheInn = async ({ manifest, signature }) => {
  const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", bytes(JSON.parse(manifest).inn.slice(4)), { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify("Ed25519", key, bytes(signature), new TextEncoder().encode(manifest));
};

test("an inn nobody set answers its host's settings: the name, no line, the Great Hall and not paused", async () => {
  const { max, set, info } = await anInn();
  assert.deepEqual(await set(max, {}), { status: 200, data: { name: "The Prancing Pony", about: null, tint: "hall", paused: false } });
  const seen = await info();
  assert.deepEqual([seen.statement.name, "about" in seen.statement, "paused" in seen.statement, seen.tint, seen.paused], ["The Prancing Pony", false, false, "hall", false]);
});

test("the innkeeper sets the name, the line, the tint and the pause, each alone, and GET /api/info carries each, the name and the line in the signed statement", async () => {
  const { max, set, info } = await anInn();
  assert.deepEqual(await set(max, { name: "The Green Dragon" }), { status: 200, data: { name: "The Green Dragon", about: null, tint: "hall", paused: false } });
  assert.deepEqual(await set(max, { about: "Ale by the river" }), { status: 200, data: { name: "The Green Dragon", about: "Ale by the river", tint: "hall", paused: false } });
  assert.deepEqual(await set(max, { tint: "moss" }), { status: 200, data: { name: "The Green Dragon", about: "Ale by the river", tint: "moss", paused: false } });
  assert.deepEqual(await set(max, { paused: true }), { status: 200, data: { name: "The Green Dragon", about: "Ale by the river", tint: "moss", paused: true } });
  const seen = await info();
  assert.deepEqual([seen.statement.name, seen.statement.about, seen.statement.paused, seen.tint, seen.paused], ["The Green Dragon", "Ale by the river", true, "moss", true]);
  assert.equal(await signedByTheInn(seen), true, "the statement that carries them is signed by the inn");
  for (const tint of ["hall", "dusk", "plum", "ember"]) assert.equal((await set(max, { tint })).data.tint, tint);
});

test("the name and the line are kept as one line: line breaks and runs of spaces become one space", async () => {
  const { max, set, info } = await anInn();
  assert.deepEqual((await set(max, { name: "  The Green\n\n  Dragon ", about: "Ale\tby   the\nriver" })).data, { name: "The Green Dragon", about: "Ale by the river", tint: "hall", paused: false });
  assert.equal((await info()).statement.name, "The Green Dragon");
});

test("null clears a setting and the host's setting applies again", async () => {
  const { max, set, info } = await anInn({ INN_NAME: "The Golden Perch", INN_ABOUT: "Best beer in the Eastfarthing" });
  await set(max, { name: "The Green Dragon", about: "Ale by the river", tint: "plum", paused: true });
  assert.deepEqual((await set(max, { name: null, about: null, tint: null, paused: null })).data, { name: "The Golden Perch", about: "Best beer in the Eastfarthing", tint: "hall", paused: false });
  const seen = await info();
  assert.deepEqual([seen.statement.name, seen.statement.about, "paused" in seen.statement, seen.tint, seen.paused], ["The Golden Perch", "Best beer in the Eastfarthing", false, "hall", false]);
});

test("what is refused is answered 400 with how to say it, and nothing asked beside it is changed", async () => {
  const { max, set, info } = await anInn();
  await set(max, { name: "The Green Dragon", tint: "moss" });
  const refused = async (asked, words, what) => assert.deepEqual(await set(max, asked), { status: 400, data: { error: words } }, what);
  await refused({ name: "The Ivy Bush", tint: "teal" }, TINT_ASKED, "a tint outside the four");
  await refused({ tint: "amber" }, TINT_ASKED, "a colour of another palette");
  await refused({ tint: "Moss" }, TINT_ASKED, "a tint in capitals");
  await refused({ name: "" }, NAME_ASKED, "an empty name");
  await refused({ name: " \n " }, NAME_ASKED, "a name of spaces");
  await refused({ name: "x".repeat(61) }, NAME_ASKED, "a name over 60 characters");
  await refused({ name: 7 }, NAME_ASKED, "a number for a name");
  await refused({ about: "x".repeat(201) }, ABOUT_ASKED, "a line over 200 characters");
  await refused({ about: "" }, ABOUT_ASKED, "an empty line");
  await refused({ paused: "true" }, PAUSED_ASKED, "paused as a word");
  await refused({ paused: 1 }, PAUSED_ASKED, "paused as a number");
  assert.equal((await set(max, { name: "x".repeat(60) })).status, 200, "a name of 60 characters is taken");
  assert.equal((await set(max, { name: "The Green Dragon" })).status, 200);
  const seen = await info();
  assert.deepEqual([seen.statement.name, seen.tint, seen.paused], ["The Green Dragon", "moss", false]);
});

test("only the innkeeper's token sets them: a moderator, a key with no tag, a guest and no key are refused, and nothing changes", async () => {
  const { max, nob, sam, set, info } = await anInn({ OPEN_DOOR: "true" });
  await set(max, { name: "The Green Dragon" });
  for (const [who, what] of [[nob, "a moderator"], [sam, "a key with no tag"], [{ key: null }, "a guest"]]) {
    assert.deepEqual(await set(who, { name: "The Ivy Bush", paused: true }), { status: 403, data: { error: OWNER_ONLY } }, what);
    assert.deepEqual(await set(who, {}), { status: 403, data: { error: OWNER_ONLY } }, `${what}, even asking for nothing`);
  }
  const seen = await info();
  assert.deepEqual([seen.statement.name, seen.paused], ["The Green Dragon", false]);
});

test("with no key at a private inn the door answers 401", async () => {
  const { set } = await anInn();
  assert.equal((await set({ key: null }, { name: "The Ivy Bush" })).status, 401);
});

test("paused by the innkeeper, a key's line is refused with 402 at the door and through MCP, the innkeeper still speaks, and resumed the line is taken", async () => {
  const { max, sam, set, says, tool, info } = await anInn();
  assert.equal((await says(sam, "before the pause")).status, 201);
  await set(max, { paused: true });
  assert.deepEqual(await says(sam, "during the pause"), { status: 402, data: { error: PAUSED } });
  const throughTheTool = await tool(sam, "say", { room: "lobby", as: sam.as, body: "through the tool" });
  assert.deepEqual([throughTheTool.isError, throughTheTool.content[0].text], [true, PAUSED]);
  assert.equal((await says(max, "back soon")).status, 201, "the innkeeper's token still writes");
  assert.equal((await info()).statement.paused, true);
  await set(max, { paused: false });
  assert.equal((await says(sam, "after the pause")).status, 201);
  assert.equal("paused" in (await info()).statement, false);
});

test("PAUSED=true on the host wins over the innkeeper's setting", async () => {
  const { max, sam, set, says, info } = await anInn({ PAUSED: "true" });
  assert.deepEqual((await set(max, { paused: false })).data.paused, true);
  assert.deepEqual(await says(sam, "may I?"), { status: 402, data: { error: PAUSED } });
  const seen = await info();
  assert.deepEqual([seen.statement.paused, seen.paused], [true, true]);
});

test("a pause written to the Directory elsewhere reaches every door within a minute", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { env, sam, says } = await anInn();
  assert.equal((await says(sam, "the first round")).status, 201);
  env.DIRECTORY.get("directory").setInnSettings([{ setting: "paused", value: "true" }]);
  t.mock.timers.tick(60_001);
  assert.deepEqual(await says(sam, "the second round"), { status: 402, data: { error: PAUSED } });
});

test("the settings outlast the Directory waking again", async () => {
  const { env, max, set, info } = await anInn();
  await set(max, { name: "The Green Dragon", tint: "dusk" });
  env.DIRECTORY.wakesAs(Directory);
  const seen = await info();
  assert.deepEqual([seen.statement.name, seen.tint], ["The Green Dragon", "dusk"]);
});

test("over a Directory of the code before the settings, GET /api/info answers with the host's settings, a key still speaks, and setting one answers 503 with Retry-After", async () => {
  const { env, max, sam, set, says, info } = await anInn({ INN_NAME: "The Golden Perch" }, { Directory: DirectoryFromBeforeTheInnSettings });
  const seen = await info();
  assert.deepEqual([seen.statement.name, seen.tint, seen.paused], ["The Golden Perch", "hall", false]);
  assert.equal((await says(sam, "still here")).status, 201);
  assert.deepEqual((await set(max, {})).data, { name: "The Golden Perch", about: null, tint: "hall", paused: false }, "asking for nothing answers what is in force");
  const asked = await worker.fetch(new Request("https://pony.test/api/inn", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + OWNER }, body: JSON.stringify({ paused: true }) }), env);
  assert.equal(asked.status, 503);
  assert.match((await asked.json()).error, /between two versions/);
  assert.ok(asked.headers.get("retry-after"), "it says when to ask again");
  assert.equal((await set(max, { name: "The Ivy Bush" })).status, 503);
});
