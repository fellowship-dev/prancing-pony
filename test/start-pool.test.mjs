import test from "node:test";
import assert from "node:assert/strict";
import { ACME, DAY_MS, NOON, POOL_TOKEN, ROUTES, startWorld, tableAddress, tableOwnerToken } from "./start-world.mjs";

const dayOf = (days) => new Date(NOON.getTime() + days * DAY_MS + 1000);
const sweepOn = (world, days, dryRun = false) => world.call("POST", "/api/start/pool/sweep", { dry_run: dryRun }, { token: POOL_TOKEN, now: dayOf(days) });

async function anAcmeTrial() {
  const world = startWorld();
  await world.fill(2);
  const answered = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code: await world.codeFor("max@lexgo.cl"), ...ACME });
  assert.equal(answered.status, 201);
  return world;
}

test("the pool answers only its operator's token", async () => {
  const world = startWorld();
  for (const token of [undefined, "wrong", POOL_TOKEN + "x"]) {
    assert.equal((await world.call("GET", "/api/start/pool", null, { token })).status, 401);
    assert.equal((await world.call("POST", "/api/start/pool/tables", { worker: "pony-table-9" }, { token })).status, 401);
  }
  assert.deepEqual(world.rows("SELECT * FROM tables"), []);
});

test("a table handed over is kept ready with its owner token sealed; handing it over again changes nothing; status shows no secret and no email", async () => {
  const world = await anAcmeTrial();
  const again = await world.call("POST", "/api/start/pool/tables", { worker: "pony-table-2", address: tableAddress(2), inn: "inn_2", owner_token: tableOwnerToken(2) }, { token: POOL_TOKEN });
  assert.equal(again.status, 409);
  for (const wrong of [{ worker: "table-3" }, { owner_token: "short" }, { address: "http://x" }, { files: "Not_A_Bucket" }]) {
    const refused = await world.call("POST", "/api/start/pool/tables", { worker: "pony-table-3", address: tableAddress(3), inn: "inn_3", owner_token: tableOwnerToken(3), ...wrong }, { token: POOL_TOKEN });
    assert.equal(refused.status, 400, JSON.stringify(wrong));
  }
  const status = await world.call("GET", "/api/start/pool", null, { token: POOL_TOKEN });
  assert.equal(status.status, 200);
  assert.equal(status.data.ready, 1);
  assert.equal(status.data.few, true);
  assert.deepEqual(status.data.tables.map(({ worker, state, slug, files }) => [worker, state, slug, files]), [["pony-table-1", "claimed", "acme", "pony-table-1-files"], ["pony-table-2", "ready", null, "pony-table-2-files"]]);
  const said = JSON.stringify(status.data);
  assert.ok(!said.includes("lexgo") && !said.includes(tableOwnerToken(1)) && !said.includes("route-"), said);
});

test("the sweep pauses a trial on day 14 with its owner token and writes to its keeper; a dry run changes nothing", async () => {
  const world = await anAcmeTrial();
  assert.deepEqual((await sweepOn(world, 13)).data, { dry_run: false, paused: [], to_delete: [], freed: [], faults: [] });
  const asked = world.asked.length;
  assert.deepEqual((await sweepOn(world, 14, true)).data.paused, ["acme"]);
  assert.equal(world.asked.length, asked);
  assert.equal(world.rows("SELECT state FROM tables WHERE slug = 'acme'")[0].state, "claimed");

  assert.deepEqual((await sweepOn(world, 14)).data.paused, ["acme"]);
  const paused = world.asked.at(-1);
  assert.equal(paused.address, tableAddress(1) + "/api/inn");
  assert.equal(paused.authorization, "Bearer " + tableOwnerToken(1));
  assert.deepEqual(paused.body, { paused: true });
  assert.equal(world.rows("SELECT state FROM tables WHERE slug = 'acme'")[0].state, "paused");
  const letter = world.letters.at(-1);
  assert.equal(letter.subject, "Acme Inn is resting");
  assert.match(letter.text, /deleted on January 11, 2027/);
  assert.deepEqual((await sweepOn(world, 15)).data.paused, []);
});

test("on day 30 the sweep names the trial for deletion; once deleted its route goes, its token and email go, and on day 60 its address is free", async () => {
  const world = await anAcmeTrial();
  await sweepOn(world, 14);
  const due = (await sweepOn(world, 30)).data;
  assert.deepEqual(due.to_delete, [{ worker: "pony-table-1", slug: "acme", files: "pony-table-1-files" }]);
  assert.equal((await world.call("POST", "/api/start/pool/deleted", { worker: "pony-table-2" }, { token: POOL_TOKEN, now: dayOf(30) })).status, 409);

  const deleted = await world.call("POST", "/api/start/pool/deleted", { worker: "pony-table-1" }, { token: POOL_TOKEN, now: dayOf(30) });
  assert.equal(deleted.status, 200);
  const dropped = world.asked.at(-1);
  assert.equal(dropped.address, ROUTES + "/route-1");
  assert.equal(dropped.method, "DELETE");
  const [gone] = world.rows("SELECT * FROM tables WHERE worker = 'pony-table-1'");
  assert.equal(gone.state, "deleted");
  assert.equal(gone.owner_token, "");
  assert.equal(gone.email, null);
  assert.ok(gone.email_hash);
  assert.equal((await world.call("POST", "/api/start/pool/deleted", { worker: "pony-table-1" }, { token: POOL_TOKEN, now: dayOf(31) })).status, 200);

  assert.equal((await world.call("GET", "/api/start/address/acme")).data.free, false);
  assert.deepEqual((await sweepOn(world, 59)).data.freed, []);
  assert.deepEqual((await sweepOn(world, 60)).data.freed, ["acme"]);
  assert.equal((await world.call("GET", "/api/start/address/acme")).data.free, true);
  assert.equal(world.rows("SELECT old_slug FROM tables WHERE worker = 'pony-table-1'")[0].old_slug, "acme");

  const later = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code: await world.codeFor("max@lexgo.cl", dayOf(61)), ...ACME }, { now: dayOf(61) });
  assert.equal(later.status, 409);
  assert.match(later.data.error, /already had a trial/);
});

test("a trial the sweep missed until day 30 goes straight to deletion, unpaused", async () => {
  const world = await anAcmeTrial();
  const swept = (await sweepOn(world, 31)).data;
  assert.deepEqual(swept.paused, []);
  assert.equal(swept.to_delete.length, 1);
});
