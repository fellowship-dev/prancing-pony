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
  for (const wrong of [{ worker: "table-3" }, { owner_token: "short" }, { address: "http://x" }, { address: tableAddress(9) }, { address: "https://pony-table-3.someone-else.workers.dev" }, { address: "https://pony-table-3.example.workers.dev.evil.example" }, { files: "Not_A_Bucket" }]) {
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
  assert.deepEqual((await sweepOn(world, 13)).data, { dry_run: false, paused: [], to_delete: [], freed: [], reclaimed: [], faults: [], served: [], not_served: [] });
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

test("sixteen days after its paused letter the sweep names the trial for deletion; once deleted its route goes, its token, email, name and keeper's name go, and on day 60 its address is free", async () => {
  const world = await anAcmeTrial();
  await sweepOn(world, 14);
  assert.deepEqual((await sweepOn(world, 29)).data.to_delete, []);
  assert.equal((await world.call("POST", "/api/start/pool/deleted", { worker: "pony-table-1" }, { token: POOL_TOKEN, now: dayOf(29) })).status, 409);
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
  assert.deepEqual([gone.name, gone.keeper], [null, null]);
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

test("a trial the sweep missed until day 31 is paused and written to then, and is deleted no sooner than sixteen days after that letter", async () => {
  const world = await anAcmeTrial();
  const swept = (await sweepOn(world, 31)).data;
  assert.deepEqual([swept.paused, swept.to_delete], [["acme"], []]);
  assert.match(world.letters.at(-1).text, /deleted on January 28, 2027/);
  assert.deepEqual((await sweepOn(world, 46)).data.to_delete, []);
  assert.equal((await world.call("POST", "/api/start/pool/deleted", { worker: "pony-table-1" }, { token: POOL_TOKEN, now: dayOf(46) })).status, 409);
  assert.equal((await sweepOn(world, 47)).data.to_delete.length, 1);
});

test("a paused letter that does not go out is tried again on the next sweep, and nothing is deleted until sixteen days after it went", async () => {
  const world = await anAcmeTrial();
  world.mailFails = "E_UNKNOWN";
  const first = (await sweepOn(world, 14)).data;
  assert.deepEqual(first.paused, ["acme"]);
  assert.match(first.faults[0], /^acme: its paused letter was not sent/);
  assert.equal(world.rows("SELECT paused_letter_at FROM tables WHERE slug = 'acme'")[0].paused_letter_at, null);
  const still = (await sweepOn(world, 40)).data;
  assert.deepEqual([still.paused, still.to_delete, still.faults.length], [[], [], 1]);
  world.mailFails = null;
  const written = world.letters.length;
  assert.deepEqual((await sweepOn(world, 41)).data.faults, []);
  assert.equal(world.letters.length, written + 1);
  assert.equal(world.letters.at(-1).subject, "Acme Inn is resting");
  assert.equal((await sweepOn(world, 42)).data.faults.length, 0);
  assert.equal(world.letters.length, written + 1, "the letter goes once");
  assert.deepEqual((await sweepOn(world, 56)).data.to_delete, []);
  assert.equal((await sweepOn(world, 57)).data.to_delete.length, 1);
});

test("a trial the operator keeps is never paused or deleted, a paused one talks again, and only the operator may keep one", async () => {
  const world = await anAcmeTrial();
  const keep = (slug, token = POOL_TOKEN, days = 1) => world.call("POST", "/api/start/pool/keep", { slug }, { token, now: dayOf(days) });
  assert.equal((await keep("acme", "wrong")).status, 401);
  assert.equal((await keep("nobody")).status, 404);
  assert.deepEqual((await keep("acme")).data, { slug: "acme", worker: "pony-table-1", kept: true, resumed: false });
  for (const days of [14, 30, 90]) assert.deepEqual((await sweepOn(world, days)).data, { dry_run: false, paused: [], to_delete: [], freed: [], reclaimed: [], faults: [], served: [], not_served: [] });
  assert.equal(world.rows("SELECT state FROM tables WHERE slug = 'acme'")[0].state, "claimed");

  const resting = await anAcmeTrial();
  await sweepOn(resting, 14);
  const kept = await resting.call("POST", "/api/start/pool/keep", { slug: "acme" }, { token: POOL_TOKEN, now: dayOf(20) });
  assert.equal(kept.data.resumed, true);
  const resumed = resting.asked.at(-1);
  assert.deepEqual([resumed.address, resumed.authorization, resumed.body], [tableAddress(1) + "/api/inn", "Bearer " + tableOwnerToken(1), { paused: false }]);
  assert.deepEqual((await sweepOn(resting, 30)).data.to_delete, []);
  assert.equal((await resting.call("POST", "/api/start/pool/deleted", { worker: "pony-table-1" }, { token: POOL_TOKEN, now: dayOf(30) })).status, 409);
  const status = await resting.call("GET", "/api/start/pool", null, { token: POOL_TOKEN });
  assert.ok(status.data.tables[0].kept_at);
});

test("a kept trial the operator lets go is a trial again: paused by the next sweep, written to, and deleted sixteen days after that letter", async () => {
  const world = await anAcmeTrial();
  const unkeep = (slug, token = POOL_TOKEN) => world.call("POST", "/api/start/pool/unkeep", { slug }, { token, now: dayOf(20) });
  assert.equal((await unkeep("acme")).status, 404, "it was never kept");
  assert.equal((await world.call("POST", "/api/start/pool/keep", { slug: "acme" }, { token: POOL_TOKEN, now: dayOf(1) })).status, 200);
  assert.equal((await unkeep("acme", "wrong")).status, 401);
  assert.deepEqual((await sweepOn(world, 19)).data.paused, []);
  assert.deepEqual((await unkeep("acme")).data, { slug: "acme", kept: false });
  assert.equal(world.rows("SELECT kept_at FROM tables WHERE slug = 'acme'")[0].kept_at, null);
  assert.deepEqual((await sweepOn(world, 20)).data.paused, ["acme"]);
  assert.deepEqual((await sweepOn(world, 35)).data.to_delete, []);
  assert.equal((await sweepOn(world, 36)).data.to_delete.length, 1);
});

test("with no POOL_TOKEN set the pool answers nobody, and a POOL_KEY that is not 64 hex characters takes no table and says nothing of why", async () => {
  const tokenless = startWorld();
  tokenless.env.POOL_TOKEN = "";
  for (const token of [undefined, "", "anything"]) assert.equal((await tokenless.call("GET", "/api/start/pool", null, { token })).status, 401);

  const keyless = startWorld();
  keyless.env.POOL_KEY = "not-hex";
  const refused = await keyless.call("POST", "/api/start/pool/tables", { worker: "pony-table-1", address: tableAddress(1), inn: "inn_1", owner_token: tableOwnerToken(1) }, { token: POOL_TOKEN });
  assert.equal(refused.status, 500);
  assert.ok(!JSON.stringify(refused.data).includes("POOL_KEY"), JSON.stringify(refused.data));
  assert.deepEqual(keyless.rows("SELECT * FROM tables"), []);
});
