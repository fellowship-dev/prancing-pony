import test from "node:test";
import assert from "node:assert/strict";
import { HomeAccounts, signInLetter } from "../home/src/accounts.ts";
import { namespace } from "./inn.mjs";
import { startWorld } from "./start-world.mjs";

const origin = "https://home.example";
const email = "alice@example.com";
const at = 1_800_000_000_000;
const minute = 60_000;

function fixture() {
  const letters = [];
  const config = {
    origin,
    key: "a1".repeat(32),
    async sendCode(letter) { letters.push(letter); },
  };
  let failInsert = false;
  class ObjectWithAccounts {
    constructor(ctx) {
      return new HomeAccounts({
        ...ctx.storage,
        sql: {
          exec(query, ...values) {
            if (failInsert && query.startsWith("INSERT INTO home_sessions")) throw new Error("forced write failure");
            return ctx.storage.sql.exec(query, ...values);
          },
        },
      }, config);
    }
  }
  const accounts = namespace(ObjectWithAccounts);
  let now = at;
  let network = "203.0.113.9";
  const request = (path, cookie, body, headers) => new Request(origin + "/api/home/account/" + path, {
    method: ["session", "avatar"].includes(path) || (path === "profile" && body === undefined) ? "GET" : "POST",
    headers: { origin, "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const call = (path, cookie, body, headers) => accounts.get("home").handle(request(path, cookie, body, headers), network, () => now);
  const send = async (address = email, cookie) => {
    const response = await call("code", cookie, { email: address });
    assert.equal(response.status, 202);
    const { challengeId } = await response.json();
    return {
      code: letters.find((letter) => letter.challengeId === challengeId).code,
      challengeId,
      cookie: response.headers.get("set-cookie")?.split(";")[0] ?? cookie,
      headers: response.headers,
    };
  };
  const verify = ({ cookie, code, challengeId }, headers) => call("verify", cookie, { code, challengeId }, headers);
  const session = async (response) => {
    assert.equal(response.status, 200);
    return { cookie: response.headers.get("set-cookie").split(";")[0], ...await response.json() };
  };
  return {
    call, send, verify, session, letters, config, request,
    advance: (ms) => { now += ms; },
    network: (value) => { network = value; },
    restart: () => accounts.wakesAs(ObjectWithAccounts),
    failSessionInsert: (enabled) => { failInsert = enabled; },
    principal: (cookie) => accounts.get("home").authenticate(request("session", cookie), () => now),
  };
}

test("a verified email creates one stable account and a returning browser gets a fresh session", async () => {
  const world = fixture();
  const proof = await world.send(" Alice@Example.com ");
  const stored = await world.session(await world.verify(proof));
  assert.match(proof.headers.get("set-cookie"), /^__Host-pony-home=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=600$/);
  assert.notEqual(proof.cookie, stored.cookie);
  assert.equal(await world.principal(proof.cookie), null);
  assert.equal((await world.principal(stored.cookie)).accountId, stored.accountId);
  assert.equal((await world.verify(proof)).status, 401);
  world.restart();
  const again = await world.session(await world.verify(await world.send()));
  assert.equal(again.accountId, stored.accountId);
  assert.notEqual(again.cookie, stored.cookie);

  const logout = await world.call("logout", stored.cookie);
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0$/);
  assert.equal(await world.principal(stored.cookie), null);
  assert.equal((await world.principal(again.cookie)).accountId, stored.accountId);
});

test("account profiles keep usernames unique and pictures private to the signed-in account", async () => {
  const world = fixture();
  const picture = "UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAdQoAIWpP+BiOh/AAA=";
  assert.equal((await world.call("profile")).status, 401);
  assert.equal((await world.call("profile", null, { handle: "alice" })).status, 401);
  assert.equal((await world.call("avatar")).status, 401);
  const alice = await world.session(await world.verify(await world.send()));
  const bob = await world.session(await world.verify(await world.send("bob@example.com")));
  const put = (account, details, headers) => world.call("profile", account.cookie, details, headers);

  assert.deepEqual(await (await world.call("profile", alice.cookie)).json(), { profile: null });
  assert.equal((await put(alice, { handle: "@alice" })).status, 400);
  assert.equal((await put(alice, { handle: "alice", accountId: bob.accountId })).status, 400);
  assert.equal((await put(alice, { handle: "alice", picture: "aGVsbG8=" })).status, 400);
  assert.equal((await put(alice, { handle: "alice", picture: "A".repeat(43692) })).status, 400);
  assert.equal((await put(alice, { handle: "alice" }, { origin: "https://other.example" })).status, 403);
  const created = await put(alice, { handle: "Alice_Pony", picture });
  assert.equal(created.status, 200);
  assert.deepEqual(await created.json(), { profile: { handle: "alice_pony", hasPicture: true } });
  assert.equal((await put(bob, { handle: "ALICE_PONY" })).status, 409);
  assert.deepEqual(await (await world.call("profile", bob.cookie)).json(), { profile: null });
  assert.equal((await world.call("avatar", bob.cookie)).status, 404);

  const avatar = await world.call("avatar", alice.cookie);
  assert.equal(avatar.status, 200);
  assert.equal(avatar.headers.get("content-type"), "image/webp");
  assert.match(avatar.headers.get("cache-control"), /no-store/);
  assert.equal(Buffer.from(await avatar.arrayBuffer()).toString("base64"), picture);
  const updated = await put(alice, { handle: "alice" });
  assert.deepEqual(await updated.json(), { profile: { handle: "alice", hasPicture: true } });

  await world.call("logout", alice.cookie);
  assert.equal((await world.call("avatar", alice.cookie)).status, 401);
  world.restart();
  const returning = await world.session(await world.verify(await world.send()));
  assert.deepEqual(await (await world.call("profile", returning.cookie)).json(),
    { profile: { handle: "alice", hasPicture: true } });
  const cleared = await put(returning, { handle: "alice", picture: null });
  assert.deepEqual(await cleared.json(), { profile: { handle: "alice", hasPicture: false } });
  assert.equal((await world.call("avatar", returning.cookie)).status, 404);
});

test("proofs expire at ten minutes and session expiry is enforced at the server", async () => {
  const world = fixture();
  const proof = await world.send();
  world.advance(10 * minute);
  assert.equal((await world.verify(proof)).status, 401);
  const account = await world.session(await world.verify(await world.send()));
  world.advance(60 * minute);
  assert.equal(await world.principal(account.cookie), null);

  const active = await world.session(await world.verify(await world.send()));
  for (let n = 0; n < 24; n++) {
    world.advance(30 * minute);
    const principal = await world.principal(active.cookie);
    assert.equal(principal?.accountId, n < 23 ? active.accountId : undefined);
  }
});

test("one transaction wins simultaneous redemption and durable identity creation converges", async () => {
  const world = fixture();
  const proof = await world.send();
  const results = await Promise.all([world.verify(proof), world.verify(proof)]);
  assert.deepEqual(results.map((value) => value.status).sort(), [200, 401]);
  const winner = await world.session(results.find((value) => value.ok));
  assert.equal((await world.principal(winner.cookie)).accountId, winner.accountId);

  const another = fixture();
  const [a, b] = await Promise.all([another.send(), another.send("ALICE@example.com")]);
  const [first, second] = await Promise.all([another.verify(a).then(another.session), another.verify(b).then(another.session)]);
  assert.equal(first.accountId, second.accountId);
  assert.notEqual(first.cookie, second.cookie);
});

test("browser binding, reissue, rotation, and sign-out reject stale attempts", async () => {
  const world = fixture();
  const proof = await world.send();
  const other = await world.send("bob@example.com");
  assert.equal((await world.verify({ ...proof, cookie: other.cookie })).status, 401);
  const newer = await world.send(email, proof.cookie);
  assert.equal((await world.verify(proof)).status, 401);
  const first = await world.session(await world.verify(newer));
  assert.equal((await world.call("code", first.cookie, { email })).status, 409);
  assert.equal(await world.principal(newer.cookie), null);
  assert.equal((await world.principal(first.cookie)).accountId, first.accountId);
  await world.call("logout", first.cookie);
  assert.equal((await world.call("code", first.cookie, { email })).status, 401);
  world.advance(61 * minute);
  const outstanding = await world.send(email);
  await world.call("logout", outstanding.cookie);
  assert.equal((await world.verify(outstanding)).status, 401);
});

test("only the canonical origin can issue, verify, or log out; other credential types cannot authenticate", async () => {
  const world = fixture();
  for (const headers of [{ origin: "" }, { origin: "https://app.example" }, { origin: "null" }, { "sec-fetch-site": "same-site" }]) {
    assert.equal((await world.call("code", null, { email }, headers)).status, 403);
  }
  const proof = await world.send();
  assert.equal((await world.verify(proof, { origin: "https://app.example" })).status, 403);
  const account = await world.session(await world.verify(proof));
  assert.equal((await world.call("logout", account.cookie, undefined, { origin: "https://app.example" })).status, 403);
  assert.equal((await world.call("session", null, undefined, { authorization: "Bearer " + account.cookie.split("=")[1], "x-home-account": account.accountId })).status, 401);
  assert.equal((await world.call("session", account.cookie, undefined, { origin: "https://app.example" })).status, 403);
  const direct = new Request("https://other.example/api/home/account/session", { headers: { cookie: account.cookie } });
  const changedOrigin = new HomeAccounts({ sql: { exec: () => {} } }, world.config);
  assert.equal(await changedOrigin.authenticate(direct, () => at), null);
});

test("Home and trial codes, counters, account identity, and allocation stay independent", async () => {
  const world = fixture();
  const trial = startWorld();
  const trialCode = await trial.codeFor(email);
  const proof = await world.send();
  assert.equal((await world.verify({ ...proof, challengeId: trialCode, code: trialCode })).status, 401);
  if (trialCode !== proof.code) assert.equal((await world.verify({ ...proof, code: trialCode })).status, 401);
  const home = await world.session(await world.verify(proof));
  const alias = await world.session(await world.verify(await world.send("alice+other@example.com")));
  assert.notEqual(home.accountId, alias.accountId);
  await world.send("alice+third@example.com");
  assert.equal((await world.call("code", null, { email: "alice+fourth@example.com" })).status, 429);
  assert.equal((await trial.call("POST", "/api/start/check", { email, code: trialCode })).status, 200);
  assert.equal(trial.letters.length, 1);
  assert.equal(trial.rows("SELECT * FROM tables").length, 0);
});

test("wrong guesses lock the proof and send failures leave no redeemable proof", async () => {
  const world = fixture();
  const proof = await world.send();
  const wrong = proof.code === "000000" ? "000001" : "000000";
  for (let n = 0; n < 5; n++) assert.equal((await world.verify({ ...proof, code: wrong })).status, 401);
  assert.equal((await world.verify(proof)).status, 429);
  world.config.sendCode = async (letter) => { world.letters.push(letter); throw new Error("transport failed"); };
  assert.equal((await world.call("code", proof.cookie, { email })).status, 503);
  assert.equal((await world.verify(proof)).status, 401);
});

test("the network limit groups IPv6 addresses and applies across addresses and browsers", async () => {
  const world = fixture();
  for (let n = 0; n < 5; n++) {
    world.network("2001:db8:1:2::" + n);
    await world.send("person" + n + "@example.com");
  }
  world.network("2001:db8:1:2:ffff::1");
  assert.equal((await world.call("code", null, { email })).status, 429);
  world.network("2001:db8:1:3::1");
  await world.send();
});


test("a failed session write rolls back proof consumption", async () => {
  const world = fixture();
  const pending = await world.send();
  world.failSessionInsert(true);
  assert.equal((await world.verify(pending)).status, 503);
  assert.equal(await world.principal(pending.cookie), null);
  world.failSessionInsert(false);
  const verified = await world.session(await world.verify(pending));
  assert.equal((await world.principal(verified.cookie)).accountId, verified.accountId);
});

test("logout cancels enrollment before verification and cuts off a concurrently issued session", async () => {
  const world = fixture();
  const cancelled = await world.send();
  assert.equal((await world.call("logout", cancelled.cookie)).status, 204);
  assert.equal((await world.verify(cancelled)).status, 401);

  const pending = await world.send();
  const verified = await world.session(await world.verify(pending));
  assert.equal((await world.principal(verified.cookie)).accountId, verified.accountId);
  assert.equal((await world.call("logout", pending.cookie)).status, 204);
  assert.equal(await world.principal(verified.cookie), null);

  const overlapping = await world.send();
  const [response, signedOut] = await Promise.all([world.verify(overlapping), world.call("logout", overlapping.cookie)]);
  assert.equal(signedOut.status, 204);
  if (response.ok) {
    const session = await world.session(response);
    assert.equal(await world.principal(session.cookie), null);
  } else {
    assert.equal(response.status, 401);
  }
});

test("Home rejects oversized requests and refuses code delivery without a trusted network", async () => {
  const world = fixture();
  assert.equal((await world.call("code", null, { email, other: "a".repeat(2048) })).status, 413);
  world.network("");
  assert.equal((await world.call("code", null, { email })).status, 503);
  assert.deepEqual(world.letters, []);
});

test("the code email welcomes its recipient, keeps one subject and explains the expiry in minutes", async () => {
  const world = fixture();
  const first = await world.send();
  world.advance(3 * minute);
  const second = await world.send(email, first.cookie);
  const [early, late] = world.letters.map(signInLetter);
  assert.equal(early.subject, "Your Prancing Pony sign-in code");
  assert.match(early.text, /^Welcome to The Prancing Pony! Here’s your code to get in\./);
  assert.equal(early.text.split("\n\n")[1], first.code);
  assert.match(early.text, /It works for 10 minutes\./);
  assert.equal(late.text.split("\n\n")[1], second.code);
  assert.match(late.text, /Use it within 10 minutes of your first request\./);
  assert.equal(world.letters[1].expiresAt, world.letters[0].expiresAt, "resending does not extend the challenge");
  assert.match(late.text, /only the newest code works/);
  assert.equal((await world.verify(first)).status, 401);

  const verified = await world.session(await world.verify(second));
  assert.equal((await world.call("profile", verified.cookie, { handle: "alice-pony" })).status, 200);
  const response = await world.call("code", undefined, { email });
  assert.equal(response.status, 202);
  assert.deepEqual(Object.keys(await response.json()).sort(), ["challengeId", "expiresAt"]);
  const returning = signInLetter(world.letters[2]);
  assert.match(returning.text, /^Welcome back, @alice-pony\. Good to see you\. Here’s your sign-in code\./);

  for (const letter of [early, late, returning]) {
    assert.equal(letter.subject, early.subject);
    assert.doesNotMatch(letter.subject, /\d{6}/);
    assert.doesNotMatch(letter.text, /\b(?:Home|UTC)\b|Sent at/);
  }
});

test("a refused code or request says what to do next and never names Home", async () => {
  const world = fixture();
  const proof = await world.send();
  const wrong = await world.verify({ ...proof, code: proof.code === "000000" ? "000001" : "000000" });
  assert.equal(wrong.status, 401);
  const said = [(await wrong.json()).error, (await (await world.call("session")).json()).error];
  assert.match(said[0], /Type the code from the newest email, or ask for a new one\./);
  assert.equal(said[1], "Sign in to your account.");
  for (let n = 0; n < 2; n++) await world.send(email, proof.cookie);
  const limited = await world.call("code", proof.cookie, { email });
  assert.equal(limited.status, 429);
  said.push((await limited.json()).error);
  assert.match(said[2], /Wait an hour, then ask again\./);
  said.push((await (await world.call("session", null, undefined, { origin: "https://other.example" })).json()).error);
  for (const words of said) assert.doesNotMatch(words, /\bHome\b|invalid/);
});

test("the daily limit on codes does not promise an hour", async () => {
  const world = fixture();
  for (let n = 0; n < 200; n++) {
    world.network("198.51." + Math.floor(n / 250) + "." + (n % 250 + 1));
    await world.send("person" + n + "@example.com");
  }
  world.network("192.0.2.7");
  const full = await world.call("code", null, { email });
  assert.equal(full.status, 429);
  assert.equal((await full.json()).error, "Too many codes requested. Try again later.");
});

test("the verify answer says whether the account is new, and only then", async () => {
  const world = fixture();
  const first = await world.session(await world.verify(await world.send()));
  assert.equal(first.created, true);
  await world.call("logout", first.cookie);
  const again = await world.session(await world.verify(await world.send()));
  assert.equal(again.created, false);
  assert.equal(again.accountId, first.accountId);
  assert.deepEqual(await (await world.call("session", again.cookie)).json(), { accountId: first.accountId });
});
