import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { ACME, NOON, POOL_TOKEN, ROUTES, ROUTES_TOKEN, startWorld, tableAddress, tableOwnerToken } from "./start-world.mjs";
import { MOST_AN_INN_NAME_SAYS, TINTS as THE_INNS_TINTS } from "../src/inn-rules.ts";
import { TINTS, askedIn } from "../start/src/asked.ts";
import { INVITATION_MINUTES, KEEPER_TAGS } from "../start/src/inn.ts";
import { KEEPER_TAGS as THE_SCRIPTS_KEEPER_TAGS } from "../bin/workspace.mjs";
import worker from "../start/src/index.ts";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const claimAcme = async (world, email = "max@lexgo.cl", asked = ACME) => world.call("POST", "/api/start/claim", { email, code: await world.codeFor(email), ...asked });

test("a right code claims the oldest ready table: the inn is named and tinted with its owner token, the keeper's invitation made, the address routed", async () => {
  const world = startWorld();
  await world.fill(2);
  const answered = await claimAcme(world);
  assert.equal(answered.status, 201);
  const code = answered.data.invitation.split("/join/")[1];
  assert.deepEqual(answered.data, { slug: "acme", name: "Acme Inn", address: "https://acme.prancingpony.chat", invitation: "https://acme.prancingpony.chat/join/" + code, open: "https://acme.prancingpony.chat/#keeper=" + code + "&name=Max", keeper: "Max" });

  const named = world.asked.find(({ address }) => address === tableAddress(1) + "/api/inn");
  assert.equal(named.method, "POST");
  assert.equal(named.authorization, "Bearer " + tableOwnerToken(1));
  assert.deepEqual(named.body, { name: "Acme Inn", tint: "moss" });
  const invited = world.asked.find(({ address }) => address === tableAddress(1) + "/api/invites");
  assert.equal(invited.authorization, "Bearer " + tableOwnerToken(1));
  assert.deepEqual({ ...invited.body, label: undefined }, { label: undefined, minutes: 10080, uses: 1, tags: ["moderator", "human"] });
  const routed = world.asked.find(({ address, method }) => address === ROUTES && method === "POST");
  assert.equal(routed.authorization, "Bearer " + ROUTES_TOKEN);
  assert.deepEqual(routed.body, { pattern: "acme.prancingpony.chat/*", script: "pony-table-1" });

  const [claimed, ready] = world.rows("SELECT * FROM tables ORDER BY worker");
  assert.equal(claimed.state, "claimed");
  assert.equal(claimed.slug, "acme");
  assert.equal(claimed.route_id, "route-1");
  assert.equal(ready.state, "ready");
  const stored = JSON.stringify(world.rows("SELECT * FROM tables"));
  assert.ok(!stored.includes(tableOwnerToken(1)) && !stored.includes(tableOwnerToken(2)), "an owner token is in D1 as it is");

  const letter = world.letters.at(-1);
  assert.equal(letter.subject, "Acme Inn is open");
  assert.ok(letter.text.includes("https://acme.prancingpony.chat"));
  assert.ok(letter.text.includes("Check your email again at https://prancingpony.chat/start\n"), letter.text);
  assert.ok(!letter.text.includes(code), "the open letter carries the invitation");
});

