import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Directory } from "../src/index.ts";
import { CALLBACK, CLAUDE, CLAUDE_CODE, INN, MCP, MINUTE, ON_THIS_COMPUTER, addressToSignInAt, asked, innThatSignsIn, knock, pkce, publish, signInPageFor, whatAnAppAsks } from "./sign-in.mjs";

const ELSEWHERE = "https://app.example/client.json";
const ITS_CALLBACK = "https://app.example/callback";
const inPolicy = (inline) => `'sha256-${createHash("sha256").update(inline).digest("base64")}'`;
const sentBackWith = (answered) => Object.fromEntries(new URL(answered.headers.get("location")).searchParams);

test("an app that asks rightly is shown the inn's sign-in page, told who asks and where a person goes back to, and the inn keeps what was asked under a number only the page holds", async () => {
  const { env, directory, waiting } = await innThatSignsIn({ INN_NAME: "The Green Dragon" });
  const { status, answered, page, told } = await signInPageFor(env);
  assert.equal(status, 200);
  assert.match(answered.headers.get("content-type"), /^text\/html/);
  assert.match(told.request, /^[0-9a-f]{64}$/);
  assert.deepEqual(told, { request: told.request, inn: "The Green Dragon", app: { name: "Claude", host: "claude.ai" }, back: { host: "claude.ai", on_this_computer: false }, hosts_not_known: [] });
  assert.equal(waiting().length, 1);
  assert.equal(page.includes("state-of-the-app"), false, "what the app sent as state stays with the inn");
  const [kept] = directory.sql.exec("SELECT * FROM oauth_requests").toArray();
  assert.equal(JSON.stringify(kept).includes(told.request), false, "the inn keeps the number as a hash");
  assert.deepEqual([kept.client_id, kept.redirect_uri, kept.state, kept.resource, kept.tries], [CLAUDE, CALLBACK, "state-of-the-app", MCP, 0]);
  assert.ok(kept.expires_at > Date.now() + 14 * MINUTE && kept.expires_at <= Date.now() + 15 * MINUTE, "it waits 15 minutes");
});

test("the sign-in page is shown in no frame, runs only its own script and style, tells no other site where it was, and is kept nowhere", async () => {
  const { env } = await innThatSignsIn();
  const { answered, page } = await signInPageFor(env);
  const policy = answered.headers.get("content-security-policy");
  const [, style] = page.match(/<style>([\s\S]*?)<\/style>/);
  const [, script] = page.match(/<script>([\s\S]*?)<\/script>/);
  assert.equal(policy, `default-src 'none'; script-src ${inPolicy(script)}; style-src ${inPolicy(style)}; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`);
  assert.equal(answered.headers.get("referrer-policy"), "no-referrer");
  assert.equal(answered.headers.get("cache-control"), "no-store");
  assert.equal(answered.headers.get("access-control-allow-origin"), null, "no page elsewhere reads it");
  assert.equal(page.match(/<script\b/g).length, 2, "one script of its own and what the inn told it, and nothing else that runs");
  assert.equal(/\son[a-z]+=|javascript:|<link\b|<img\b|<iframe\b|\ssrc=/i.test(page), false, "nothing in the page runs or loads from outside its one script");
});

const NO_PROOF_KEY = {
  "no code_challenge": { code_challenge: null },
  "the method plain": { code_challenge_method: "plain" },
  "no method, which elsewhere means plain": { code_challenge_method: null },
  "the method s256 in small letters": { code_challenge_method: "s256" },
  "a challenge that is no SHA-256": { code_challenge: "tooshort" },
  "a challenge with a mark base64url does not have": { code_challenge: "+".repeat(43) },
  "two challenges": { code_challenge: [pkce().challenge, pkce().challenge] },
};

for (const [what, more] of Object.entries(NO_PROOF_KEY)) {
  test(`an app that asks with ${what} is sent back with invalid_request, its state and the inn's own address, and nothing is kept`, async () => {
    const { env, waiting } = await innThatSignsIn();
    const { status, answered } = await signInPageFor(env, more);
    assert.equal(status, 302);
    assert.ok(answered.headers.get("location").startsWith(CALLBACK + "?"));
    const back = sentBackWith(answered);
    assert.deepEqual([back.error, back.state, back.iss, "code" in back], ["invalid_request", "state-of-the-app", INN, false]);
    assert.equal(answered.headers.get("cache-control"), "no-store");
    assert.equal(waiting().length, 0);
  });
}

