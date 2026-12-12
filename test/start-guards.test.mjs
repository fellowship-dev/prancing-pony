import test from "node:test";
import assert from "node:assert/strict";
import { ACME, NOON, startWorld } from "./start-world.mjs";
import { LONGEST_EMAIL, LONGEST_KEEPER, RESERVED, slugIsWellFormed } from "../start/src/asked.ts";
import { networkOf } from "../start/src/visitor.ts";

const TURNSTILE = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const wrongFor = (code) => (code === "000000" ? "111111" : "000000");

test("POST /api/start/check says whether the code is right without spending it, and the claim that follows still opens the inn", async () => {
  const world = startWorld();
  await world.fill(1);
  const code = await world.codeFor("max@lexgo.cl");
  const wrong = await world.call("POST", "/api/start/check", { email: "max@lexgo.cl", code: wrongFor(code) });
  assert.deepEqual([wrong.status, wrong.data.error], [401, "That code doesn't match. Try again."]);
  for (let asked = 0; asked < 3; asked++) assert.deepEqual(await world.call("POST", "/api/start/check", { email: "Max+tag@lexgo.cl", code }).then(({ status, data }) => [status, data]), [200, { ok: true }]);
  assert.equal(world.rows("SELECT * FROM codes").length, 1);
  assert.equal(world.rows("SELECT * FROM tables WHERE state = 'ready'").length, 1);
  assert.equal((await world.call("POST", "/api/start/check", { email: "not an email", code })).status, 400);
  assert.equal((await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME })).status, 201);
  const spent = await world.call("POST", "/api/start/check", { email: "max@lexgo.cl", code });
  assert.deepEqual([spent.status, spent.data.expired], [401, true]);
});

test("check and claim count wrong codes together: five wrong a day between them, and then even the right code is refused at both", async () => {
  const world = startWorld();
  await world.fill(1);
  const code = await world.codeFor("max@lexgo.cl");
  for (const door of ["check", "claim", "check", "claim", "check"]) assert.equal((await world.call("POST", "/api/start/" + door, { email: "max@lexgo.cl", code: wrongFor(code), ...ACME })).status, 401, door);
  for (const door of ["check", "claim"]) {
    const locked = await world.call("POST", "/api/start/" + door, { email: "max@lexgo.cl", code, ...ACME });
    assert.equal(locked.status, 429, door);
    assert.match(locked.data.error, /Too many tries today/);
  }
  assert.equal(world.rows("SELECT * FROM knocks WHERE kind = 'wrong'").length, 5);
  assert.equal(world.rows("SELECT * FROM tables WHERE state = 'ready'").length, 1);
});

test("the limits hold when the requests come at once: three codes for one address, five wrong tries", async () => {
  const world = startWorld();
  const sent = await Promise.all(Array.from({ length: 10 }, (unused, at) => world.call("POST", "/api/start/code", { email: "max@lexgo.cl" }, { ip: "198.51.100." + at })));
  assert.deepEqual(sent.map(({ status }) => status).sort(), [202, 202, 202, 429, 429, 429, 429, 429, 429, 429]);
  assert.equal(world.letters.length, 3);

  const code = world.letters.at(-1).subject.replace("Your code: ", "");
  const tried = await Promise.all(Array.from({ length: 10 }, () => world.call("POST", "/api/start/check", { email: "max@lexgo.cl", code: wrongFor(code) })));
  assert.deepEqual(tried.map(({ status }) => status).sort(), [401, 401, 401, 401, 401, 429, 429, 429, 429, 429]);
  assert.equal(world.rows("SELECT * FROM knocks WHERE kind = 'wrong'").length, 5);
});

test("with no Turnstile secret no code is sent unless TURNSTILE_OFF says so; with one, Cloudflare's answer decides", async () => {
  const unset = startWorld();
  delete unset.env.TURNSTILE_OFF;
  for (const off of [undefined, "", "false", "1"]) {
    unset.env.TURNSTILE_OFF = off;
    const refused = await unset.call("POST", "/api/start/code", { email: "max@lexgo.cl" });
    assert.equal(refused.status, 503, String(off));
    assert.match(refused.data.error, /hello@prancingpony\.chat/);
  }
  assert.deepEqual(unset.letters, []);

  let person = false;
  const checked = startWorld({ inn: (address) => (address === TURNSTILE ? Response.json({ success: person }) : null) });
  delete checked.env.TURNSTILE_OFF;
  checked.env.TURNSTILE_SECRET = "made-up-turnstile-secret";
  assert.equal((await checked.call("POST", "/api/start/code", { email: "max@lexgo.cl", turnstile: "answer" })).status, 403);
  assert.deepEqual(checked.letters, []);
  person = true;
  assert.equal((await checked.call("POST", "/api/start/code", { email: "max@lexgo.cl", turnstile: "answer" })).status, 202);
  assert.equal(checked.asked.filter(({ address }) => address === TURNSTILE).length, 2);
});

test("a body that is not sent as JSON is refused at every door that reads one, so a form on another site sends no code", async () => {
  const world = startWorld();
  for (const type of ["text/plain", "application/x-www-form-urlencoded", "application/jsonp", ""]) {
    for (const door of ["code", "check", "claim"]) assert.equal((await world.call("POST", "/api/start/" + door, { email: "max@lexgo.cl" }, { type })).status, 415, type + " " + door);
  }
  assert.deepEqual(world.letters, []);
  assert.equal((await world.call("POST", "/api/start/code", { email: "max@lexgo.cl" }, { type: "application/json; charset=utf-8" })).status, 202);
});

