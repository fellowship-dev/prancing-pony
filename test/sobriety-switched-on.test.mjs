import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";
import { sobrietyOf } from "../src/directory.js";

const HOUR = 60 * 60 * 1000;

test("a key that ran dry while the pack was off gets the full grace time once it is switched on", async () => {
  const env = makeEnv({ PINTS: "true" });
  const call = serverOn(env);
  const directory = env.DIRECTORY.get("directory");
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, as: (await call("POST", "/api/hello", key, { name })).data.as };
  };
  const max = { key: OWNER, as: (await call("POST", "/api/hello", OWNER, { name: "max" })).data.as };
  const sam = await seat("sam", "samwise");
  await seat("pip", "pippin");
  await call("POST", "/api/pints/brew", OWNER, { pints: 50 });
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const n = (await at(max, "", { title: "work for samwise" })).data.contract;
  await at(max, `/${n}/value`, { pints: 1 });
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "done" });
  await at(max, `/${n}/accept`);
  assert.equal((await call("POST", "/api/pints/give", sam.key, { as: sam.as, to: "pippin", pints: 1 })).status, 201);
  assert.deepEqual((await call("GET", "/api/pints", OWNER)).data.balances, { pippin: 1 }, "samwise holds nothing, long before anyone is counting");

  const start = Date.now();
  const sobriety = sobrietyOf({ PINTS: "true", SOBER_EVERY_HOURS: "6" });
  const ring = (hoursLater) => directory.soberUp({ now: start + hoursLater * HOUR, ...sobriety });
  const switchedOn = 30 * 24;
  ring(switchedOn);
  assert.deepEqual(ring(switchedOn + 1).buried, [], "the grace time runs from the moment the pack is switched on, not from a day when nobody was counting");
  assert.equal((await call("GET", "/api/rooms", sam.key)).status, 200, "the key still opens the door");
  for (const hour of [6, 12, 18]) ring(switchedOn + hour);
  assert.deepEqual(ring(switchedOn + 24).buried, ["sam"], "a day after the pack was switched on, with nothing earned since");
});
