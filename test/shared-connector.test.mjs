import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, namespace, worker } from "./inn.mjs";
import { CALLBACK, CLAUDE, approve, innThatSignsIn, knock, pkce, whatThePageWasTold } from "./sign-in.mjs";
import * as connector from "../connector/src/index.ts";

const APP = "https://app.prancingpony.chat";
const EAST = "https://east.pony.test";
const WEST = "https://west.pony.test";
const DOCUMENT = "https://raw.githubusercontent.com/fellowship-dev/prancing-pony/main/.github/connector-client.json";
const REDIRECT = APP + "/workspaces/callback";
const RESOURCE = APP + "/mcp";
const STATE = "client-state";
const rpcBody = (method, params = {}, id = 7) => ({ jsonrpc: "2.0", id, method, params });

function browserFields(page, name) {
  return page.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];
}

test("one connector session approves, uses and revokes independent workspace grants", async (t) => {
  assert.ok(connector.ConnectorDirectory);
  const east = await innThatSignsIn({ INN_KEY: "12".repeat(32) });
  const west = await innThatSignsIn({ INN_KEY: "34".repeat(32) });
  await east.call("POST", "/api/rooms", OWNER, { name: "restricted", visibility: "private" });
  await west.call("POST", "/api/rooms", OWNER, { name: "restricted", visibility: "private" });
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (address, options) => String(address) === DOCUMENT
    ? Response.json({ client_id: DOCUMENT, client_name: "Shared Pony", redirect_uris: [REDIRECT] })
    : fetch(address, options));

  const visited = [];
  const bound = (inn, origin) => ({
    async fetch(request) {
      assert.equal(new URL(request.url).origin, origin);
      assert.equal(request.redirect, "manual");
      visited.push({ origin, path: new URL(request.url).pathname, auth: request.headers.get("authorization") });
      return worker.fetch(request, inn.env);
    },
  });
  const env = {
    CONNECTOR_ORIGIN: APP, INN_NAME: "The Prancing Pony",
    CONNECTOR_WORKSPACES: { east: { name: "East", origin: EAST, binding: "INN_EAST" }, west: { name: "West", origin: WEST, binding: "INN_WEST" } },
    INN_EAST: bound(east, EAST), INN_WEST: bound(west, WEST),
  };
  env.DIRECTORY = namespace(connector.ConnectorDirectory, env);
  const store = env.DIRECTORY.get("directory");
  const call = (target, { method = "GET", cookie, origin, token, body } = {}) => connector.default.fetch(new Request(new URL(target, APP), {
    method, headers: {
      ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}), ...(token ? { authorization: "Bearer " + token } : {}),
      ...(body && !(body instanceof URLSearchParams) ? { "content-type": "application/json" } : {}),
    }, body: !body || body instanceof URLSearchParams ? body : JSON.stringify(body),
  }), env);

  function browserPost(path, cookie, fields, origin = APP) {
    return call(path, { method: "POST", cookie, origin, body: new URLSearchParams(fields) });
  }
  function appToken(form, resource = RESOURCE) {
    return call("/oauth/token", { method: "POST", body: new URLSearchParams({ client_id: CLAUDE, resource, ...form }) });
  }
  function rpc(token, method, params = {}) {
    return call("/mcp", { method: "POST", token, body: rpcBody(method, params) });
  }
  async function tool(token, name, args = {}) {
    const answer = await rpc(token, "tools/call", { name, arguments: args });
    assert.equal(answer.status, 200);
    return (await answer.json()).result;
  }
  const output = (result) => result.content[0].text;
  const installationRequest = pkce();
  const metadata = await (await call("/.well-known/oauth-protected-resource/mcp")).json();
  assert.deepEqual([metadata.resource, metadata.authorization_servers, metadata.scopes_supported], [RESOURCE, [APP], ["inn"]]);
  assert.match((await rpc("", "initialize")).headers.get("www-authenticate"), /scope="inn"/);
  assert.equal((await call("https://other.example/mcp")).status, 404);
  assert.equal((await call("/oauth/approve", { method: "POST", origin: APP, body: {} })).status, 404);
  const auth = await call("/oauth/authorize?" + new URLSearchParams({
    response_type: "code", client_id: CLAUDE, redirect_uri: CALLBACK, code_challenge_method: "S256", code_challenge: installationRequest.challenge,
    state: STATE, resource: RESOURCE, scope: "inn",
  }));
  assert.equal(auth.status, 200);
  const cookie = auth.headers.get("set-cookie").split(";")[0];
  assert.match(auth.headers.get("set-cookie"), /Secure; HttpOnly; SameSite=Lax/);
  const initial = browserFields(await auth.text(), "request");
  assert.ok(initial);
  assert.equal((await browserPost("/workspaces/connect", cookie, { request: initial, workspace: "east" }, EAST)).status, 403);
  assert.equal((await browserPost("/workspaces/connect", "__Host-pony-connector=" + "8".repeat(64), { request: initial, workspace: "east" })).status, 400);

  async function approveAt(inn, origin, start, name) {
    assert.equal(start.status, 303);
    const onward = new URL(start.headers.get("location"));
    assert.equal(onward.origin, origin);
    const signIn = await knock(inn.env, "GET", onward.pathname + onward.search, { at: origin });
    assert.equal(signIn.status, 200);
    const { request } = whatThePageWasTold(await signIn.text());
    const granted = await approve(inn.env, { request, invitation: (await inn.invitation()).code, name }, { at: origin, origin });
    assert.equal(granted.status, 200);
    return granted.back;
  }

  const eastBack = await approveAt(east, EAST, await browserPost("/workspaces/connect", cookie, { request: initial, workspace: "east" }), "east-agent");
  const wrongIssuer = new URL(eastBack);
  wrongIssuer.searchParams.set("iss", WEST);
  assert.equal((await call(wrongIssuer, { cookie })).status, 400);
  assert.equal((await call(eastBack, { cookie: "__Host-pony-connector=" + "4".repeat(64) })).status, 400);
  const backToClient = new URL((await call(eastBack, { cookie })).headers.get("location"));
  assert.equal(backToClient.origin, new URL(CALLBACK).origin);
  assert.equal(backToClient.searchParams.get("iss"), APP);
  assert.equal(backToClient.searchParams.get("state"), STATE);
  assert.equal((await call(eastBack, { cookie })).status, 400);
  const exchange = {
    grant_type: "authorization_code", redirect_uri: CALLBACK, code_verifier: installationRequest.verifier, code: backToClient.searchParams.get("code"),
  };
  assert.equal((await appToken(exchange, EAST + "/mcp")).status, 400);
  const firstApp = await (await appToken(exchange)).json();
  let appTokenValue = firstApp.access_token;
  assert.equal(firstApp.scope, "inn");

  const listed = () => tool(appTokenValue, "list_workspaces").then(output).then(JSON.parse);
  assert.deepEqual((await listed()).workspaces, [{ id: "east", name: "East", nick: "east-agent" }]);
  assert.equal((await tool(appTokenValue, "hello", { workspace: "west" })).isError, true);
  assert.equal((await tool(appTokenValue, "hello", { workspace: "https://unbound.example" })).isError, true);
  assert.equal((await rpc(appTokenValue, "events/subscribe")).status, 200);
  const inits = await (await rpc(appTokenValue, "initialize", { protocolVersion: "2025-06-18" })).json();
  assert.deepEqual(inits.result.capabilities, { tools: {} });
  assert.equal((await knock(east.env, "POST", "/mcp", { at: EAST, key: appTokenValue, body: rpcBody("initialize") })).status, 401);

  const accountPage = await (await call("/workspaces", { cookie })).text();
  const installation = accountPage.match(/installation=(app-[a-f0-9]{20})/)?.[1];
  assert.ok(installation);
  assert.equal((await call("/workspaces?installation=" + installation)).status, 404);
  const supersededWest = await approveAt(west, WEST, await browserPost("/workspaces/connect", cookie, { installation, workspace: "west" }), "late-agent");
  const westBack = await approveAt(west, WEST, await browserPost("/workspaces/connect", cookie, { installation, workspace: "west" }), "west-agent");
  assert.equal((await call(westBack, { cookie })).status, 303);
  assert.deepEqual((await listed()).workspaces, [{ id: "east", name: "East", nick: "east-agent" }, { id: "west", name: "West", nick: "west-agent" }]);

  let eastAccess = visited.filter((entry) => entry.origin === EAST && entry.auth).at(-1).auth.slice(7);
  const westAccess = visited.filter((entry) => entry.origin === WEST && entry.auth).at(-1).auth.slice(7);
  assert.notEqual(eastAccess, westAccess);
  assert.equal((await rpc(eastAccess, "initialize")).status, 401);
  assert.equal((await knock(west.env, "POST", "/mcp", { at: WEST, key: eastAccess, body: rpcBody("initialize") })).status, 401);

  const names = await Promise.all(["east", "west"].map(async (workspace) => {
    const hello = await tool(appTokenValue, "hello", { workspace });
    assert.deepEqual(hello._meta, { workspace, nick: workspace + "-agent" });
    return JSON.parse(output(hello));
  }));
  assert.deepEqual(names.map(({ nick }) => nick), ["east-agent", "west-agent"]);
  await Promise.all(["east", "west"].map(async (workspace, index) => {
    const changed = await tool(appTokenValue, "say", { workspace, room: "stable", as: names[index].as, body: workspace + " marker" });
    assert.equal(changed.isError, undefined);
    assert.equal((await tool(appTokenValue, "read", { workspace, room: "restricted" })).isError, true);
  }));
  const [eastLines, westLines] = await Promise.all(["east", "west"].map((workspace) => tool(appTokenValue, "read", { workspace, room: "stable", peek: true }).then(output)));
  assert.match(eastLines, /east marker/);
  assert.doesNotMatch(eastLines, /west marker/);
  assert.match(westLines, /west marker/);
  assert.doesNotMatch(westLines, /east marker/);

  store.sql.exec("UPDATE connector_links SET expires = 0 WHERE workspace = 'east'");
  await tool(appTokenValue, "hello", { workspace: "east" });
  const newAccess = visited.filter((entry) => entry.origin === EAST && entry.auth).at(-1).auth.slice(7);
  assert.notEqual(eastAccess, newAccess);
  eastAccess = newAccess;
  const refreshed = await (await appToken({ grant_type: "refresh_token", refresh_token: firstApp.refresh_token })).json();
  assert.equal((await rpc(appTokenValue, "ping")).status, 401);
  appTokenValue = refreshed.access_token;
  env.DIRECTORY.wakesAs(connector.ConnectorDirectory);
  assert.equal((await listed()).workspaces.length, 2);

  assert.equal((await browserPost("/workspaces/revoke", cookie, { installation, workspace: "east" })).status, 303);
  assert.equal((await tool(appTokenValue, "read", { workspace: "east", room: "stable" })).isError, true);
  assert.deepEqual((await listed()).workspaces.map(({ id }) => id), ["west"]);
  assert.equal((await knock(east.env, "POST", "/mcp", { at: EAST, key: eastAccess, body: rpcBody("initialize") })).status, 401);
  assert.equal((await knock(east.env, "POST", "/mcp", { at: EAST, key: OWNER, body: rpcBody("initialize") })).status, 200);
  assert.match(output(await tool(appTokenValue, "read", { workspace: "west", room: "stable", peek: true })), /west marker/);
  assert.equal((await browserPost("/workspaces/revoke", cookie, { installation, workspace: "west" })).status, 303);
  assert.equal((await call(supersededWest, { cookie })).status, 400);
  assert.deepEqual((await listed()).workspaces, []);
  assert.ok(visited.every(({ auth }) => !auth || ![firstApp.access_token, refreshed.access_token].some((value) => auth.includes(value))));
});