test("one trial per verified email: the same address, a +tag or capitals, gets a new way into the inn it keeps, not a second inn", async () => {
  const world = startWorld();
  await world.fill(2);
  assert.equal((await claimAcme(world)).status, 201);
  const again = await claimAcme(world, "MAX+second@lexgo.cl", { ...ACME, name: "Second", slug: "second" });
  assert.equal(again.status, 409);
  assert.equal(again.data.again, true);
  assert.match(again.data.error, /already keeps Acme Inn/);
  const letter = world.letters.at(-1);
  assert.equal(letter.to, "max@lexgo.cl", "the new way in goes to the address on record, not the one typed");
  assert.match(letter.text, /https:\/\/acme\.prancingpony\.chat\/#keeper=[a-z0-9]+&name=Max\n/);
  assert.equal(world.rows("SELECT * FROM tables WHERE state = 'ready'").length, 1);
});

test("a taken or reserved address is refused with a suggestion, and the code stays good for another name", async () => {
  const world = startWorld();
  await world.fill(2);
  assert.equal((await claimAcme(world)).status, 201);
  const code = await world.codeFor("bo@example.com");
  for (const slug of ["acme", "app", "www"]) {
    const taken = await world.call("POST", "/api/start/claim", { email: "bo@example.com", code, ...ACME, slug });
    assert.equal(taken.status, 409, slug);
    assert.equal(taken.data.suggestion, slug + "-inn");
  }
  assert.equal((await world.call("POST", "/api/start/claim", { email: "bo@example.com", code, ...ACME, slug: "acme-inn" })).status, 201);
  assert.deepEqual((await world.call("GET", "/api/start/address/acme-inn")).data, { slug: "acme-inn", free: false, suggestion: "acme-inn-inn" });
  assert.deepEqual((await world.call("GET", "/api/start/address/brand-new")).data, { slug: "brand-new", free: true });
});

test("an address, tint or keeper's name that is malformed is refused before the code is checked", async () => {
  const world = startWorld();
  await world.fill(1);
  const code = await world.codeFor("max@lexgo.cl");
  for (const asked of [{ slug: "ab" }, { slug: "Acme" }, { slug: "a--b" }, { slug: "-acme" }, { tint: "red" }, { keeper: "" }, { name: "" }]) {
    assert.equal((await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME, ...asked })).status, 400, JSON.stringify(asked));
  }
  assert.equal((await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME })).status, 201);
});

test("with no ready table the request is kept, and the next table handed to the pool opens it and emails the keeper's invitation", async () => {
  const world = startWorld();
  const answered = await claimAcme(world);
  assert.equal(answered.status, 202);
  assert.equal(answered.data.queued, true);
  assert.equal(answered.data.message, "We're setting more tables. We'll email you the link the moment your inn is open.");
  assert.equal((await world.call("GET", "/api/start/address/acme")).data.free, false);
  await world.fill(1);
  const [table] = world.rows("SELECT * FROM tables");
  assert.equal(table.state, "claimed");
  assert.equal(table.slug, "acme");
  assert.deepEqual(world.rows("SELECT * FROM queue"), []);
  const letter = world.letters.at(-1);
  assert.equal(letter.to, "max@lexgo.cl");
  assert.equal(letter.subject, "Acme Inn is open");
  assert.match(letter.text, /https:\/\/acme\.prancingpony\.chat\/#keeper=[a-z0-9]+&name=Max\n/);
});

test("the keeper's link carries the name the keeper gave, encoded for an address, after the code in the fragment", async () => {
  const world = startWorld();
  await world.fill(1);
  const answered = await claimAcme(world, "max@lexgo.cl", { ...ACME, keeper: "Max F. & Co" });
  assert.equal(answered.status, 201);
  const code = answered.data.invitation.split("/join/")[1];
  assert.equal(answered.data.open, `https://acme.prancingpony.chat/#keeper=${code}&name=Max%20F.%20%26%20Co`);
  assert.equal(new URLSearchParams(new URL(answered.data.open).hash.slice(1)).get("name"), "Max F. & Co");
  const told = readFileSync(new URL("../openwiki/handbook/self-serve.md", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.ok(told.includes("This link needs a reader in the inn's page") && told.includes("fill the pool only from a `main` that has the reader"), "the doc says what the keeper's link depends on");
});

test("a table whose inn refuses its owner token is set aside as failed, with the fault, and the claim takes the next one", async () => {
  const refusing = (address) => (address === tableAddress(1) + "/api/inn" ? Response.json({ error: "not found" }, { status: 404 }) : null);
  const world = startWorld({ inn: refusing });
  await world.fill(2);
  const answered = await claimAcme(world);
  assert.equal(answered.status, 201);
  const [first, second] = world.rows("SELECT * FROM tables ORDER BY worker");
  assert.equal(first.state, "failed");
  assert.equal(first.slug, null);
  assert.equal(first.email, null);
  assert.match(first.fault, /answered 404 to POST \/api\/inn/);
  assert.equal(second.state, "claimed");
  const status = await world.call("GET", "/api/start/pool", null, { token: POOL_TOKEN });
  assert.equal(status.data.tables[0].fault, first.fault);
});

const allReady = (world) => world.rows("SELECT state, slug, email_hash, fault FROM tables").every((table) => table.state === "ready" && table.slug === null && table.email_hash === null && table.fault === null);

test("a route Cloudflare refuses, or an inn that is down, burns no table: the table is ready again, the person is told to try again, and the same code then opens the inn", async () => {
  for (const broken of ["route", "inn"]) {
    let down = true;
    const world = startWorld({ inn: (address) => (broken === "inn" && down && address.endsWith("/api/inn") ? Response.json({ error: "between two versions" }, { status: 503 }) : null) });
    world.routeFails = broken === "route";
    await world.fill(2);
    const code = await world.codeFor("max@lexgo.cl");
    const refused = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME });
    assert.equal(refused.status, 503, broken);
    assert.match(refused.data.error, /didn't open just now/);
    assert.ok(allReady(world), broken);
    assert.deepEqual(world.rows("SELECT * FROM queue"), []);
    world.routeFails = false;
    down = false;
    assert.equal((await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME })).status, 201, broken);
  }
});

