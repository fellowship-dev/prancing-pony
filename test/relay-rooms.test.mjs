import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { OWNER, serverOn } from "./inn.mjs";
import { openInn } from "./client-helpers.mjs";

const RELAY = fileURLToPath(new URL("../bin/relay.mjs", import.meta.url));

const relayOnce = (from, to, extra = []) => new Promise((done) => {
  const child = spawn(process.execPath, [RELAY, from.url, to.url, "--once", ...extra], { env: { PATH: process.env.PATH, RELAY_KEY_A: OWNER, RELAY_KEY_B: OWNER } });
  let out = "", err = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { err += chunk; });
  const stuck = setTimeout(() => child.kill(), 30000);
  child.on("close", (code, signal) => { clearTimeout(stuck); done({ code: signal ? "did not exit by itself" : code, out: out.trim(), err: err.trim() }); });
});

test("relay --rooms carries only the named rooms", async (t) => {
  const first = await openInn(t);
  const second = await openInn(t);
  const atFirst = serverOn(first.env);
  const atSecond = serverOn(second.env);

  assert.equal((await atFirst("POST", "/api/rooms", OWNER, { name: "first-round" })).status, 201);
  assert.equal((await atFirst("POST", "/api/rooms", OWNER, { name: "other-room" })).status, 201);
  const max = (await atFirst("POST", "/api/hello", OWNER, { name: "Max" })).data;
  await atFirst("POST", "/api/rooms/first-round/messages", OWNER, { as: max.as, body: "only this room should arrive" });
  await atFirst("POST", "/api/rooms/other-room/messages", OWNER, { as: max.as, body: "this room stays behind" });

  const relayed = await relayOnce(first, second, ["--rooms", "first-round"]);
  assert.equal(relayed.code, 0, `relay failed: ${relayed.err}`);

  const secondRooms = (await atSecond("GET", "/api/rooms", OWNER)).data.rooms.map((r) => r.name);
  assert.deepEqual(secondRooms, ["first-round"]);
  const arrived = (await atSecond("GET", "/api/rooms/first-round/messages", OWNER)).data.messages.map((m) => m.body);
  assert.deepEqual(arrived, ["only this room should arrive"]);
});
