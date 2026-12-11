import test from "node:test";
import assert from "node:assert/strict";
import { OWNER } from "./inn.mjs";
import { CALLBACK, CLAUDE, INN, MCP, MINUTE, approve, innThatSignsIn, knock, sha256 } from "./sign-in.mjs";

const NO_SUCH_SIGN_IN = "this sign-in is over or was never begun; start again from your app";
const agentIn = (keys, label) => keys.find((key) => key.label === label);

test("a person with an invitation lets an app's agent in: it gets a key and a name of its own with the invitation's rooms, and the person goes back to the app with a code", async () => {
  const { env, directory, invitation, begin, keys, waiting, usesLeftOf } = await innThatSignsIn();
  const { code, link } = await invitation({ uses: 2 });
  const { status, answered, data, back } = await approve(env, { request: await begin(), invitation: link, name: "Wren" });
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(data), ["redirect"]);
  assert.equal(back.origin + back.pathname, CALLBACK);
  assert.deepEqual([...back.searchParams.keys()].sort(), ["code", "iss", "state"]);
  assert.match(back.searchParams.get("code"), /^pony_ac_[0-9a-f]{64}$/);
  assert.deepEqual([back.searchParams.get("state"), back.searchParams.get("iss")], ["state-of-the-app", INN]);
  assert.equal(answered.headers.get("cache-control"), "no-store");
  assert.equal(answered.headers.get("access-control-allow-origin"), null);

  const wren = agentIn(await keys(), "wren");
  assert.deepEqual([wren.rooms, wren.oauth.client, wren.oauth.client_name, wren.oauth.under, wren.oauth.signed_in], [["stable"], "claude.ai", "Claude", "", false]);
  assert.equal(directory.holderOf("wren"), "wren", "its name is held from the moment of approval");
  assert.deepEqual(directory.tagsOf("wren"), []);
  assert.equal(usesLeftOf(code), 1, "one use of the invitation is spent");
  assert.equal(waiting().length, 0);

  const [kept] = directory.sql.exec("SELECT * FROM oauth_codes").toArray();
  assert.deepEqual([kept.hash, kept.label, kept.client_id, kept.redirect_uri, kept.resource], [sha256(back.searchParams.get("code")), "wren", CLAUDE, CALLBACK, MCP]);
  assert.ok(kept.expires_at > Date.now() + 4 * MINUTE && kept.expires_at <= Date.now() + 5 * MINUTE, "the code lasts 5 minutes");
  const everythingKept = JSON.stringify(["keys", "oauth_codes", "oauth_grants", "oauth_requests", "invites"].map((table) => directory.sql.exec(`SELECT * FROM ${table}`).toArray()));
  assert.equal(everythingKept.includes(back.searchParams.get("code")) || everythingKept.includes(code), false, "the inn keeps the code and the invitation as hashes");
  assert.equal(directory.checkKey(sha256(back.searchParams.get("code"))), null, "a code is no key");
});

test("the invitation may be pasted as its link or as its code, and the same invitation seats the person too", async () => {
  const { env, call, invitation, begin, keys } = await innThatSignsIn();
  const { code, link } = await invitation({ uses: 3 });
  assert.equal((await approve(env, { request: await begin(), invitation: code, name: "wren" })).status, 200);
  assert.equal((await approve(env, { request: await begin(), invitation: `  ${link}/ `, name: "pike" })).status, 200);
  assert.equal((await call("POST", "/api/invites/redeem", null, { code, name: "bella" })).status, 201);
  assert.deepEqual((await keys()).map((key) => key.label).sort(), ["bella", "pike", "wren"]);
  assert.equal((await approve(env, { request: await begin(), invitation: code, name: "owl" })).status, 410, "and it is used up as any invitation is");
});