test("a name the inn would strip to nothing is refused before any table is touched, and a name the inn refuses all the same leaves its table ready", async () => {
  const world = startWorld({ inn: (address, options, body) => (address.endsWith("/api/inn") && body.name === "Refused Here" ? Response.json({ error: "say name as one line" }, { status: 400 }) : null) });
  await world.fill(2);
  const code = await world.codeFor("max@lexgo.cl");
  for (const name of ["\u200b", " \u200b\u2060 ", "x".repeat(MOST_AN_INN_NAME_SAYS + 1)]) {
    const refused = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME, name });
    assert.deepEqual([refused.status, refused.data.field], [400, "name"], JSON.stringify(name));
  }
  assert.deepEqual(world.asked.filter(({ address }) => address.endsWith("/api/inn")), []);
  const byTheInn = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME, name: "Refused Here" });
  assert.deepEqual([byTheInn.status, byTheInn.data.field], [400, "name"]);
  assert.ok(allReady(world));
  assert.deepEqual(world.rows("SELECT * FROM queue"), []);
  assert.equal((await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME })).status, 201);
});

test("the claim Worker keeps the inn's own rule for a name: what one takes the other takes, hidden characters stripped, and the inn's own tints and the workspace script's keeper tags", async () => {
  assert.equal(TINTS, THE_INNS_TINTS);
  assert.deepEqual(KEEPER_TAGS, THE_SCRIPTS_KEEPER_TAGS);
  assert.equal(INVITATION_MINUTES, 7 * 24 * 60);
  const call = serverOn(makeEnv());
  for (const name of ["Acme Inn", "\u200b", "  The Green\n Dragon ", "A\u200bcme", "x".repeat(MOST_AN_INN_NAME_SAYS), "x".repeat(MOST_AN_INN_NAME_SAYS + 1), " "]) {
    const set = await call("POST", "/api/inn", OWNER, { name });
    let taken = null;
    try {
      taken = askedIn({ ...ACME, name }).name;
    } catch {
      taken = null;
    }
    assert.equal(set.status, taken === null ? 400 : 200, JSON.stringify(name));
    if (taken !== null) assert.equal(set.data.name, taken, JSON.stringify(name));
  }
});

test("the inn takes its name, tint and paused from its owner token at POST /api/inn and shows them at /api/info", async () => {
  const call = serverOn(makeEnv());
  const set = await call("POST", "/api/inn", OWNER, { name: "Acme Inn", tint: "moss" });
  assert.equal(set.status, 200);
  const info = await call("GET", "/api/info");
  assert.equal(JSON.parse(info.data.manifest).name, "Acme Inn");
  assert.equal(info.data.tint, "moss");
  assert.equal((await call("POST", "/api/inn", OWNER, { paused: true })).status, 200);
  assert.equal((await call("GET", "/api/info")).data.paused, true);
  assert.equal((await call("POST", "/api/inn", OWNER, { paused: false })).status, 200);
  assert.equal((await call("GET", "/api/info")).data.paused, false);
});

test("someone waiting who asks again keeps their address, and once they hold an inn their place in the queue is gone, so later tables are still taken into the pool", async () => {
  const world = startWorld();
  assert.equal((await claimAcme(world)).status, 202);
  const again = await claimAcme(world);
  assert.equal(again.status, 202, JSON.stringify(again.data));
  assert.equal(world.rows("SELECT * FROM queue").length, 1);
  assert.equal((await claimAcme(world, "bo@example.com")).status, 409, "the address is still taken for anyone else");

  world.routeFails = true;
  await world.fill(1);
  assert.equal(world.rows("SELECT * FROM queue").length, 1);
  assert.ok(allReady(world));
  world.routeFails = false;
  const elsewhere = await claimAcme(world, "max@lexgo.cl", { ...ACME, slug: "acme-two" });
  assert.equal(elsewhere.status, 201);
  assert.deepEqual(world.rows("SELECT * FROM queue"), []);
  const next = await world.call("POST", "/api/start/pool/tables", { worker: "pony-table-2", address: tableAddress(2), inn: "inn_2", owner_token: tableOwnerToken(2) }, { token: POOL_TOKEN });
  assert.deepEqual([next.status, next.data.served], [201, []]);
});

