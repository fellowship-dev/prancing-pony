import test from "node:test";
import assert from "node:assert/strict";
import { ACME, POOL_TOKEN, ROUTES, ROUTES_TOKEN, startWorld, tableAddress, tableOwnerToken } from "./start-world.mjs";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const claimAcme = async (world, email = "max@lexgo.cl", asked = ACME) => world.call("POST", "/api/start/claim", { email, code: await world.codeFor(email), ...asked });

test("a right code claims the oldest ready table: the inn is named and tinted with its owner token, the keeper's invitation made, the address routed", async () => {
  const world = startWorld();
  await world.fill(2);
  const answered = await claimAcme(world);
  assert.equal(answered.status, 201);
  const code = answered.data.invitation.split("/join/")[1];
  assert.deepEqual(answered.data, { slug: "acme", name: "Acme Inn", address: "https://acme.prancingpony.chat", invitation: "https://acme.prancingpony.chat/join/" + code, open: "https://acme.prancingpony.chat/#keeper=" + code, keeper: "Max" });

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
  assert.equal(letter.to, "max+second@lexgo.cl");
  assert.match(letter.text, /https:\/\/acme\.prancingpony\.chat\/join\/\S+/);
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
  assert.equal((await world.call("GET", "/api/start/address/acme")).data.free, false);
  await world.fill(1);
  const [table] = world.rows("SELECT * FROM tables");
  assert.equal(table.state, "claimed");
  assert.equal(table.slug, "acme");
  assert.deepEqual(world.rows("SELECT * FROM queue"), []);
  const letter = world.letters.at(-1);
  assert.equal(letter.to, "max@lexgo.cl");
  assert.equal(letter.subject, "Acme Inn is open");
  assert.match(letter.text, /https:\/\/acme\.prancingpony\.chat\/join\/\S+/);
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

test("when every table fails the request waits for the next table, never an error", async () => {
  const world = startWorld({ routeFails: true });
  await world.fill(2);
  const answered = await claimAcme(world);
  assert.equal(answered.status, 202);
  assert.equal(world.rows("SELECT * FROM tables WHERE state = 'failed'").length, 2);
  assert.equal(world.rows("SELECT * FROM queue").length, 1);
});

test("the inn takes its name, tint and paused from its owner token at POST /api/inn and shows them at /api/info", { todo: "the inn's POST /api/inn is on its own branch, not on main yet; the claim and the sweep call it" }, async () => {
  const call = serverOn(makeEnv());
  const set = await call("POST", "/api/inn", OWNER, { name: "Acme Inn", tint: "moss" });
  assert.equal(set.status, 200);
  const info = await call("GET", "/api/info");
  assert.equal(info.data.name, "Acme Inn");
  assert.equal(info.data.tint, "moss");
  assert.equal((await call("POST", "/api/inn", OWNER, { paused: true })).status, 200);
  assert.equal((await call("GET", "/api/info")).data.paused, true);
});