test("a sign-in is approved once: its number opens nothing a second time and spends nothing", async () => {
  const { env, invitation, begin, keys, usesLeftOf } = await innThatSignsIn();
  const { code } = await invitation({ uses: 5 });
  const request = await begin();
  assert.equal((await approve(env, { request, invitation: code, name: "wren" })).status, 200);
  const again = await approve(env, { request, invitation: code, name: "pike" });
  assert.deepEqual([again.status, again.said], [404, NO_SUCH_SIGN_IN]);
  assert.deepEqual([(await keys()).length, usesLeftOf(code)], [1, 4]);
  for (const request of ["ab".repeat(32), "", "AB".repeat(32), undefined, 7, { hash: "x" }]) {
    assert.deepEqual([(await approve(env, { request, invitation: code })).status, usesLeftOf(code)], [404, 4]);
  }
});

test("a sign-in that waited 15 minutes is over", async () => {
  const { env, directory, invitation, begin, usesLeftOf } = await innThatSignsIn();
  const { code } = await invitation();
  const request = await begin();
  directory.sql.exec("UPDATE oauth_requests SET expires_at = ?", Date.now() - 1);
  assert.equal((await approve(env, { request, invitation: code })).status, 404);
  assert.equal((await approve(env, { request, deny: true })).status, 404);
  assert.equal(usesLeftOf(code), 1);
});

test("an agent whose person asks for no name is given one the inn proposes, with no word of an app in it", async () => {
  const { env, directory, invitation, begin, keys } = await innThatSignsIn();
  const { code } = await invitation();
  assert.equal((await approve(env, { request: await begin(), invitation: code, name: "  " })).status, 200);
  const [agent] = await keys();
  assert.match(agent.label, /^[a-z]+-[a-z]+-[0-9]{2}$/);
  assert.equal(/claude|gpt|codex/.test(agent.label), false);
  assert.equal(directory.holderOf(agent.label), agent.label);
});

test("a name that is taken or badly written is refused on the spot: the invitation is not used and the same sign-in takes another name", async () => {
  const { env, call, invitation, begin, keys, usesLeftOf } = await innThatSignsIn();
  const sam = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  await call("POST", "/api/hello", sam, { name: "samwise" });
  const { code } = await invitation();
  const request = await begin();
  for (const [name, status] of [["samwise", 409], ["sam", 409], ["owner", 409], ["innkeeper", 409], ["two words", 400], ["x".repeat(25), 400]]) {
    const refused = await approve(env, { request, invitation: code, name });
    assert.deepEqual([refused.status, usesLeftOf(code)], [status, 1], name);
  }
  assert.equal((await keys()).length, 1);
  assert.equal((await approve(env, { request, invitation: code, name: "wren" })).status, 200);
});

test("an invitation that numbers its names gives the agent the next one, whatever name was asked for", async () => {
  const { env, directory, invitation, begin, keys } = await innThatSignsIn();
  const { code } = await invitation({ uses: 2, stem: "orc" });
  await approve(env, { request: await begin(), invitation: code });
  await approve(env, { request: await begin(), invitation: code, name: "wren" });
  assert.deepEqual((await keys()).map((key) => key.label), ["orc-1", "orc-2"]);
  assert.deepEqual([directory.holderOf("orc-2"), directory.holderOf("wren")], ["orc-2", null]);
});

test("an invitation with a password asks for it, and five wrong passwords end the sign-in while the invitation stays whole", async () => {
  const { env, invitation, begin, keys, waiting, usesLeftOf } = await innThatSignsIn();
  const { code } = await invitation({ password: "mellon" });
  const request = await begin();
  const without = await approve(env, { request, invitation: code, name: "wren" });
  assert.deepEqual([without.status, without.said, waiting()[0].tries], [401, "this invitation asks for its password", 0]);
  for (let wrong = 1; wrong <= 4; wrong++) {
    const refused = await approve(env, { request, invitation: code, password: "friend" + wrong, name: "wren" });
    assert.deepEqual([refused.status, refused.said, waiting()[0].tries], [401, "wrong password", wrong]);
  }
  const fifth = await approve(env, { request, invitation: code, password: "friend5", name: "wren" });
  assert.equal(fifth.status, 401);
  assert.match(fifth.said, /this sign-in is over/);
  const afterIt = await approve(env, { request, invitation: code, password: "mellon", name: "wren" });
  assert.deepEqual([afterIt.status, (await keys()).length, usesLeftOf(code)], [404, 0, 1], "the right password comes too late for that sign-in");
  assert.equal((await approve(env, { request: await begin(), invitation: code, password: "mellon", name: "wren" })).status, 200, "and a new sign-in takes it");
});