test("one request in the queue that cannot be served does not stop the next: the pool's operator is told which and why, it keeps its place, and the table goes to whoever is next", async () => {
  const world = startWorld({ inn: (address, options, body) => (address.endsWith("/api/inn") && body.name === "Refused Here" ? Response.json({ error: "say name as one line" }, { status: 400 }) : null) });
  assert.equal((await claimAcme(world, "max@lexgo.cl", { ...ACME, name: "Refused Here" })).status, 202);
  assert.equal((await world.call("POST", "/api/start/claim", { email: "bo@example.com", code: await world.codeFor("bo@example.com", new Date(NOON.getTime() + 1000)), ...ACME, slug: "bo-inn" }, { now: new Date(NOON.getTime() + 1000) })).status, 202);
  const taken = await world.call("POST", "/api/start/pool/tables", { worker: "pony-table-1", address: tableAddress(1), inn: "inn_1", owner_token: tableOwnerToken(1) }, { token: POOL_TOKEN });
  assert.deepEqual([taken.status, taken.data.served, taken.data.not_served], [201, ["bo-inn"], ["acme: An inn can't take that name. Try another."]]);
  assert.ok(!JSON.stringify(taken.data).includes("lexgo"), "no email is in the answer");
  assert.deepEqual(world.rows("SELECT state, slug FROM tables"), [{ state: "claimed", slug: "bo-inn" }]);
  assert.deepEqual(world.rows("SELECT slug FROM queue"), [{ slug: "acme" }]);
});

test("a letter to someone who waited that does not go out is sent on the next fill or sweep, with a link that works, and only then do they leave the queue", async () => {
  const world = startWorld();
  assert.equal((await claimAcme(world)).status, 202);
  world.mailFails = "E_UNKNOWN";
  const taken = await world.call("POST", "/api/start/pool/tables", { worker: "pony-table-1", address: tableAddress(1), inn: "inn_1", owner_token: tableOwnerToken(1) }, { token: POOL_TOKEN });
  assert.deepEqual([taken.data.served, taken.data.not_served.length], [[], 1]);
  assert.match(taken.data.not_served[0], /^acme: the email was not sent/);
  assert.deepEqual(world.rows("SELECT state, slug FROM tables"), [{ state: "claimed", slug: "acme" }]);
  assert.equal(world.rows("SELECT * FROM queue").length, 1);
  const letters = world.letters.length;

  world.mailFails = null;
  const swept = await world.call("POST", "/api/start/pool/sweep", {}, { token: POOL_TOKEN, now: new Date(NOON.getTime() + 60 * 1000) });
  assert.deepEqual([swept.data.served, swept.data.not_served], [["acme"], []]);
  assert.equal(world.letters.length, letters + 1);
  const letter = world.letters.at(-1);
  assert.deepEqual([letter.to, letter.subject], ["max@lexgo.cl", "Acme Inn is open"]);
  assert.match(letter.text, /https:\/\/acme\.prancingpony\.chat\/#keeper=[a-z0-9]+&name=Max\n/);
  assert.deepEqual(world.rows("SELECT * FROM queue"), []);
  assert.equal((await world.call("POST", "/api/start/pool/sweep", {}, { token: POOL_TOKEN, now: new Date(NOON.getTime() + 120 * 1000) })).data.served.length, 0);
  assert.equal(world.letters.length, letters + 1);
});

test("a route made whose answer was lost is removed by its pattern, and a route of the same address that belongs to another Worker is left alone", async () => {
  const world = startWorld();
  await world.fill(1);
  const code = await world.codeFor("max@lexgo.cl");
  world.routeLost = true;
  assert.equal((await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME })).status, 503);
  assert.deepEqual(world.routes, []);
  assert.ok(allReady(world));

  world.routeLost = false;
  world.routeFails = true;
  const byHand = { id: "by-hand", pattern: "acme.prancingpony.chat/*", script: "pony-opened-by-hand" };
  world.routes.push(byHand);
  assert.equal((await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME })).status, 503);
  assert.deepEqual(world.routes, [byHand]);
});

