import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACME, NOON, POOL_TOKEN, startWorld } from "./start-world.mjs";

const MINUTE_MS = 60 * 1000;

test("a code goes to the address typed, from noreply@app with hello@ to reply to, and is kept only as a hash", async () => {
  const world = startWorld();
  const answered = await world.call("POST", "/api/start/code", { email: "Max+Pony@Lexgo.cl" });
  assert.equal(answered.status, 202);
  assert.deepEqual(answered.data, { sent: true, to: "max+pony@lexgo.cl", minutes: 15 });
  assert.equal(world.letters.length, 1);
  const [letter] = world.letters;
  assert.equal(letter.to, "max+pony@lexgo.cl");
  assert.deepEqual(letter.from, { email: "noreply@app.prancingpony.chat", name: "The Prancing Pony" });
  assert.equal(letter.replyTo, "hello@prancingpony.chat");
  const code = letter.subject.replace("Your code: ", "");
  assert.match(code, /^\d{6}$/);
  assert.ok(letter.text.includes(code));
  const stored = JSON.stringify([...world.rows("SELECT * FROM codes"), ...world.rows("SELECT * FROM knocks")]);
  assert.ok(!stored.includes(code), "the code itself is in D1");
  assert.ok(!stored.includes("lexgo"), "the email itself is in D1 before it was checked");
  assert.equal(answered.headers.get("access-control-allow-origin"), null, "the page is on the same origin, so nothing is said to other sites");
});

test("the claim Worker takes no address of its own and answers only under /api/start/", async () => {
  const config = JSON.parse(readFileSync(new URL("../start/wrangler.jsonc", import.meta.url), "utf8"));
  assert.equal(config.routes, undefined);
  assert.equal(config.workers_dev, false);
  assert.equal(config.vars.START_PAGE, "https://prancingpony.chat/start");
  const world = startWorld();
  for (const [method, path, token] of [["POST", "/api/code"], ["POST", "/code"], ["POST", "/api/start"], ["GET", "/api/address/acme"], ["GET", "/pool", POOL_TOKEN], ["GET", "/api/startle/pool", POOL_TOKEN], ["GET", "/"]]) {
    const answered = await world.call(method, path, method === "POST" ? { email: "max@lexgo.cl" } : null, { token });
    assert.equal(answered.status, 404, `${method} ${path}`);
  }
  assert.deepEqual(world.letters, []);
  assert.equal((await world.call("OPTIONS", "/api/start/code")).status, 404);
  assert.equal((await world.call("GET", "/api/start/pool/", null, { token: POOL_TOKEN })).status, 200);
});

test("something that is not an email address is refused and nothing is sent", async () => {
  const world = startWorld();
  for (const email of ["", "max", "max@lexgo", "max @lexgo.cl", "a@b@lexgo.cl"]) {
    const answered = await world.call("POST", "/api/start/code", { email });
    assert.equal(answered.status, 400, email);
  }
  assert.equal(world.letters.length, 0);
});

test("three codes an hour reach one address, a +tag counting as the same address; five an hour leave one network", async () => {
  const world = startWorld();
  for (const email of ["max@lexgo.cl", "max+a@lexgo.cl", "MAX@lexgo.cl"]) assert.equal((await world.call("POST", "/api/start/code", { email })).status, 202);
  const fourth = await world.call("POST", "/api/start/code", { email: "max+b@lexgo.cl" });
  assert.equal(fourth.status, 429);
  assert.match(fourth.data.error, /hello@prancingpony\.chat/);
  assert.equal((await world.call("POST", "/api/start/code", { email: "max@lexgo.cl" }, { now: new Date(NOON.getTime() + 61 * MINUTE_MS) })).status, 202);

  const crowded = startWorld();
  for (const name of ["a", "b", "c", "d", "e"]) assert.equal((await crowded.call("POST", "/api/start/code", { email: name + "@example.com" })).status, 202);
  assert.equal((await crowded.call("POST", "/api/start/code", { email: "f@example.com" })).status, 429);
  assert.equal((await crowded.call("POST", "/api/start/code", { email: "f@example.com" }, { ip: "198.51.100.7" })).status, 202);
});

test("when Email Sending's daily quota is spent the page is told in words, never a silent failure", async () => {
  const world = startWorld({ mailFails: "E_DAILY_LIMIT_EXCEEDED" });
  const answered = await world.call("POST", "/api/start/code", { email: "max@lexgo.cl" });
  assert.equal(answered.status, 503);
  assert.match(answered.data.error, /all the email we can today/);
});

test("a wrong code is refused; five wrong in a day lock the address until tomorrow, even with the right code", async () => {
  const world = startWorld();
  await world.fill(1);
  const code = await world.codeFor("max@lexgo.cl");
  const wrong = code === "000000" ? "111111" : "000000";
  for (let tried = 0; tried < 4; tried++) {
    const answered = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code: wrong, ...ACME });
    assert.equal(answered.status, 401);
    assert.equal(answered.data.error, "That code doesn't match. Try again.");
  }
  assert.equal((await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code: "not-a-code", ...ACME })).status, 401);
  const locked = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME });
  assert.equal(locked.status, 429);
  assert.match(locked.data.error, /Too many tries today/);
  assert.equal(world.rows("SELECT * FROM tables WHERE state = 'ready'").length, 1);
});

test("a code works for fifteen minutes and once", async () => {
  const world = startWorld();
  await world.fill(2);
  const code = await world.codeFor("max@lexgo.cl");
  const late = await world.call("POST", "/api/start/claim", { email: "max@lexgo.cl", code, ...ACME }, { now: new Date(NOON.getTime() + 16 * MINUTE_MS) });
  assert.equal(late.status, 401);
  assert.equal(late.data.expired, true);

  const fresh = await world.codeFor("bo@example.com");
  assert.equal((await world.call("POST", "/api/start/claim", { email: "bo@example.com", code: fresh, ...ACME, slug: "bo-inn" })).status, 201);
  const again = await world.call("POST", "/api/start/claim", { email: "bo@example.com", code: fresh, ...ACME, slug: "bo-inn-two" });
  assert.equal(again.status, 401);
});
