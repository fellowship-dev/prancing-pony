import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { main } from "../bin/slack-import.mjs";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

const EXPORT = fileURLToPath(new URL("./slack-export", import.meta.url));
const INN = "https://pony.test";

async function anInnWhereTalkHasStarted() {
  const env = makeEnv({ IMPORT: "true" });
  const said = [];
  const complained = [];
  const world = {
    env: { PONY_OWNER_TOKEN: OWNER },
    fetch: (address, options) => worker.fetch(new Request(address, { ...options, headers: { ...options.headers, "cf-connecting-ip": "203.0.113.7" } }), env),
    print: (text) => said.push(text),
    complain: (text) => complained.push(text),
  };
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "general" });
  await call("POST", "/api/rooms", OWNER, { name: "random" });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  await call("POST", "/api/rooms/general/messages", OWNER, { as: max.as, body: "we moved, welcome" });
  await call("POST", "/api/rooms/random/messages", OWNER, { as: max.as, body: "hello" });
  return { said, complained, world, call };
}

test("the importer fails loudly when rooms skip lines older than their newest, naming the rooms and the counts", async () => {
  const { said, complained, world, call } = await anInnWhereTalkHasStarted();
  const code = await main([EXPORT, INN], world);
  assert.notEqual(code, 0, "skipped lines are a failure unless allowed");
  const told = complained.join("\n");
  assert.match(told, /#general \(7 lines\)/);
  assert.match(told, /#random \(1 line\)/);
  assert.match(told, /2 rooms/);
  assert.match(told, /newest line/, "it says why");
  assert.match(told, /--allow-skips/, "and how to accept it");
  assert.match(said.join("\n"), /^#dev-ops: 2 lines brought in$/m, "the other rooms still come in");
  assert.deepEqual((await call("GET", "/api/rooms/general/messages", OWNER)).data.messages.map((line) => line.body), ["we moved, welcome"]);
});

test("--allow-skips accepts the skipped lines and succeeds", async () => {
  const { complained, world } = await anInnWhereTalkHasStarted();
  assert.equal(await main([EXPORT, INN, "--allow-skips"], world), 0);
  assert.deepEqual(complained, []);
});