test("an app is sent back with the error that names what it asked wrongly: another response type, or a door that is not this inn's MCP door", async () => {
  const { env, waiting } = await innThatSignsIn();
  const errorFor = async (more, options) => sentBackWith((await signInPageFor(env, more, options)).answered);
  assert.deepEqual([(await errorFor({ response_type: "token" })).error, (await errorFor({ response_type: null })).error], ["unsupported_response_type", "unsupported_response_type"]);
  for (const resource of [INN, INN + "/mcp/", INN + "/api", "https://other.example/mcp", "http://pony.test/mcp", [MCP, "https://other.example/mcp"]]) {
    const back = await errorFor({ resource });
    assert.deepEqual([back.error, back.state, back.iss], ["invalid_target", "state-of-the-app", INN], String(resource));
  }
  assert.equal((await errorFor({}, { at: "https://inn.example" })).error, "invalid_target", "under another host name the same inn is another door");
  assert.equal((await errorFor({ state: null, response_type: "token" })).state, undefined, "an app that sent no state gets none back");
  const long = await errorFor({ state: "s".repeat(4097) });
  assert.deepEqual([long.error, long.state], ["invalid_request", undefined]);
  assert.equal(waiting().length, 0);
});

test("an app that names no door is signed in to this inn's MCP door, and under another host name to that host's", async () => {
  const { env, directory } = await innThatSignsIn();
  assert.equal((await signInPageFor(env, { resource: null })).status, 200);
  assert.equal((await signInPageFor(env, { resource: "https://inn.example/mcp" }, { at: "https://inn.example" })).status, 200);
  assert.deepEqual(directory.sql.exec("SELECT resource FROM oauth_requests ORDER BY rowid").toArray().map((kept) => kept.resource), [MCP, "https://inn.example/mcp"]);
});

const SHOWN_AND_SENT_NOWHERE = {
  "an app the inn cannot read a description of": { client_id: "https://nobody.example/client.json" },
  "an app that names itself by no address": { client_id: "claude" },
  "no app named": { client_id: null },
  "two apps named": { client_id: [CLAUDE, ELSEWHERE] },
  "an address its app does not list": { redirect_uri: ITS_CALLBACK },
  "the listed address with a slash after it": { redirect_uri: CALLBACK + "/" },
  "the listed address with a query added": { redirect_uri: CALLBACK + "?next=https://evil.example" },
  "the listed address with a capital in its path": { redirect_uri: "https://claude.ai/api/mcp/Auth_callback" },
  "the listed address with a fragment": { redirect_uri: CALLBACK + "#here" },
  "no address to go back to": { redirect_uri: null },
  "two addresses to go back to": { redirect_uri: [CALLBACK, ITS_CALLBACK] },
  "an address on this computer its app does not list": { redirect_uri: ON_THIS_COMPUTER },
};

