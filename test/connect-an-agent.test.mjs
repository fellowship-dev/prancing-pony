import test from "node:test";
import assert from "node:assert/strict";
import { OWNER } from "./inn.mjs";
import { CLAUDE, approve, exchange, innThatSignsIn, knock, pkce, refresh } from "./sign-in.mjs";
import * as page from "../web/src/api.ts";

const EAST = "https://east.pony.test";
const WEST = "https://west.pony.test";
const APP = "https://app.prancingpony.chat";
const DISCOVERY = "/.well-known/oauth-protected-resource/mcp";

test("the workspace shares only its own advertised MCP address without sending a key or following redirects", async (t) => {
  const metadata = { resource: EAST + "/mcp", authorization_servers: [EAST], scopes_supported: ["inn"] };
  let answer = Response.json(metadata);
  const fetch = t.mock.method(globalThis, "fetch", async () => answer);
  assert.equal(typeof page.agentConnectorAt, "function");
  assert.equal(await page.agentConnectorAt(EAST), EAST + "/mcp");
  const [[address, options]] = fetch.mock.calls.map((call) => call.arguments);
  assert.equal(address, EAST + DISCOVERY);
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
  assert.equal(options.headers, undefined);
  for (const changed of [
    null,
    { ...metadata, resource: WEST + "/mcp" },
    { ...metadata, authorization_servers: [WEST] },
    { ...metadata, authorization_servers: [EAST, WEST] },
    { ...metadata, scopes_supported: ["other"] },
  ]) {
    answer = Response.json(changed);
    assert.equal(await page.agentConnectorAt(EAST), null);
  }
  answer = new Response("not found", { status: 404 });
  assert.equal(await page.agentConnectorAt(EAST), null);
  answer = new Response("<html>inn page</html>");
  assert.equal(await page.agentConnectorAt(EAST), null);
});

async function granted(inn, at, name) {
  const resource = at + "/mcp";
  const { verifier, challenge } = pkce();
  const request = await inn.begin({ code_challenge: challenge, resource }, { at });
  const accepted = await approve(inn.env, { request, invitation: (await inn.invitation()).code, name }, { at, origin: at });
  assert.equal(accepted.status, 200);
  const exchanged = await exchange(inn.env, { code: accepted.code, code_verifier: verifier, resource }, { at });
  assert.equal(exchanged.status, 200);
  assert.equal(exchanged.data.scope, "inn");
  return exchanged.data;
}

const call = (inn, at, key, name, args = {}) => knock(inn.env, "POST", "/mcp", {
  at, key, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
});

async function textOf(answer) {
  assert.equal(answer.status, 200);
  const result = (await answer.json()).result;
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  return result.content[0].text;
}

test("two direct connectors retain distinct identity, room history, audience, and revocation", async () => {
  const east = await innThatSignsIn({ INN_KEY: "12".repeat(32) });
  const west = await innThatSignsIn({ INN_KEY: "34".repeat(32) });
  const [eastGrant, westGrant] = await Promise.all([granted(east, EAST, "east-agent"), granted(west, WEST, "west-agent")]);
  const e = eastGrant.access_token, w = westGrant.access_token;
  const [eastHello, westHello] = await Promise.all([
    call(east, EAST, e, "hello").then(textOf).then(JSON.parse),
    call(west, WEST, w, "hello").then(textOf).then(JSON.parse),
  ]);
  assert.deepEqual([eastHello.nick, westHello.nick], ["east-agent", "west-agent"]);

  await Promise.all([
    call(east, EAST, e, "say", { room: "stable", as: eastHello.as, body: "east marker" }).then(textOf),
    call(west, WEST, w, "say", { room: "stable", as: westHello.as, body: "west marker" }).then(textOf),
  ]);
  const [eastRead, westRead] = await Promise.all([
    call(east, EAST, e, "read", { room: "stable", peek: true }).then(textOf),
    call(west, WEST, w, "read", { room: "stable", peek: true }).then(textOf),
  ]);
  assert.match(eastRead, /east marker/);
  assert.doesNotMatch(eastRead, /west marker/);
  assert.match(westRead, /west marker/);
  assert.doesNotMatch(westRead, /east marker/);

  assert.equal((await call(east, EAST, w, "hello")).status, 401);
  assert.equal((await call(west, WEST, e, "hello")).status, 401);
  assert.equal((await call(east, APP, e, "hello")).status, 401, "even against the issuing directory, an unrelated resource refuses the token");
  assert.equal((await knock(east.env, "GET", "/api/rooms", { at: EAST, key: e })).status, 403);

  const ended = await knock(east.env, "POST", "/oauth/revoke", { at: EAST, form: { token: eastGrant.refresh_token, client_id: CLAUDE } });
  assert.equal(ended.status, 200);
  assert.equal((await call(east, EAST, e, "hello")).status, 401);
  assert.equal((await refresh(east.env, { resource: EAST + "/mcp", refresh_token: eastGrant.refresh_token }, { at: EAST })).data.error, "invalid_grant");

  const renewed = await refresh(west.env, { resource: WEST + "/mcp", refresh_token: westGrant.refresh_token }, { at: WEST });
  assert.equal(renewed.status, 200);
  const westAgain = JSON.parse(await textOf(await call(west, WEST, renewed.data.access_token, "hello")));
  assert.equal(westAgain.nick, westHello.nick);
  assert.equal((await call(east, EAST, OWNER, "list_rooms")).status, 200, "direct key-based MCP still works");
});
