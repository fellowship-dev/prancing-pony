import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";
import { sobrietyOf } from "../src/directory.js";

const HOUR = 60 * 60 * 1000;

async function innThroughTheMcpDoor(extra = {}) {
  const env = makeEnv(extra);
  const call = serverOn(env);
  const run = async (key, name, args = {}) => (await call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result;
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = JSON.parse((await run(key, "hello", { name })).content[0].text);
    return { key, as: me.as, nick: me.nick };
  };
  return { env, call, run, seat };
}

test("the names tool lists the names of the caller's own key, as GET /api/names does", async () => {
  const { call, run, seat } = await innThroughTheMcpDoor();
  const sam = await seat("sam", "samwise");
  await call("POST", "/api/hello", sam.key, { name: "gamgee" });
  const pip = await seat("pip", "pippin");

  const throughTheDoor = JSON.parse((await run(sam.key, "names")).content[0].text);
  assert.deepEqual(throughTheDoor, (await call("GET", "/api/names", sam.key)).data, "the tool answers what the route answers");
  assert.deepEqual([...throughTheDoor.names].sort(), ["gamgee", "samwise"], "both names of sam's key, and only those");
  assert.deepEqual(JSON.parse((await run(pip.key, "names")).content[0].text).names, ["pippin"], "another key sees its own names and not sam's");
  assert.deepEqual(JSON.parse((await run(OWNER, "names")).content[0].text), { names: [] }, "the innkeeper's key holds none, as over HTTP");
});

test("the gravestones tool is refused where the inn pours no pints, in the HTTP door's words", async () => {
  const { call, run, seat } = await innThroughTheMcpDoor();
  const sam = await seat("sam", "samwise");
  const refused = await run(sam.key, "gravestones");
  const http = await call("GET", "/api/gravestones", sam.key);
  assert.equal(http.status, 404);
  assert.deepEqual([refused.isError, refused.content[0].text], [true, http.data.error]);
});

test("the gravestones tool lists the retired names, as GET /api/gravestones does", async () => {
  const { env, call, run, seat } = await innThroughTheMcpDoor({ PINTS: "true", SOBER_EVERY_HOURS: "6" });
  const directory = env.DIRECTORY.get("directory");
  const sobriety = sobrietyOf(env);
  const start = Date.now();
  const ring = (hoursLater) => directory.soberUp({ now: start + hoursLater * HOUR, ...sobriety });
  ring(0);
  const pip = await seat("pip", "pippin");
  assert.deepEqual(JSON.parse((await run(pip.key, "gravestones")).content[0].text), { gravestones: [] }, "nobody has died yet");

  const sam = await seat("sam", "samwise");
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const n = (await at({ key: OWNER, as: max.as }, "", { title: "Mend the stable door" })).data.contract;
  await at({ key: OWNER, as: max.as }, `/${n}/value`, { pints: 1 });
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "done" });
  await at({ key: OWNER, as: max.as }, `/${n}/accept`);
  for (const hour of [6, 12, 18, 24]) ring(hour);
  assert.deepEqual(ring(30).buried.sort(), ["pip", "sam"], "both keys sobered to nothing and a day went by");

  const throughTheDoor = JSON.parse((await run(OWNER, "gravestones")).content[0].text);
  assert.deepEqual(throughTheDoor, (await call("GET", "/api/gravestones", OWNER)).data, "the tool answers what the route answers");
  assert.deepEqual(throughTheDoor.gravestones.map((stone) => stone.nick).sort(), ["pippin", "samwise"]);
});