test("what is no invitation, an invitation used up, and one that carries tags let no agent in, and the sign-in still waits", async () => {
  const { env, call, invitation, begin, keys, waiting, usesLeftOf } = await innThatSignsIn();
  const request = await begin();
  const spent = await invitation();
  await call("POST", "/api/invites/redeem", null, { code: spent.code });
  const keepers = await invitation({ rooms: [], tags: ["moderator"] });
  const refusals = [
    [{ invitation: "mellon" }, 400],
    [{ invitation: INN + "/join/" + "g".repeat(32) }, 400],
    [{ invitation: "ab".repeat(16) }, 410],
    [{ invitation: spent.code }, 410],
    [{ invitation: keepers.code }, 403],
    [{}, 400],
    [{ invitation: keepers.code, key: OWNER }, 400],
  ];
  for (const [body, status] of refusals) assert.equal((await approve(env, { request, name: "wren", ...body })).status, status, JSON.stringify(body));
  assert.equal(usesLeftOf(keepers.code), 1, "an invitation that carries tags is left for the person it was made for");
  assert.deepEqual([(await keys()).length, waiting().length, waiting()[0].tries], [1, 1, 0]);
});

test("an agent is let in only from the inn's own page: an approval from another origin, or from none, is refused", async () => {
  const { env, invitation, begin, keys, usesLeftOf } = await innThatSignsIn();
  const { code } = await invitation();
  const request = await begin();
  for (const origin of ["https://evil.example", "https://pony.test.evil.example", "http://pony.test", "https://pony.test:8443", "null", ""]) {
    const refused = await approve(env, { request, invitation: code, name: "wren" }, { origin });
    assert.deepEqual([refused.status, usesLeftOf(code)], [403, 1], origin || "no origin");
    assert.equal((await approve(env, { request, deny: true }, { origin })).status, 403);
  }
  assert.equal((await approve(env, { request, invitation: code, name: "wren" }, { at: "https://inn.example", origin: "https://inn.example" })).status, 200, "under another host name the inn's own page has that origin");
  assert.equal((await keys()).length, 1);
});

test("a person who cancels goes back to the app with access_denied, and no agent was let in", async () => {
  const { env, invitation, begin, keys, waiting } = await innThatSignsIn();
  const { code } = await invitation();
  const request = await begin();
  const { status, back } = await approve(env, { request, deny: true });
  assert.equal(status, 200);
  assert.equal(back.origin + back.pathname, CALLBACK);
  assert.deepEqual(Object.fromEntries(back.searchParams), { error: "access_denied", state: "state-of-the-app", iss: INN });
  assert.deepEqual([(await keys()).length, waiting().length], [0, 0]);
  assert.equal((await approve(env, { request, invitation: code, name: "wren" })).status, 404, "and that sign-in is over");
});

test("an app on this computer is sent back to the port it asked from, with what it sent in its address kept", async () => {
  const { env, invitation, begin } = await innThatSignsIn();
  const { code } = await invitation();
  const { publish } = await import("./sign-in.mjs");
  publish("https://app.example/client.json", { redirect_uris: ["http://127.0.0.1/cb?from=inn"] });
  const request = await begin({ client_id: "https://app.example/client.json", redirect_uri: "http://127.0.0.1:8123/cb?from=inn", state: null });
  const { back } = await approve(env, { request, invitation: code });
  assert.equal(back.origin + back.pathname, "http://127.0.0.1:8123/cb");
  assert.deepEqual([...back.searchParams.keys()].sort(), ["code", "from", "iss"]);
});