test("a claim whose table was taken back while it was being set is refused, its route removed, and the table left as it now is", async () => {
  let world;
  const takenBack = (address) => {
    if (address.endsWith("/api/invites")) world.db.exec("UPDATE tables SET state = 'ready', slug = NULL, name = NULL, email = NULL, email_hash = NULL, claimed_at = NULL");
    return null;
  };
  world = startWorld({ inn: takenBack });
  await world.fill(1);
  const refused = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code: await world.codeFor("max@lexgo.cl"), ...ACME });
  assert.equal(refused.status, 503);
  assert.match(refused.data.error, /didn't open just now/);
  assert.deepEqual(world.routes, []);
  assert.deepEqual(world.rows("SELECT state, slug, route_id FROM tables"), [{ state: "ready", slug: null, route_id: null }]);
});

test("when the write that would record a claim fails after the address was routed, the route is removed, the table is ready again and the code still opens the inn", async () => {
  const world = startWorld();
  await world.fill(1);
  const code = await world.codeFor("max@lexgo.cl");
  world.sqlFails = (sql) => sql.includes("state = 'claimed', route_id");
  const refused = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME });
  assert.equal(refused.status, 503);
  assert.deepEqual(world.routes, []);
  assert.deepEqual([world.asked.at(-1).method, world.asked.at(-1).address], ["DELETE", ROUTES + "/route-1"]);
  assert.ok(allReady(world));
  world.sqlFails = null;
  assert.equal((await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME })).status, 201);
});

test("a claim goes on after the page is closed: the Worker hands its work to waitUntil", async () => {
  const world = startWorld();
  await world.fill(1);
  const code = await world.codeFor("max@lexgo.cl", new Date());
  const kept = [];
  const request = new Request("https://prancingpony.chat/api/start/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "max@lexgo.cl", code, ...ACME }) });
  const answered = world.during(() => worker.fetch(request, world.env, { waitUntil: (work) => kept.push(work) }));
  assert.equal(kept.length, 1);
  assert.equal((await kept[0]).status, 201);
  assert.equal((await answered).status, 201);
  assert.equal(world.rows("SELECT state FROM tables")[0].state, "claimed");
});

test("a claim left unfinished for ten minutes is undone by the sweep: its route removed, its table ready, its email free to try again; if the routes cannot be read the table is set aside", async () => {
  let unreadable = false;
  const world = startWorld({ inn: (address, options) => (unreadable && address === ROUTES && !options.method ? Response.json({ success: false }, { status: 500 }) : null) });
  await world.fill(2);
  const strand = (worker, slug) => {
    world.db.prepare("UPDATE tables SET state = 'claiming', slug = ?, name = 'Acme Inn', email = 'max@lexgo.cl', email_hash = ?, claimed_at = ? WHERE worker = ?").run(slug, "hash-of-" + slug, NOON.toISOString(), worker);
    world.routes.push({ id: "left-" + slug, pattern: slug + ".prancingpony.chat/*", script: worker });
  };
  strand("pony-table-1", "acme");
  const sweepAfter = (minutes, dryRun = false) => world.call("POST", "/api/start/pool/sweep", { dry_run: dryRun }, { token: POOL_TOKEN, now: new Date(NOON.getTime() + minutes * 60 * 1000) });
  assert.deepEqual((await sweepAfter(9)).data.reclaimed, []);
  assert.deepEqual((await sweepAfter(11, true)).data.reclaimed, ["pony-table-1"]);
  assert.equal(world.routes.length, 1);
  assert.deepEqual((await sweepAfter(11)).data.reclaimed, ["pony-table-1"]);
  assert.deepEqual(world.routes, []);
  assert.ok(allReady(world));

  strand("pony-table-2", "bo-inn");
  unreadable = true;
  const swept = (await sweepAfter(11)).data;
  assert.deepEqual(swept.reclaimed, []);
  assert.match(swept.faults[0], /^bo-inn: .*set aside as failed/);
  assert.deepEqual(world.rows("SELECT state, slug, email_hash FROM tables WHERE worker = 'pony-table-2'"), [{ state: "failed", slug: null, email_hash: null }]);
});