for (const [what, more] of Object.entries(SHOWN_AND_SENT_NOWHERE)) {
  test(`with ${what} the inn shows the refusal on its own page and sends the person nowhere`, async () => {
    const { env, waiting } = await innThatSignsIn();
    publish(ELSEWHERE, { redirect_uris: [ITS_CALLBACK] });
    const { status, answered, told } = await signInPageFor(env, { code_challenge: null, ...more });
    assert.equal(status, 400);
    assert.equal(answered.headers.get("location"), null);
    assert.deepEqual(Object.keys(told).sort(), ["inn", "refused"]);
    assert.ok(told.refused.length > 20);
    assert.match(answered.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.equal(waiting().length, 0);
  });
}

test("an app on this computer goes back to the address it lists on any port, on localhost and on 127.0.0.1, and the page is told so", async () => {
  const { env } = await innThatSignsIn();
  for (const redirect_uri of [ON_THIS_COMPUTER, "http://127.0.0.1:8123/callback", "http://localhost/callback"]) {
    const { status, told } = await signInPageFor(env, { client_id: CLAUDE_CODE, redirect_uri });
    assert.equal(status, 200, redirect_uri);
    assert.deepEqual([told.app, told.back.on_this_computer, told.hosts_not_known], [{ name: "Claude Code", host: "claude.ai" }, true, []]);
  }
  for (const redirect_uri of ["http://localhost:53124/other", "http://[::1]:53124/callback", "https://localhost:53124/callback", "http://localhost.evil.example/callback"]) {
    assert.equal((await signInPageFor(env, { client_id: CLAUDE_CODE, redirect_uri })).status, 400, redirect_uri);
  }
});

test("the page is told each host the inn does not know: where the app is described, and where a person would go back to", async () => {
  const { env } = await innThatSignsIn();
  publish(ELSEWHERE, { redirect_uris: [ITS_CALLBACK, "https://back.example/callback", "http://localhost/callback"] });
  const hosted = (await signInPageFor(env, { client_id: ELSEWHERE, redirect_uri: ITS_CALLBACK })).told;
  assert.deepEqual([hosted.app, hosted.back.host, hosted.hosts_not_known], [{ name: "Claude", host: "app.example" }, "app.example", ["app.example"]]);
  assert.deepEqual((await signInPageFor(env, { client_id: ELSEWHERE, redirect_uri: "https://back.example/callback" })).told.hosts_not_known, ["app.example", "back.example"]);
  const here = (await signInPageFor(env, { client_id: ELSEWHERE, redirect_uri: "http://localhost:8123/callback" })).told;
  assert.deepEqual([here.back.on_this_computer, here.hosts_not_known], [true, ["app.example"]]);
  publish("https://chatgpt.com/oauth/client.json", { client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"] });
  assert.deepEqual((await signInPageFor(env, { client_id: "https://chatgpt.com/oauth/client.json", redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect" })).told.hosts_not_known, []);
});

test("nothing an app sends or says of itself can end the page's own script or write into the page", async () => {
  const { env } = await innThatSignsIn();
  const hostile = "</script><script>alert(1)</script><!-- &amp;";
  publish(ELSEWHERE, { client_name: hostile, redirect_uris: [ITS_CALLBACK] });
  const { status, page, told } = await signInPageFor(env, { client_id: ELSEWHERE, redirect_uri: ITS_CALLBACK, state: hostile });
  assert.equal(status, 200);
  assert.equal(told.app.name, hostile, "the page reads the name back as it was given");
  assert.equal(page.includes("alert(1)</script>"), false);
  assert.equal(page.match(/<script\b/g).length, 2);
  assert.equal(page.match(/<\/script>/g).length, 2);
  const [, data] = page.match(/<script type="application\/json" id="told">([\s\S]*?)<\/script>/);
  assert.equal(/[<>&\u2028\u2029]/.test(data), false, "what the page is told holds no mark that ends a script, begins a tag or ends a line");

  const refused = await signInPageFor(env, { client_id: "https://nobody.example/<script>alert(2)</script>" });
  assert.equal(refused.status, 400);
  assert.equal(refused.page.includes("<script>alert(2)"), false);
});

test("an address asks to sign in at most 60 times a minute, and the inn holds at most 500 sign-ins waiting", async () => {
  const { env, directory, waiting } = await innThatSignsIn();
  const from = (ip) => signInPageFor(env, {}, { ip });
  for (let time = 0; time < 60; time++) assert.equal((await from("203.0.113.7")).status, 200);
  const over = await from("203.0.113.7");
  assert.deepEqual([over.status, over.answered.headers.get("location")], [429, null]);
  assert.match(over.told.refused, /wait a minute/);
  assert.equal((await from("203.0.113.8")).status, 200, "another address is not held back");
  assert.equal(waiting().length, 61);

  for (let more = 0; more < 439; more++) directory.openSignIn({ requestHash: "held-" + more, clientId: CLAUDE, redirectUri: CALLBACK, state: "", codeChallenge: pkce().challenge, resource: MCP });
  const full = await from("203.0.113.9");
  assert.deepEqual([full.status, full.answered.headers.get("retry-after")], [503, "30"]);
  directory.sql.exec("UPDATE oauth_requests SET expires_at = ?", Date.now() - 1);
  assert.equal((await from("203.0.113.9")).status, 200, "a sign-in that waited 15 minutes is over and makes room");
  assert.equal(waiting().length, 1);
});

test("the inn reads an app's description once for many who sign in with it, and asks nothing of an address it will not read", async () => {
  const { env } = await innThatSignsIn();
  asked.length = 0;
  await signInPageFor(env);
  await signInPageFor(env);
  await signInPageFor(env, { client_id: "http://169.254.169.254/latest/meta-data" });
  await signInPageFor(env, { client_id: "https://localhost/client.json" });
  assert.deepEqual(asked, [CLAUDE]);
});

test("the sign-in page answers a GET and nothing else, and over a directory from before sign-in it asks the app to come back shortly", async () => {
  const { env } = await innThatSignsIn();
  const address = addressToSignInAt(whatAnAppAsks());
  for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await knock(env, method, address, { body: {} })).status, 404, method);
  assert.equal((await knock(env, "OPTIONS", address, { origin: "https://elsewhere.example" })).status, 404, "no page elsewhere is told it may ask");

  class DirectoryFromBeforeSignIn extends Directory {}
  for (const method of ["isOverTheSignInLimit", "openSignIn", "approveSignIn", "denySignIn", "clientKept", "keepClient"]) DirectoryFromBeforeSignIn.prototype[method] = undefined;
  const older = await innThatSignsIn({}, { Directory: DirectoryFromBeforeSignIn });
  const { status, answered, told } = await signInPageFor(older.env);
  assert.deepEqual([status, answered.headers.get("retry-after"), answered.headers.get("location")], [503, "30", null]);
  assert.match(told.refused, /between two versions/);
  const approval = await knock(older.env, "POST", "/oauth/approve", { origin: INN, body: { request: "ab".repeat(32), deny: true } });
  assert.deepEqual([approval.status, approval.headers.get("retry-after")], [503, "30"]);
});