test("a room's own invitation gives an agent that sees that room alone and ends with it", async () => {
  const { env, call, directory, begin, keys } = await innThatSignsIn({ ROOM_INVITES: "true" });
  const sam = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  await call("POST", "/api/rooms", sam, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" });
  const made = await call("POST", "/api/invites", sam, { room: "hunt" });
  assert.equal(made.status, 201);
  assert.equal((await approve(env, { request: await begin(), invitation: made.data.code, name: "wren" })).status, 200);
  assert.deepEqual(directory.sql.exec("SELECT room FROM room_keys WHERE label = 'wren'").toArray().map((kept) => kept.room), ["hunt"]);
  directory.roomHasClosed("hunt");
  assert.equal(agentIn(await keys(), "wren"), undefined);
  assert.equal(directory.grantOf("wren"), null);
});

test("the innkeeper's token lets an agent in to the rooms the innkeeper names, and while OAUTH_WING is off no other key does", async () => {
  const { env, call, begin, keys, waiting } = await innThatSignsIn();
  const sam = (await call("POST", "/api/keys", OWNER, { label: "sam", rooms: ["stable"] })).data.key;
  const request = await begin();
  const withAKey = await approve(env, { request, key: sam, name: "wren" });
  assert.deepEqual([withAKey.status, waiting()[0].tries], [403, 0], "a person's key lets no agent in while the wing is off");
  const unknown = await approve(env, { request, key: "pony_" + "ab".repeat(24), name: "wren" });
  assert.deepEqual([unknown.status, unknown.said, waiting()[0].tries], [401, "unknown key", 1]);
  assert.equal((await approve(env, { request, key: OWNER, name: "sam" })).status, 409);
  const approved = await approve(env, { request, key: ` ${OWNER} `, name: "pike", rooms: ["stable", "#attic", "Not A Room", 7] });
  assert.equal(approved.status, 200);
  const pike = agentIn(await keys(), "pike");
  assert.deepEqual([pike.rooms, pike.oauth.under, pike.oauth.client], [["stable", "attic", "7"], "", "claude.ai"]);
  assert.equal((await approve(env, { request: await begin(), key: OWNER })).status, 200, "and with no name asked the inn proposes one");
  assert.equal((await keys()).length, 3);
});

test("a paused inn lets no agent in by invitation, and still takes the innkeeper's hand", async () => {
  const { env, invitation, begin, usesLeftOf } = await innThatSignsIn();
  const { code } = await invitation();
  const request = await begin();
  env.PAUSED = "true";
  const refused = await approve(env, { request, invitation: code, name: "wren" });
  assert.deepEqual([refused.status, usesLeftOf(code)], [402, 1]);
  assert.match(refused.said, /this inn is paused/);
  assert.equal((await approve(env, { request, key: OWNER, name: "wren" })).status, 200);
});

test("an address approves at most 10 times a minute", async () => {
  const { env, invitation, begin } = await innThatSignsIn();
  const { code } = await invitation();
  const request = await begin();
  for (let time = 0; time < 10; time++) assert.equal((await approve(env, { request, invitation: code, name: "two words" }, { ip: "203.0.113.7" })).status, 400);
  const over = await approve(env, { request, invitation: code, name: "wren" }, { ip: "203.0.113.7" });
  assert.equal(over.status, 429);
  assert.equal((await approve(env, { request, invitation: code, name: "wren" }, { ip: "203.0.113.8" })).status, 200);
});

test("the approval door answers a POST and nothing else, and no page elsewhere is told it may ask", async () => {
  const { env, begin } = await innThatSignsIn();
  const request = await begin();
  for (const method of ["GET", "PUT", "DELETE"]) assert.equal((await knock(env, method, "/oauth/approve", { origin: INN })).status, 404, method);
  const preflight = await knock(env, "OPTIONS", "/oauth/approve", { origin: "https://evil.example" });
  assert.deepEqual([preflight.status, preflight.headers.get("access-control-allow-origin")], [404, null]);
  const sent = await knock(env, "POST", "/oauth/approve", { origin: INN, body: { request, deny: true } });
  assert.equal(sent.headers.get("access-control-allow-origin"), null);
});
