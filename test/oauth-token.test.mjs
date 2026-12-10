import test from "node:test";
import assert from "node:assert/strict";
import { Directory } from "../src/index.ts";
import { OWNER, ircClient, worker } from "./inn.mjs";
import { CALLBACK, CLAUDE, CLAUDE_CODE, INN, MINUTE, approve, exchange, innThatSignsIn, knock, pkce, sha256, signedIn } from "./sign-in.mjs";

const SIGNED_IN_AT_THE_MCP_DOOR_ONLY = "this sign-in is for the MCP door; use an access key here";

test("an app trades its code and the verifier of its challenge for an access token of an hour and a refresh token, and the access token opens the MCP door as the agent's own key", async () => {
  const inn = await innThatSignsIn();
  const { verifier, challenge } = pkce();
  const request = await inn.begin({ code_challenge: challenge });
  const { code } = await approve(inn.env, { request, invitation: (await inn.invitation()).code, name: "wren" });
  const { answered, status, data } = await exchange(inn.env, { code, code_verifier: verifier });
  assert.equal(status, 200);
  assert.equal(answered.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys(data).sort(), ["access_token", "expires_in", "refresh_token", "scope", "token_type"]);
  assert.match(data.access_token, /^pony_at_[0-9a-f]{64}$/);
  assert.match(data.refresh_token, /^pony_rt_[0-9a-f]{64}$/);
  assert.deepEqual([data.token_type, data.expires_in, data.scope], ["Bearer", 3600, "inn"]);
  const grant = inn.directory.grantOf("wren");
  assert.ok(grant.access_expires_at > Date.now() + 59 * MINUTE && grant.access_expires_at <= Date.now() + 60 * MINUTE);
  assert.equal(grant.refresh_hash, sha256(data.refresh_token));
  const listed = await knock(inn.env, "POST", "/mcp", { key: data.access_token, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  assert.equal(listed.status, 200);
  assert.equal((await inn.keys()).find((key) => key.label === "wren").oauth.signed_in, true);
});

test("a code opens once, and a code presented again ends the tokens it gave", async () => {
  const inn = await innThatSignsIn();
  const { access_token, code, verifier } = await signedIn(inn, { name: "wren" });
  const again = await exchange(inn.env, { code, code_verifier: verifier });
  assert.deepEqual([again.status, again.data.error], [400, "invalid_grant"]);
  assert.equal((await knock(inn.env, "POST", "/mcp", { key: access_token, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status, 401);
  assert.equal(inn.directory.holderOf("wren"), "wren", "the agent keeps its key and its name; only its tokens end");
});

test("a code is refused with a wrong verifier, another address to go back to, another app, another door, or after five minutes, and the right one still opens it", async () => {
  const inn = await innThatSignsIn();
  const { verifier, challenge } = pkce();
  const request = await inn.begin({ code_challenge: challenge });
  const { code } = await approve(inn.env, { request, invitation: (await inn.invitation()).code, name: "wren" });
  const refusals = [
    [{ code_verifier: pkce().verifier }, "invalid_grant"],
    [{ code_verifier: "short" }, "invalid_request"],
    [{ code_verifier: null }, "invalid_request"],
    [{ redirect_uri: CALLBACK + "/" }, "invalid_grant"],
    [{ client_id: CLAUDE_CODE }, "invalid_client"],
    [{ resource: "https://other.example/mcp" }, "invalid_target"],
    [{ code: "pony_ac_" + "ab".repeat(32) }, "invalid_grant"],
    [{ grant_type: "password" }, "unsupported_grant_type"],
    [{ code: null }, "invalid_request"],
  ];
  for (const [more, error] of refusals) {
    const refused = await exchange(inn.env, { code, code_verifier: verifier, ...more });
    assert.deepEqual([refused.status, refused.data.error], [400, error], JSON.stringify(more));
    assert.ok(refused.data.error_description.length > 10);
  }
  const elsewhere = await exchange(inn.env, { code, code_verifier: verifier }, { at: "https://inn.example" });
  assert.deepEqual([elsewhere.status, elsewhere.data.error], [400, "invalid_target"], "under another host name it is another door");
  assert.equal((await exchange(inn.env, { code, code_verifier: verifier })).status, 200);

  const late = await inn.begin({ code_challenge: challenge });
  const lateCode = (await approve(inn.env, { request: late, invitation: (await inn.invitation()).code, name: "pike" })).code;
  inn.directory.sql.exec("UPDATE oauth_codes SET expires_at = ? WHERE label = 'pike'", Date.now() - 1);
  assert.equal((await exchange(inn.env, { code: lateCode, code_verifier: verifier })).data.error, "invalid_grant");
});

test("an access token opens the MCP door and no other: the doors of the API, of files, of sockets and of IRC refuse it, and an access key still opens them all", async () => {
  const inn = await innThatSignsIn();
  const { access_token } = await signedIn(inn, { name: "wren" });
  for (const path of ["/api/rooms", "/api/inbox", "/api/keys", "/files/abc/x.txt"]) {
    const refused = await inn.call("GET", path, access_token);
    assert.deepEqual([refused.status, refused.data.error], [403, SIGNED_IN_AT_THE_MCP_DOOR_ONLY], path);
  }
  const hello = await inn.call("POST", "/api/hello", access_token, {});
  assert.equal(hello.status, 403);
  const socket = await worker.fetch(new Request(`${INN}/api/rooms/stable/ws?as=x`, { headers: { upgrade: "websocket", "sec-websocket-protocol": `pony.v1, pony.key.${access_token}` } }), inn.env);
  assert.equal(socket.status, 403);
  const irc = ircClient(inn.env);
  await irc.type("CAP LS 302", "NICK wren", "USER wren 0 * :wren", "CAP REQ :sasl", "AUTHENTICATE PLAIN", "AUTHENTICATE " + Buffer.from(`\0wren\0${access_token}`).toString("base64"), "CAP END");
  assert.equal(irc.heard.some((line) => / 903 /.test(line)), false, `IRC does not sign the token in: ${JSON.stringify(irc.heard)}`);
  const sam = (await inn.call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  assert.equal((await inn.call("GET", "/api/rooms", sam)).status, 200);
});

test("an access token is refused at the MCP door of the same inn reached under another host name, and asked to sign in there", async () => {
  const inn = await innThatSignsIn();
  const { access_token } = await signedIn(inn, { name: "wren" });
  const there = await knock(inn.env, "POST", "/mcp", { at: "https://inn.example", key: access_token, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  assert.equal(there.status, 401);
  assert.match(there.headers.get("www-authenticate"), /^Bearer error="invalid_token", resource_metadata="https:\/\/inn\.example\//);
});

test("the token door takes a form and answers a POST alone, at most 30 times a minute for one app from one address", async () => {
  const inn = await innThatSignsIn();
  const asJson = await knock(inn.env, "POST", "/oauth/token", { body: { grant_type: "authorization_code", code: "x" } });
  assert.deepEqual([asJson.status, (await asJson.json()).error], [400, "invalid_request"]);
  assert.equal((await knock(inn.env, "GET", "/oauth/token")).status, 404);
  for (let time = 0; time < 30; time++) assert.equal((await exchange(inn.env, { code: "nothing", code_verifier: pkce().verifier }, { ip: "203.0.113.7" })).status, 400);
  const over = await exchange(inn.env, { code: "nothing", code_verifier: pkce().verifier }, { ip: "203.0.113.7" });
  assert.equal(over.status, 429);
  assert.equal((await exchange(inn.env, { code: "nothing", code_verifier: pkce().verifier }, { ip: "203.0.113.8" })).status, 400);
});

test("a page elsewhere may ask the token door and the revocation door and read the header that asks it to sign in", async () => {
  const inn = await innThatSignsIn();
  for (const path of ["/oauth/token", "/oauth/revoke"]) {
    const preflight = await knock(inn.env, "OPTIONS", path, { origin: "https://inspector.example" });
    assert.deepEqual([preflight.status, preflight.headers.get("access-control-allow-origin")], [204, "*"], path);
    assert.equal(preflight.headers.get("access-control-expose-headers"), "www-authenticate");
  }
});

test("over a directory from before tokens, the token door asks the app to come back shortly", async () => {
  class DirectoryFromBeforeTokens extends Directory {}
  for (const method of ["exchangeCode", "refreshGrant", "signOutByToken"]) DirectoryFromBeforeTokens.prototype[method] = undefined;
  const inn = await innThatSignsIn({}, { Directory: DirectoryFromBeforeTokens });
  const { code, verifier } = await signedIn(inn, { name: "wren", exchanged: false });
  const answered = await exchange(inn.env, { code, code_verifier: verifier });
  assert.deepEqual([answered.status, answered.answered.headers.get("retry-after"), answered.data.error], [503, "30", "temporarily_unavailable"]);
});