test("IPv6 addresses in one /64 count as one network for the hourly limit", async () => {
  assert.equal(networkOf("203.0.113.9"), "203.0.113.9");
  for (const address of ["2001:db8:1:2::1", "2001:0db8:0001:0002:ffff:ffff:ffff:ffff", "2001:DB8:1:2:a:b:c:d"]) assert.equal(networkOf(address), "2001:db8:1:2::/64", address);
  assert.equal(networkOf("2001:db8:1:3::1"), "2001:db8:1:3::/64");
  assert.equal(networkOf("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(networkOf("::1"), "0:0:0:0::/64");

  const world = startWorld();
  for (const host of ["1", "2", "3", "4", "5"]) assert.equal((await world.call("POST", "/api/start/code", { email: `h${host}@example.com` }, { ip: "2001:db8:1:2::" + host })).status, 202);
  assert.equal((await world.call("POST", "/api/start/code", { email: "h6@example.com" }, { ip: "2001:db8:1:2:ffff::9" })).status, 429);
  assert.equal((await world.call("POST", "/api/start/code", { email: "h6@example.com" }, { ip: "2001:db8:1:3::9" })).status, 202);
});

test("no more codes leave in a day than CODES_A_DAY, whoever asks", async () => {
  const world = startWorld();
  world.env.CODES_A_DAY = "2";
  for (const at of [1, 2]) assert.equal((await world.call("POST", "/api/start/code", { email: `p${at}@example.com` }, { ip: "198.51.100." + at })).status, 202);
  const over = await world.call("POST", "/api/start/code", { email: "p3@example.com" }, { ip: "198.51.100.3" });
  assert.equal(over.status, 503);
  assert.match(over.data.error, /all the codes we can today/);
  assert.equal(world.letters.length, 2);
  assert.equal((await world.call("POST", "/api/start/code", { email: "p3@example.com" }, { ip: "198.51.100.3", now: new Date(NOON.getTime() + 25 * 60 * 60 * 1000) })).status, 202);
});

test("an email is letters, digits and a few marks before the @, and nothing longer than an address may be", async () => {
  const world = startWorld();
  for (const email of ["max\"x@lexgo.cl", "max<x>@lexgo.cl", "máx@lexgo.cl", "max,bo@lexgo.cl", "max(x)@lexgo.cl", "x".repeat(LONGEST_EMAIL) + "@lexgo.cl"]) assert.equal((await world.call("POST", "/api/start/code", { email })).status, 400, email);
  for (const email of ["max.findel@lexgo.cl", "o'brien+inn@example.com", "a_b-c@sub.example.co"]) assert.equal((await world.call("POST", "/api/start/code", { email }, { ip: email.length + ".0.0.1" })).status, 202, email);
});

test("a name, a keeper's name or an address past its longest is refused", async () => {
  const world = startWorld();
  await world.fill(1);
  const code = await world.codeFor("max@lexgo.cl");
  for (const [field, value] of [["name", "x".repeat(61)], ["keeper", "x".repeat(LONGEST_KEEPER + 1)], ["slug", "x".repeat(33)]]) {
    const refused = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME, [field]: value });
    assert.deepEqual([refused.status, refused.data.field], [400, field]);
  }
  assert.equal((await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, name: "x".repeat(60), slug: "x".repeat(32), tint: "hall", keeper: "x".repeat(LONGEST_KEEPER) })).status, 201);
});

test("the addresses kept back are the ones a person would trust, and none can be claimed", async () => {
  const kept = ["www", "desk", "app", "api", "mail", "hello", "noreply", "admin", "start", "status", "docs", "blog", "pilot", "taproom", "lexgo", "fellowship", "fellowship-dev", "pony", "support", "help", "login", "billing", "security", "abuse", "postmaster", "staging"];
  assert.deepEqual([...RESERVED].sort(), [...kept].sort());
  const world = startWorld();
  for (const slug of kept) assert.equal((await world.call("GET", "/api/start/address/" + slug)).data.free, false, slug);
});

test("an address suggested in place of a taken one is free and well formed, or none is suggested", async () => {
  const world = startWorld();
  await world.fill(3);
  const hyphenAtTheCut = "a".repeat(27) + "-bb";
  for (const [email, slug] of [["a@example.com", "acme"], ["b@example.com", "acme-inn"], ["c@example.com", hyphenAtTheCut]]) {
    assert.equal((await world.call("POST", "/api/start/claim", { email, code: await world.codeFor(email), ...ACME, slug })).status, 201, slug);
  }
  assert.equal((await world.call("GET", "/api/start/address/acme")).data.suggestion, "acme-hall");
  const offered = (await world.call("GET", "/api/start/address/" + hyphenAtTheCut)).data.suggestion;
  assert.ok(slugIsWellFormed(offered) && !offered.includes("--"), offered);
  assert.equal((await world.call("GET", "/api/start/address/" + offered)).data.free, true);
  const taken = await world.call("POST", "/api/start/claim", { email: "d@example.com", code: await world.codeFor("d@example.com"), ...ACME, slug: "acme" });
  assert.deepEqual([taken.status, taken.data.suggestion], [409, "acme-hall"]);
});

test("an address that is not percent-encoding is answered 400, and a fault inside is answered 500 with nothing of the fault", async () => {
  const world = startWorld();
  assert.equal((await world.call("GET", "/api/start/address/%E0%A4%A")).status, 400);
  assert.equal((await world.call("GET", "/api/start/address/%zz")).status, 400);
  world.sqlFails = () => true;
  const broken = await world.call("GET", "/api/start/address/acme");
  assert.equal(broken.status, 500);
  assert.deepEqual(Object.keys(broken.data), ["error"]);
  assert.ok(!broken.data.error.includes("made to fail") && !broken.data.error.includes("SELECT"), broken.data.error);
  assert.match(broken.data.error, /hello@prancingpony\.chat/);
});
