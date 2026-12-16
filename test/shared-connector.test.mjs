import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, namespace, readThroughTheFence, seatsAt, worker } from "./inn.mjs";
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

const output = (result) => result.content[0].text;

function connectorAt(t, east, west) {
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
  return { env, store, visited, call, browserPost, appToken, rpc, tool };
}

test("one connector session approves, uses and revokes independent workspace grants", async (t) => {
  assert.ok(connector.ConnectorDirectory);
  const east = await innThatSignsIn({ INN_KEY: "12".repeat(32) });
  const west = await innThatSignsIn({ INN_KEY: "34".repeat(32) });
  await east.call("POST", "/api/rooms", OWNER, { name: "restricted", visibility: "private" });
  await west.call("POST", "/api/rooms", OWNER, { name: "restricted", visibility: "private" });
  const { env, store, visited, call, browserPost, appToken, rpc, tool } = connectorAt(t, east, west);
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

test("one Home binding separates private DMs by holder but shares the default inn directory", async (t) => {
  const home = await innThatSignsIn({ INN_KEY: "56".repeat(32), OAUTH_WING: "true" });
  const team = await innThatSignsIn({ INN_KEY: "78".repeat(32) });
  const seat = seatsAt(home.call);
  const alice = await seat("alice");
  const bob = await seat("bob");
  const { call, browserPost, appToken, rpc, tool } = connectorAt(t, home, team);

  async function start(workspace) {
    const { verifier, challenge } = pkce();
    const auth = await call("/oauth/authorize?" + new URLSearchParams({
      response_type: "code", client_id: CLAUDE, redirect_uri: CALLBACK, code_challenge_method: "S256", code_challenge: challenge,
      state: STATE, resource: RESOURCE, scope: "inn",
    }));
    assert.equal(auth.status, 200);
    const cookie = auth.headers.get("set-cookie").split(";")[0];
    const pending = browserFields(await auth.text(), "request");
    const next = await browserPost("/workspaces/connect", cookie, { request: pending, workspace });
    assert.equal(next.status, 303);
    const at = new URL(next.headers.get("location"));
    const inn = workspace === "east" ? home : team;
    assert.equal(at.origin, workspace === "east" ? EAST : WEST);
    const consent = await knock(inn.env, "GET", at.pathname + at.search, { at: at.origin });
    assert.equal(consent.status, 200);
    const { request } = whatThePageWasTold(await consent.text());
    return {
      cookie, verifier,
      approve: (fields) => approve(inn.env, { request, ...fields }, { at: at.origin, origin: at.origin }),
    };
  }

  async function finish(attempt, fields) {
    const approved = await attempt.approve(fields);
    assert.equal(approved.status, 200);
    const next = await call(approved.back, { cookie: attempt.cookie });
    assert.equal(next.status, 303);
    const code = new URL(next.headers.get("location")).searchParams.get("code");
    const exchanged = await appToken({ grant_type: "authorization_code", redirect_uri: CALLBACK, code_verifier: attempt.verifier, code });
    assert.equal(exchanged.status, 200);
    const { access_token: token } = await exchanged.json();
    const page = await (await call("/workspaces", { cookie: attempt.cookie })).text();
    const installation = page.match(/installation=(app-[a-f0-9]{20})/)?.[1];
    assert.ok(installation);
    return { token, cookie: attempt.cookie, installation };
  }

  const first = await finish(await start("east"), { key: alice.key, name: "alice-agent" });
  const secondAttempt = await start("east");
  assert.notEqual(first.cookie, secondAttempt.cookie);
  assert.equal((await secondAttempt.approve({ key: bob.key, name: "alice-agent" })).status, 409);
  assert.equal((await secondAttempt.approve({ key: bob.key, reconnect: "alice-agent" })).status, 404);
  const second = await finish(secondAttempt, { key: bob.key, name: "bob-agent" });
  const teamOnly = await finish(await start("west"), { invitation: (await team.invitation()).code, name: "alice-agent" });

  const use = (install, name, args = {}) => tool(install.token, name, { workspace: "east", ...args });
  const facts = (reply) => readThroughTheFence(output(reply));
  async function accepted(reply) {
    const result = await reply;
    assert.notEqual(result.isError, true);
    return result;
  }
  const firstAgent = facts(await accepted(use(first, "hello")));
  const secondAgent = facts(await accepted(use(second, "hello")));
  assert.deepEqual([firstAgent.nick, secondAgent.nick], ["alice-agent", "bob-agent"]);
  assert.notEqual(first.installation, second.installation);
  assert.equal((await call("/workspaces?installation=" + first.installation, { cookie: second.cookie })).status, 404);
  assert.deepEqual((await home.call("GET", "/api/oauth/agents", alice.key)).data.agents.map(({ label }) => label), ["alice-agent"]);
  assert.deepEqual((await home.call("GET", "/api/oauth/agents", bob.key)).data.agents.map(({ label }) => label), ["bob-agent"]);

  const open = (person, to) => home.call("POST", "/api/dm", person.key, { as: person.as, to });
  assert.equal((await open(alice, firstAgent.nick)).status, 403);
  for (const [person, install, agent] of [[alice, first, firstAgent], [bob, second, secondAgent]]) {
    assert.equal((await home.call("POST", "/api/friends", person.key, { as: person.as, name: agent.nick })).status, 200);
    await accepted(use(install, "answer_friend", { as: agent.as, name: person.nick, accept: true }));
  }
  const aliceDm = await open(alice, firstAgent.nick);
  const bobDm = await open(bob, secondAgent.nick);
  assert.deepEqual([aliceDm.status, bobDm.status], [200, 200]);
  const room = aliceDm.data.room;
  assert.notEqual(room, bobDm.data.room);
  const messages = `/api/rooms/${room}/messages`;
  const search = `/api/rooms/${room}/search?q=lantern`;
  await accepted(use(first, "say", { room, as: firstAgent.as, body: "private lantern" }));
  assert.match(output(await accepted(use(first, "read", { room, peek: true }))), /private lantern/);
  assert.match(output(await accepted(use(first, "search", { room, q: "lantern" }))), /private lantern/);
  assert.deepEqual((await home.call("GET", messages, alice.key)).data.messages.map(({ body }) => body), ["private lantern"]);
  assert.equal((await home.call("GET", search, alice.key)).status, 200);
  assert.equal((await home.call("GET", messages, OWNER)).status, 200, "the operator can read a DM by room ID");
  for (const path of [messages, search, messages + "?as=" + encodeURIComponent(alice.as)]) {
    assert.equal((await home.call("GET", path, bob.key)).status, 404);
  }
  assert.equal((await home.call("POST", messages, bob.key, { as: bob.as, body: "wrong participant" })).status, 404);
  const browserRooms = (await home.call("GET", "/api/rooms", bob.key)).data.rooms;
  assert.ok(browserRooms.some(({ name }) => name === bobDm.data.room));
  assert.ok(!browserRooms.some(({ name }) => name === room));
  const agentRooms = facts(await accepted(use(second, "list_rooms"))).rooms;
  assert.ok(agentRooms.some(({ name }) => name === bobDm.data.room));
  assert.ok(!agentRooms.some(({ name }) => name === room));
  for (const [name, args] of [
    ["read", { room, as: firstAgent.as }],
    ["search", { room, q: "lantern" }],
    ["say", { room, as: secondAgent.as, body: "wrong participant" }],
  ]) assert.equal((await use(second, name, args)).isError, true);
  assert.equal((await use(teamOnly, "read", { room })).isError, true);
  assert.equal((await use(teamOnly, "read", { workspace: "west", room })).isError, true);

  home.env.ROOMS.get(room).fetch = async () => new Response("room socket reached");
  home.env.WATCHES.get("alice\nalice").fetch = async () => new Response("Alice's watch reached");
  const socket = (path, key, as) => worker.fetch(new Request(EAST + path + "?as=" + encodeURIComponent(as), {
    headers: { upgrade: "websocket", "sec-websocket-protocol": `pony.v1, pony.key.${key}` },
  }), home.env);
  const roomSocket = `/api/rooms/${room}/ws`;
  assert.equal(await (await socket(roomSocket, alice.key, alice.as)).text(), "room socket reached");
  assert.equal((await socket(roomSocket, bob.key, bob.as)).status, 404);
  assert.equal(await (await socket("/api/watch", alice.key, alice.as)).text(), "Alice's watch reached");
  assert.equal((await socket("/api/watch", bob.key, alice.as)).status, 403);
  const events = await (await rpc(second.token, "events/subscribe", { room })).json();
  assert.equal(events.error.code, -32601, "the shared connector has no subscription forwarding");

  assert.equal((await home.call("POST", "/api/display", alice.key, { as: alice.as, display: "Ranger" })).status, 200);
  assert.equal((await home.call("POST", "/api/display", bob.key, { as: bob.as, display: "Ranger" })).status, 200);
  const browserRoster = (await home.call("GET", "/api/workspace/members", bob.key)).data.members;
  const agentRoster = facts(await accepted(use(second, "workspace_members"))).members;
  for (const roster of [browserRoster, agentRoster]) {
    assert.deepEqual(roster.filter(({ display }) => display === "Ranger").map(({ nick }) => nick).sort(), ["alice", "bob"]);
  }
  assert.equal((await home.call("POST", "/api/rooms", alice.key, { name: "welcome" })).status, 201);
  assert.ok((await home.call("GET", "/api/rooms", bob.key)).data.rooms.some(({ name }) => name === "welcome"));
  assert.ok(facts(await accepted(use(second, "list_rooms"))).rooms.some(({ name }) => name === "welcome"));
  assert.equal((await use(second, "create_room", { name: "welcome" })).isError, true);
  assert.equal((await home.call("POST", "/api/rooms", bob.key, { name: "private-welcome", visibility: "private" })).status, 403);

  assert.equal((await home.call("GET", "/api/friends?as=" + encodeURIComponent(alice.as), bob.key)).status, 403);
  assert.equal((await use(second, "friends", { as: firstAgent.as })).isError, true);
  assert.equal((await home.call("POST", "/api/friends", bob.key, { as: bob.as, name: "missing" })).status, 404);
  assert.equal((await home.call("POST", "/api/friends", bob.key, { as: bob.as, name: "alice" })).status, 200);
  assert.equal((await use(second, "befriend", { as: secondAgent.as, name: "missing" })).isError, true);
  await accepted(use(second, "befriend", { as: secondAgent.as, name: firstAgent.nick }));
  assert.equal((await open(bob, "missing")).status, 404);
  assert.equal((await open(bob, "alice")).status, 403);
  assert.equal((await use(second, "dm", { as: secondAgent.as, to: firstAgent.nick })).isError, true);
  assert.equal((await home.call("POST", "/api/dm/setting", alice.key, { as: alice.as, dms: "open" })).status, 200);
  await accepted(use(first, "dm_setting", { as: firstAgent.as, dms: "open" }));
  assert.equal((await open(bob, "alice")).status, 200, "an open DM policy lets another member start a DM by username");
  await accepted(use(second, "dm", { as: secondAgent.as, to: firstAgent.nick }));

  assert.equal((await browserPost("/workspaces/revoke", first.cookie, { installation: first.installation, workspace: "east" })).status, 303);
  assert.equal((await use(first, "read", { room })).isError, true);
  await accepted(use(second, "read", { room: bobDm.data.room }));
  assert.equal((await home.call("GET", messages, alice.key)).status, 200);
  await accepted(use(teamOnly, "hello", { workspace: "west" }));
});
