import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Accounts } from "./accounts.ts";

const password = "fixture-only password";
const refused = { message: "Authentication failed" };
const pair = (cookie: string) => cookie.split(";")[0];

function fixture(t: { after: (hook: () => void) => void }) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let now = 1000;
  const clock = () => now;
  return { db, clock, accounts: new Accounts(db, clock), advance: (ms: number) => { now += ms; } };
}

test("signup and login issue distinct opaque cookies for the same account", async (t) => {
  const { db, clock, accounts } = fixture(t);
  const signup = await accounts.authenticate("signup", "Fixture_One", password, "source", true);
  assert.match(signup.account, /^[a-f0-9]{64}$/);
  assert.match(signup.cookie, /^pony_account=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800; Secure$/);
  assert.equal(accounts.current("other=1; " + pair(signup.cookie)), signup.account);
  const reopened = new Accounts(db, clock);
  const login = await reopened.authenticate("login", "fixture_one", password, "source", false);
  assert.equal(login.account, signup.account);
  assert.notEqual(pair(login.cookie), pair(signup.cookie));
  assert.doesNotMatch(login.cookie, /Secure|fixture|password/);
  const sessions = db.prepare("SELECT digest FROM proof_account_sessions WHERE account_id = ?").all(login.account);
  assert.equal(sessions.length, 2);
  for (const session of sessions) {
    assert.ok(!signup.cookie.includes(String(session.digest)));
    assert.ok(!login.cookie.includes(String(session.digest)));
  }
  const stored = db.prepare("SELECT salt, verifier FROM proof_accounts").get();
  assert.equal((stored?.salt as Uint8Array).length, 16);
  assert.equal((stored?.verifier as Uint8Array).length, 32);
  assert.notEqual(Buffer.from(stored?.verifier as Uint8Array).toString(), password);
});

test("duplicate signup, wrong password and absent account share a refusal", async (t) => {
  const { accounts } = fixture(t);
  const original = await accounts.authenticate("signup", "owner", password, "source", true);
  const replacement = "fixture replacement";
  await assert.rejects(accounts.authenticate("signup", "OWNER", replacement, "source", true), refused);
  await assert.rejects(accounts.authenticate("login", "owner", replacement, "source", true), refused);
  await assert.rejects(accounts.authenticate("login", "absent", replacement, "source", true), refused);
  await assert.rejects(accounts.authenticate("signup", "bad name", password, "source", true), refused);
  await assert.rejects(accounts.authenticate("signup", "valid", "short", "source", true), refused);
  await assert.rejects(accounts.authenticate("signup", "valid", "🐴".repeat(65), "source", true), refused);
  const login = await accounts.authenticate("login", "owner", password, "source", true);
  assert.equal(login.account, original.account);
});

test("concurrent signup reserves a username once and retains the winner's password", async (t) => {
  const { db, accounts } = fixture(t);
  const candidates = [password, "another fixture password"];
  const results = await Promise.allSettled(candidates.map((candidate) =>
    accounts.authenticate("signup", "racing", candidate, "source", true)));
  const winner = results.findIndex((result) => result.status === "fulfilled");
  assert.ok(winner >= 0);
  const loser = results[1 - winner];
  assert.equal(loser.status, "rejected");
  assert.equal(loser.reason.message, refused.message);
  assert.equal(db.prepare("SELECT count(*) AS total FROM proof_account_sessions").get()?.total, 1);
  await assert.rejects(accounts.authenticate("login", "racing", candidates[1 - winner], "source", true), refused);
  const result = results[winner];
  assert.equal(result.status, "fulfilled");
  assert.equal((await accounts.authenticate("login", "racing", candidates[winner], "source", true)).account, result.value.account);
});

test("session lookup rejects malformed and duplicate values, expires and revokes", async (t) => {
  const { accounts, advance } = fixture(t);
  const first = await accounts.authenticate("signup", "owner", password, "source", true);
  const second = await accounts.authenticate("login", "owner", password, "source", true);
  const firstPair = pair(first.cookie);
  const secondPair = pair(second.cookie);
  assert.equal(accounts.current(""), undefined);
  assert.equal(accounts.current(firstPair + "x"), undefined);
  assert.equal(accounts.current(firstPair + "; " + secondPair), undefined);
  assert.equal(accounts.logout(firstPair, true), "pony_account=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure");
  assert.equal(accounts.current(firstPair), undefined);
  advance(604_800_000 - 1);
  assert.equal(accounts.current(secondPair), second.account);
  advance(1);
  assert.equal(accounts.current(secondPair), undefined);
});

test("username and source budgets are independent and expire", async (t) => {
  const { db, clock, accounts, advance } = fixture(t);
  await accounts.authenticate("signup", "owner", password, "bootstrap", true);
  for (let i = 0; i < 7; i++) {
    await assert.rejects(accounts.authenticate("login", "owner", "wrong fixture password", "source-" + i, true), refused);
  }
  const reopened = new Accounts(db, clock);
  await assert.rejects(reopened.authenticate("login", "OWNER", password, "fresh-source", true), refused);
  advance(15 * 60 * 1000);
  await reopened.authenticate("login", "owner", password, "fresh-source", true);

  for (let i = 0; i < 24; i++) {
    await assert.rejects(accounts.authenticate("login", "missing_" + i, password, "shared-source", true), refused);
  }
  await assert.rejects(accounts.authenticate("signup", "new_name", password, "shared-source", true), refused);
  await accounts.authenticate("signup", "new_name", password, "another-source", true);
  advance(15 * 60 * 1000);
  await accounts.authenticate("login", "new_name", password, "shared-source", true);
});

test("a session write failure rolls back account creation", async (t) => {
  const { db, accounts } = fixture(t);
  db.exec(`CREATE TRIGGER fixture_abort BEFORE INSERT ON proof_account_sessions
    BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`);
  await assert.rejects(accounts.authenticate("signup", "retry", password, "source", true), /fixture failure/);
  assert.equal(db.prepare("SELECT count(*) AS total FROM proof_accounts").get()?.total, 0);
  db.exec("DROP TRIGGER fixture_abort");
  await accounts.authenticate("signup", "retry", password, "source", true);
});

test("payment checks limit each host before spending a shared source allowance", t => {
  const { accounts, advance } = fixture(t);
  for (let i = 0; i < 60; i++) assert.equal(accounts.allowBilling("first", "shared"), i < 12);
  for (const account of ["second", "third", "fourth"])
    for (let i = 0; i < 12; i++) assert.ok(accounts.allowBilling(account, "shared"));
  assert.equal(accounts.allowBilling("fifth", "shared"), false);
  assert.ok(accounts.allowBilling("fifth", "another"));
  advance(60_000);
  assert.ok(accounts.allowBilling("first", "shared"));
});
