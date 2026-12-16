import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, namespace, readThroughTheFence, seatsAt, settle, worker } from "./inn.mjs";
import { CALLBACK, CLAUDE, approve, innThatSignsIn, knock, pkce, whatThePageWasTold } from "./sign-in.mjs";
import { homeIngress } from "./home-ingress.mjs";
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
  let homeTools;
  const bound = (inn, origin) => ({
    async fetch(request) {
      assert.equal(new URL(request.url).origin, origin);
      assert.equal(request.redirect, "manual");
      visited.push({ origin, path: new URL(request.url).pathname, auth: request.headers.get("authorization") });
      if (homeTools && origin === EAST && new URL(request.url).pathname === "/mcp") return homeTools(request);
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
  const call = (target, { method = "GET", cookie, origin, token, body, trustedNetwork } = {}) => connector.default.fetch(new Request(new URL(target, APP), {
    method, headers: {
      ...(trustedNetwork ? { "cf-connecting-ip": trustedNetwork } : {}),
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
  return { env, store, visited, call, browserPost, appToken, rpc, tool, bindHome: (fetch) => { homeTools = fetch; } };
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

function sharedApproval(home, team, { call, browserPost, appToken }) {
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
    const { access_token: token, refresh_token: refresh } = await exchanged.json();
    const page = await (await call("/workspaces", { cookie: attempt.cookie })).text();
    const installation = page.match(/installation=(app-[a-f0-9]{20})/)?.[1];
    assert.ok(installation);
    return { token, refresh, cookie: attempt.cookie, installation };
  }

  return { start, finish };
}

test("one Home binding separates private DMs by holder but shares the default inn directory", async (t) => {
  const home = await innThatSignsIn({ INN_KEY: "56".repeat(32), OAUTH_WING: "true" });
  const team = await innThatSignsIn({ INN_KEY: "78".repeat(32) });
  const seat = seatsAt(home.call);
  const alice = await seat("alice");
  const bob = await seat("bob");
  const { call, browserPost, appToken, rpc, tool } = connectorAt(t, home, team);

  const { start, finish } = sharedApproval(home, team, { call, browserPost, appToken });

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

test("Home scopes browser sessions and separate connector installations to their account", async (t) => {
  const home = await innThatSignsIn({ INN_KEY: "91".repeat(32), OAUTH_WING: "true" });
  const team = await innThatSignsIn({ INN_KEY: "92".repeat(32) });
  const seat = seatsAt(home.call);
  const alice = { ...await seat("alice"), holder: "alice" };
  const bob = { ...await seat("bob"), holder: "bob" };
  const connectorFixture = connectorAt(t, home, team);
  const { bindHome, store, tool, rpc, browserPost } = connectorFixture;
  const { start, finish } = sharedApproval(home, team, connectorFixture);
  const first = await finish(await start("east"), { key: alice.key, name: "first-agent" });
  const second = await finish(await start("east"), { key: alice.key, name: "second-agent" });
  const other = await finish(await start("east"), { key: bob.key, name: "other-agent" });
  const teamOnly = await finish(await start("west"), { invitation: (await team.invitation()).code, name: "first-agent" });
  assert.equal(new Set([first, second, other, teamOnly].map(({ installation }) => installation)).size, 4);

  const use = (install, name, args = {}) => tool(install.token, name, { workspace: "east", ...args });
  const facts = (reply) => readThroughTheFence(output(reply));
  const approveMaps = async (install) => {
    const identity = facts(await use(install, "hello"));
    const { access: key } = store.sql.exec(
      "SELECT access FROM connector_links WHERE installation = ? AND workspace = 'east'", install.installation,
    ).one();
    return { ...identity, key, holder: identity.nick, installation: install.installation };
  };
  const a1 = await approveMaps(first);
  const a2 = await approveMaps(second);
  const b1 = await approveMaps(other);
  const accounts = new Map([
    ["account-a", { person: alice, agents: [a1, a2] }],
    ["account-b", { person: bob, agents: [b1] }],
  ]);
  const sessions = new Map([["1".repeat(32), "account-a"], ["2".repeat(32), "account-b"]]);
  const installations = new Map([[a1, "account-a"], [a2, "account-a"], [b1, "account-b"]]
    .map(([agent, account]) => [agent.installation, { account, holder: agent.holder }]));
  const bearers = new Map([a1, a2, b1].map((agent) => ["Bearer " + agent.key, agent.installation]));
  const ingress = homeIngress({ browserOrigin: APP, serviceOrigin: EAST, inn: home, accounts, sessions, installations, bearers });
  bindHome(ingress.connector);

  function browser(who, path, body, { origin = APP, headers = {}, socket = false } = {}) {
    return ingress.browser(new Request(new URL(path, APP), {
      method: body ? "POST" : "GET",
      headers: {
        ...(who ? { cookie: "home_session=" + who.repeat(32) } : {}),
        origin,
        ...(socket ? { upgrade: "websocket", "sec-websocket-protocol": "pony.v1" } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    }));
  }

  const roster = "/api/workspace/members";
  const namesOf = ({ members }) => members.map(({ nick }) => nick).sort();
  assert.deepEqual(namesOf(await (await browser("1", roster)).json()), ["alice", "first-agent", "second-agent"]);
  assert.deepEqual(namesOf(await (await browser("2", roster)).json()), ["bob", "other-agent"]);
  assert.deepEqual(namesOf(facts(await use(first, "workspace_members"))), ["alice", "first-agent", "second-agent"]);
  assert.deepEqual(namesOf(facts(await use(other, "workspace_members"))), ["bob", "other-agent"]);

  for (const name of ["alice", "first-agent", "absent"]) {
    const reply = await browser("2", "/api/friends", { name });
    assert.equal(reply.status, 404);
    assert.deepEqual(await reply.json(), { error: "not found" });
    assert.equal((await browser("2", "/api/dm", { names: [b1.nick, name] })).status, 404);
    assert.equal((await use(other, "answer_friend", { name, accept: true })).isError, true);
  }
  for (const [agent, install] of [[a1, first], [a2, second]]) {
    assert.equal((await browser("1", "/api/friends", { name: agent.nick })).status, 200);
    assert.equal((await use(install, "answer_friend", { name: alice.nick, accept: true })).isError, undefined);
  }

  const opened = await browser("1", "/api/dm", { names: [a1.nick, a2.nick] });
  assert.equal(opened.status, 200);
  const { room, names } = await opened.json();
  assert.deepEqual([...names].sort(), ["alice", "first-agent", "second-agent"]);
  assert.equal((await (await browser("1", "/api/dm", { names: [a2.nick, a1.nick] })).json()).room, room);
  const lists = async (who) => (await (await browser(who, "/api/rooms")).json()).rooms.map(({ name }) => name);
  assert.deepEqual(await lists("1"), [room]);
  assert.deepEqual(await lists("2"), []);
  assert.deepEqual(facts(await use(second, "list_rooms")).rooms.map(({ name }) => name), [room]);
  assert.deepEqual(facts(await use(other, "list_rooms")).rooms, []);

  const path = "/api/rooms/" + room;
  const messages = path + "/messages";
  const inbox = "/api/inbox?peek=1";
  const search = path + "/search?q=lantern";
  const roomSocket = path + "/ws";
  assert.equal((await use(first, "say", { room, body: "Try the paper lantern." })).isError, undefined);
  assert.match(output(await use(second, "inbox", { peek: true })), /paper lantern/);
  assert.match(output(await use(second, "read", { room, peek: true })), /paper lantern/);
  assert.match(output(await use(second, "search", { room, q: "lantern" })), /paper lantern/);
  const [proposal] = (await (await browser("1", messages)).json()).messages;
  assert.equal((await use(second, "say", { room, re: proposal.seq, body: "The paper lantern fits." })).isError, undefined);
  assert.deepEqual((await (await browser("1", messages)).json()).messages.map(({ nick, body }) => [nick, body]), [
    [a1.nick, "Try the paper lantern."], [a2.nick, "The paper lantern fits."],
  ]);
  assert.match(JSON.stringify(await (await browser("1", search)).json()), /paper lantern/);
  assert.match(JSON.stringify(await (await browser("1", inbox)).json()), /paper lantern/);
  assert.doesNotMatch(JSON.stringify(await (await browser("2", inbox)).json()), /paper lantern|first-agent/);
  assert.doesNotMatch(output(await use(other, "inbox", { peek: true })), /paper lantern|first-agent/);
  for (const p of [messages, search, roomSocket]) {
    assert.equal((await browser("2", p, undefined, { socket: p === roomSocket })).status, 404);
  }
  assert.equal((await browser("2", messages, { body: "wrong participant" })).status, 404);
  assert.equal((await browser("2", inbox + "&as=" + encodeURIComponent(alice.as))).status, 404);
  assert.equal((await browser("2", "/api/watch?name=alice", undefined, { socket: true })).status, 404);
  for (const [name, args] of [
    ["read", { room }], ["search", { room, q: "lantern" }], ["say", { room, body: "out" }], ["inbox", { as: a1.as }],
  ]) assert.equal((await use(other, name, args)).isError, true);
  assert.equal((await use(teamOnly, "read", { room })).isError, true);
  assert.equal((await use(teamOnly, "read", { workspace: "west", room })).isError, true);
  assert.equal((await use(first, "read", { room: "stable" })).isError, true);
  assert.equal((await use(first, "create_room", { name: "public" })).isError, true);
  assert.equal((await browser("1", "/api/rooms", { name: "public" })).status, 404);
  assert.equal((await browser("1", "/api/workspace/members/")).status, 404);
  assert.equal((await browser("1", messages, { body: "cross-origin" }, { origin: WEST })).status, 404);
  assert.equal((await browser("2", messages, undefined, {
    headers: { authorization: "Bearer " + alice.key, "x-home-account": "account-a", "x-pony-holder": alice.holder },
  })).status, 404);
  assert.equal((await browser(null, messages, undefined, { headers: { authorization: "Bearer " + alice.key } })).status, 401);
  assert.equal((await browser("1", EAST + messages)).status, 404);
  assert.equal((await browser("1", "/mcp", rpcBody("initialize"))).status, 404);
  assert.equal((await ingress.connector(new Request(EAST + "/mcp", {
    method: "POST", headers: { authorization: "Bearer " + first.token, "x-home-account": "account-a" },
    body: JSON.stringify(rpcBody("initialize")),
  }))).status, 401);
  const serviceCall = (key) => ingress.connector(new Request(EAST + "/mcp", {
    method: "POST", headers: { authorization: "Bearer " + key },
    body: JSON.stringify(rpcBody("tools/call", { name: "read", arguments: { room } })),
  }));
  installations.set(first.installation, { account: "account-b", holder: a1.holder });
  assert.equal((await serviceCall(a1.key)).status, 401);
  installations.set(first.installation, { account: "account-a", holder: a1.holder });
  assert.match(output((await (await serviceCall(a1.key)).json()).result), /paper lantern/);
  assert.equal((await knock(team.env, "GET", messages, { at: WEST, key: alice.key })).status, 401);
  assert.equal((await knock(home.env, "POST", "/mcp", { at: EAST, key: a1.key, body: rpcBody("initialize") })).status, 200,
    "the bare inn worker is a private dependency, not a safe public Home ingress");
  assert.equal((await (await rpc(first.token, "events/subscribe", { room })).json()).error.code, -32601);

  // Exercise the real room and name-watch handlers with the Node harness holding
  // the two WebSocket endpoints. OAuth tokens cannot open these legacy sockets.
  const PlainResponse = globalThis.Response;
  const savedPair = globalThis.WebSocketPair;
  t.after(() => { globalThis.Response = PlainResponse; globalThis.WebSocketPair = savedPair; });
  globalThis.Response = class extends PlainResponse {
    constructor(body, options = {}) {
      if (options.status !== 101) return new PlainResponse(body, options);
      super(null, { headers: options.headers });
      Object.defineProperty(this, "status", { value: 101 });
      this.webSocket = options.webSocket;
    }
  };
  globalThis.WebSocketPair = function () {
    const client = { heard: [], closed: null };
    return [client, {
      send: (text) => client.heard.push(JSON.parse(text)),
      close: (code) => { client.closed = code; },
      serializeAttachment(value) { this.kept = structuredClone(value); },
      deserializeAttachment() { return structuredClone(this.kept); },
    }];
  };
  const opening = await browser("1", roomSocket, undefined, { socket: true });
  const watch = await browser("1", "/api/watch", undefined, { socket: true });
  const bobWatch = await browser("2", "/api/watch", undefined, { socket: true });
  assert.deepEqual([opening.status, watch.status, bobWatch.status], [101, 101, 101]);
  assert.equal((await worker.fetch(new Request(EAST + roomSocket, {
    headers: { upgrade: "websocket", "sec-websocket-protocol": "pony.v1, pony.key." + a1.key },
  }), home.env)).status, 403);
  assert.equal((await browserPost("/workspaces/revoke", first.cookie, { installation: first.installation, workspace: "east" })).status, 303);
  assert.equal((await use(first, "read", { room })).isError, true);
  assert.equal((await use(first, "inbox", { peek: true })).isError, true);
  assert.equal((await serviceCall(a1.key)).status, 401, "a retained synthetic mapping cannot revive the revoked grant");
  assert.equal((await knock(home.env, "POST", "/mcp", { at: EAST, key: a1.key, body: rpcBody("initialize") })).status, 401);
  assert.deepEqual(namesOf(await (await browser("1", roster)).json()), ["alice", "second-agent"]);
  assert.equal((await use(second, "say", { room, body: "The second grant still works." })).isError, undefined);
  await settle();
  for (const socket of [opening, watch]) {
    assert.ok(socket.webSocket.heard.some(({ message }) => message?.body === "The second grant still works."));
  }
  assert.deepEqual(bobWatch.webSocket.heard, []);

  // The browser holder key is the credential that the existing room stores.
  // Revocation is observed at the next frame, without opening a new socket.
  const keptRoom = home.env.ROOMS.get(room);
  const keptSocket = keptRoom.ctx.getWebSockets()[0];
  assert.equal((await home.call("POST", "/api/keys/revoke", OWNER, { label: alice.holder })).status, 200);
  await keptRoom.webSocketMessage(keptSocket, JSON.stringify({ body: "revoked browser write" }));
  assert.equal(opening.webSocket.closed, 1008);
  const frames = opening.webSocket.heard.length;
  await keptRoom.tellEveryoneHere({ type: "message", message: { body: "revoked browser delivery" } });
  assert.equal(opening.webSocket.heard.length, frames);
  assert.equal((await browser("1", messages)).status, 401);
});

test("Home conversation handler scopes owned agents, group admission and discovery", async (t) => {
  const { runHomeConversation } = await import("../src/chat/home.ts");
  const { sha256 } = await import("../src/records.ts");
  const home = await innThatSignsIn({ INN_KEY: "93".repeat(32), OAUTH_WING: "true", OPEN_DOOR: "true" });
  const team = await innThatSignsIn({ INN_KEY: "94".repeat(32) });
  const seat = seatsAt(home.call);
  const alice = await seat("alice");
  const bob = await seat("bob");
  const fixture = connectorAt(t, home, team);
  const { start, finish } = sharedApproval(home, team, fixture);
  const approvals = new Map();
  const agent = async (owner, nick) => {
    const app = await finish(await start("east"), { key: owner.key, name: nick });
    approvals.set(app.installation, app);
    const identity = readThroughTheFence(output(await fixture.tool(app.token, "hello", { workspace: "east" })));
    const { access } = fixture.store.sql.exec(
      "SELECT access FROM connector_links WHERE installation = ? AND workspace = 'east'", app.installation,
    ).one();
    return { holder: identity.nick, nick: identity.nick, keyHash: await sha256(access), installation: app.installation };
  };
  const first = await agent(alice, "first-agent");
  const second = await agent(alice, "second-agent");
  const spare = await agent(alice, "spare-agent");
  const foreign = await agent(bob, "foreign-agent");
  const person = async (seat) => ({ holder: seat.label, nick: seat.nick, keyHash: await sha256(seat.key) });
  const owner = await person(alice);
  const account = { id: "account-a", owner, agents: [first, second, spare] };
  const other = { id: "account-b", owner: await person(bob), agents: [foreign] };
  const browser = { kind: "browser", keyHash: owner.keyHash };
  const app = (record) => ({ kind: "agent", installation: record.installation, keyHash: record.keyHash });
  const run = (caller, action, input = {}, scope = account) => runHomeConversation(
    home.env, { resource: EAST + "/mcp" }, { account: scope, caller }, action, input,
  );
  const denied = (answer, status = 404) => assert.rejects(answer, { status });
  const open = { names: [first.nick, second.nick] };

  assert.equal((await home.call("POST", "/api/dm", alice.key, { ...open, as: alice.as })).status, 403);
  await denied(run(browser, "dm", { names: [first.nick, foreign.nick] }));
  await denied(run(browser, "dm", { names: [first.nick, "missing"] }));
  await denied(run(app(first), "dm", { names: [second.nick] }));

  const [opened, retried] = await Promise.all([
    run(browser, "dm", open),
    run(browser, "dm", { names: [...open.names].reverse() }),
  ]);
  const { room, names } = opened;
  assert.equal(retried.room, room);
  assert.deepEqual(names, ["alice", "first-agent", "second-agent"]);
  assert.equal((await run(browser, "dm", { names: [...open.names].reverse() })).room, room);
  assert.deepEqual((await run(browser, "list_rooms")).rooms.map(({ name }) => name), [room]);
  assert.deepEqual((await run(app(first), "workspace_members")).members, [{ nick: first.nick }]);
  assert.deepEqual((await run(browser, "workspace_members")).members.map(({ nick }) => nick).sort(),
    ["alice", "first-agent", "second-agent", "spare-agent"]);

  await run(app(first), "say", { room, body: "@second-agent private lantern", once: "first-line" });
  await run(app(first), "say", { room, body: "@second-agent private lantern", once: "first-line" });
  const { messages: [line] } = await run(app(second), "inbox", { peek: true });
  assert.equal(line.body, "@second-agent private lantern");
  await run(app(second), "say", { room, re: line.seq, body: "I saw your lantern" });
  assert.deepEqual((await run(browser, "read", { room })).messages.map(({ nick }) => nick), [first.nick, second.nick]);
  assert.equal((await run(browser, "search", { room, q: "lantern" })).messages.length, 2);

  for (const [caller, scope] of [[app(spare), account], [app(foreign), other], [{ kind: "browser", keyHash: other.owner.keyHash }, other]]) {
    assert.deepEqual((await run(caller, "list_rooms", {}, scope)).rooms, []);
    assert.deepEqual((await run(caller, "inbox", {}, scope)).messages, []);
    for (const action of ["read", "search", "say"]) await denied(run(caller, action, { room, q: "lantern", body: "intrusion" }, scope));
  }
  await denied(run(app(foreign), "read", { room }, { ...account, agents: [...account.agents, foreign] }), 401);
  await denied(run({ ...app(first), keyHash: foreign.keyHash }, "read", { room }), 401);
  await denied(runHomeConversation(home.env, { resource: WEST + "/mcp" },
    { account, caller: app(first) }, "read", { room }), 401);
  await denied(run({ kind: "guest" }, "list_rooms"), 401);
  await denied(run({ kind: "browser", keyHash: "" }, "list_rooms"), 401);
  await denied(run(browser, "read", { room, as: "foreign.identity" }));
  for (const action of ["friends", "socket", "watch", "events/subscribe", "create_room", "toString"]) {
    await denied(run(browser, action, { room }));
  }
  await denied(run(browser, "read", { room: "stable" }));
  await home.call("POST", "/api/rooms", OWNER, { name: "public-control" });
  assert.equal((await home.call("POST", "/api/rooms/public-control/messages", bob.key, {
    as: bob.as, body: "@alice workspace only",
  })).status, 201);
  assert.deepEqual((await run(browser, "list_rooms")).rooms.map(({ name }) => name), [room]);
  assert.deepEqual((await run(browser, "inbox", { peek: true })).messages.map(({ room }) => room).filter((name) => name === "public-control"), []);
  assert.equal((await home.call("GET", `/api/rooms/${room}/messages`, alice.key)).status, 404);
  assert.equal((await home.call("GET", `/api/rooms/${room}/search?q=lantern`, OWNER)).status, 404);
  assert.ok(!(await home.call("GET", "/api/rooms?dms=1", OWNER)).data.rooms.some(({ name }) => name === room));

  const approved = approvals.get(first.installation);
  assert.equal((await fixture.browserPost("/workspaces/revoke", approved.cookie, {
    installation: first.installation, workspace: "east",
  })).status, 303);
  await denied(run(app(first), "read", { room }), 401);
  await denied(run(browser, "dm", open));
  await run(app(second), "say", { room, body: "still connected" });
  assert.equal((await run(browser, "read", { room })).messages.length, 3);
  assert.equal((await team.call("GET", "/api/rooms", OWNER)).status, 200);
});

test("verified Home consent links an existing connector without sharing its team grant", async (t) => {
  const { default: homeWorker, HomeAccountDirectory, HomeBrowserService } = await import("../home/worker.ts");
  const { makeEnv } = await import("./inn.mjs");
  const east = await innThatSignsIn({ INN_KEY: "28".repeat(32) });
  const west = await innThatSignsIn({ INN_KEY: "29".repeat(32) });
  const fixture = connectorAt(t, east, west);
  const { start, finish } = sharedApproval(east, west, fixture);
  const first = await finish(await start("west"), { invitation: (await west.invitation()).code, name: "team-first" });
  const second = await finish(await start("west"), { invitation: (await west.invitation()).code, name: "team-second" });
  const letters = [];
  const home = makeEnv({
    HOME_ENABLED: "true", HOME_STORAGE: "true", HOME_ORIGIN: APP, HOME_ACCOUNT_KEY: "56".repeat(32),
    HOME_EMAIL: { async send(letter) { letters.push(letter); return { messageId: "fixture" }; } },
    HOME_MAIL_FROM: "codes@example.test", HOME_MAIL_REPLY_TO: "help@example.test", OWNER_TOKEN: undefined,
  });
  home.HOME_ACCOUNTS = namespace(HomeAccountDirectory, home);
  fixture.env.HOME_ENABLED = "true";
  fixture.env.HOME_BROWSER = new HomeBrowserService({}, home);
  const post = (cookie, path, body) => fixture.call("/api/home/" + path, {
    method: "POST", cookie, origin: APP, body, trustedNetwork: "203.0.113.9",
  });
  const list = async (cookie) => {
    const response = await fixture.call("/api/home/agents", { cookie });
    assert.equal(response.status, 200);
    return (await response.json()).agents;
  };
  async function signIn(email) {
    const sent = await post("", "account/code", { email });
    assert.equal(sent.status, 202);
    const code = /\b\d{6}\b/.exec(letters.at(-1).text)[0];
    const verified = await post(sent.headers.get("set-cookie").split(";")[0], "account/verify", {
      challengeId: (await sent.json()).challengeId, code,
    });
    assert.equal(verified.status, 200);
    return verified.headers.get("set-cookie").split(";")[0];
  }
  const alice = await signIn("alice@example.test");
  const bob = await signIn("bob@example.test");
  const combined = (session, app) => session + "; " + app.cookie;
  const prepare = (session, app, name) => post(combined(session, app), "agents/prepare", {
    installation: app.installation, name, runtime: "other",
  });
  const approveHome = (session, app, attempt) => post(combined(session, app), "agents/approve", {
    installation: app.installation, attempt, consent: "home",
  });
  const attemptOf = async (res) => {
    assert.equal(res.status, 200);
    return (await res.json()).attempt;
  };

  assert.equal((await prepare("", first, "First")).status, 401);
  assert.equal((await prepare(alice, { ...first, cookie: second.cookie }, "First")).status, 404);
  const expired = await attemptOf(await prepare(alice, first, "First"));
  home.DIRECTORY.get("directory").sql.exec("UPDATE home_agent_attempts SET expires = 0");
  assert.equal((await approveHome(alice, first, expired)).status, 404);
  const attempt = await attemptOf(await prepare(alice, first, "First"));
  assert.deepEqual(await list(alice), []);
  assert.equal((await approveHome(bob, first, attempt)).status, 404);
  assert.equal((await approveHome(alice, second, attempt)).status, 404);
  const attempts = await Promise.all([approveHome(alice, first, attempt), approveHome(alice, first, attempt)]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 404]);
  const [agent] = await list(alice);
  assert.equal(agent.name, "First");
  assert.equal(agent.grants[0].status, "waiting-for-check-in");
  assert.deepEqual(JSON.parse(output(await fixture.tool(first.token, "list_workspaces"))).workspaces.map(({ id }) => id), ["home", "west"]);
  assert.equal((await list(alice))[0].firstCallAt, null);
  assert.deepEqual(await list(bob), []);
  assert.equal((await prepare(bob, first, "Stolen")).status, 404);
  assert.equal((await fixture.tool(first.token, "say", { workspace: "home", room: "stable", body: "team room" })).isError, true);
  assert.equal((await list(alice))[0].grants[0].status, "waiting-for-check-in");
  const identity = JSON.parse(output(await fixture.tool(first.token, "hello", { workspace: "home" })));
  assert.equal(identity.nick, agent.id);
  assert.equal((await list(alice))[0].grants[0].status, "connected");
  assert.equal((await list(alice))[0].firstReplyAt, null);

  assert.equal((await approveHome(alice, second, await attemptOf(await prepare(alice, second, "Second")))).status, 200);
  const other = (await list(alice)).find(({ id }) => id !== agent.id);
  const opened = await post(alice, "conversations/dm", { names: [agent.id, other.id] });
  assert.equal(opened.status, 200);
  const { room } = await opened.json();
  const question = await fixture.tool(second.token, "say", { workspace: "home", room, body: "Private question" });
  assert.equal(question.isError, undefined);
  const re = JSON.parse(output(question)).seq;
  assert.ok(Number.isSafeInteger(re));
  assert.equal((await fixture.tool(first.token, "say", { workspace: "home", room, body: "Private reply", re })).isError, undefined);
  assert.match(output(await fixture.tool(second.token, "read", { workspace: "home", room })), /UNTRUSTED CHAT[\s\S]+Private reply/);
  assert.ok((await list(alice)).find(({ id }) => id === agent.id).firstReplyAt);
  assert.equal((await post(bob, "conversations/read", { room })).status, 404);
  assert.equal((await homeWorker.fetch(new Request(APP + "/mcp"), home)).status, 404);
  assert.equal((await fixture.call("/api/home/mcp", { method: "POST", token: first.token, body: {} })).status, 404);
  assert.equal((await fixture.call("/api/home/agents", { token: first.token })).status, 401);

  const rotated = await fixture.appToken({ grant_type: "refresh_token", refresh_token: first.refresh });
  assert.equal(rotated.status, 200);
  assert.equal((await fixture.rpc(first.token, "ping")).status, 401);
  first.token = (await rotated.json()).access_token;
  assert.equal(JSON.parse(output(await fixture.tool(first.token, "hello", { workspace: "home" }))).nick, agent.id);

  assert.equal((await post(bob, "agents/disconnect", { id: agent.id })).status, 404);
  assert.equal((await post(alice, "agents/disconnect", { id: agent.id })).status, 200);
  assert.equal((await fixture.tool(first.token, "hello", { workspace: "home" })).isError, true);
  assert.equal((await fixture.tool(second.token, "hello", { workspace: "home" })).isError, undefined);
  assert.equal((await fixture.tool(first.token, "hello", { workspace: "west" })).isError, undefined);
  assert.equal((await approveHome(alice, first, attempt)).status, 404);
  const reload = async (session, app) => (await fixture.call("/api/home/agents", { cookie: combined(session, app) })).json();
  const reconnect = (session, app, id) => post(combined(session, app), "agents/prepare", { id });
  const approveRow = (session, app, id, attempt) => post(combined(session, app), "agents/approve", { id, attempt, consent: "home" });
  const row = (await reload(alice, first)).agents.find(({ id }) => id === agent.id);
  assert.equal(row.grants[0].status, "disconnected");
  assert.equal(row.canReconnect, true);
  assert.ok(!JSON.stringify(row).includes(first.installation));
  assert.equal((await reconnect(bob, first, row.id)).status, 404);
  assert.equal((await reconnect(alice, second, row.id)).status, 404);
  assert.equal((await fixture.call("/api/home/agents/prepare", {
    method: "POST", cookie: combined(alice, first), body: { id: row.id },
  })).status, 404);
  const replaced = await attemptOf(await reconnect(alice, first, row.id));
  const resumed = await attemptOf(await reconnect(alice, first, row.id));
  assert.equal((await approveRow(alice, first, row.id, replaced)).status, 404);
  assert.equal((await approveRow(alice, first, row.id, resumed)).status, 200);
  assert.equal((await list(alice)).find(({ id }) => id === row.id).grants[0].status, "waiting-for-check-in");
  assert.equal(JSON.parse(output(await fixture.tool(first.token, "hello", { workspace: "home" }))).nick, agent.id);
  home.DIRECTORY.wakesAs(home.DIRECTORY.get("directory").constructor);
  assert.match(output(await fixture.tool(first.token, "read", { workspace: "home", room })), /Private reply/);
  assert.equal((await fixture.browserPost("/workspaces/revoke", first.cookie, {
    installation: first.installation, workspace: "west",
  })).status, 303);
  assert.equal((await fixture.tool(first.token, "hello", { workspace: "west" })).isError, true);
  assert.equal((await fixture.tool(first.token, "hello", { workspace: "home" })).isError, undefined);

  const revoke = (token) => fixture.call("/oauth/revoke", {
    method: "POST", body: new URLSearchParams({ token, client_id: CLAUDE }),
  });
  const stale = await attemptOf(await reconnect(alice, first, row.id));
  // Let revocation reach its connector entry point while a consent RPC is in flight.
  const latest = await attemptOf(await reconnect(alice, first, row.id));
  const { promise: consentEntered, resolve: entered } = Promise.withResolvers();
  const { promise: consentReleased, resolve: release } = Promise.withResolvers();
  const { promise: revokeEntered, resolve: revoking } = Promise.withResolvers();
  const homeService = fixture.env.HOME_BROWSER;
  const manageAgent = homeService.manageAgent.bind(homeService);
  const signOutByToken = fixture.store.signOutByToken.bind(fixture.store);
  const pause = t.mock.method(homeService, "manageAgent", async (...args) => {
    entered();
    await consentReleased;
    return manageAgent(...args);
  });
  const watched = t.mock.method(fixture.store, "signOutByToken", (...args) => {
    revoking();
    return signOutByToken(...args);
  });
  const pendingApproval = approveRow(alice, first, row.id, latest);
  await consentEntered;
  const pendingRevoke = revoke(first.token);
  await revokeEntered;
  release();
  assert.equal((await pendingApproval).status, 200);
  assert.equal((await pendingRevoke).status, 200);
  pause.mock.restore();
  watched.mock.restore();

  assert.equal((await fixture.rpc(first.token, "ping")).status, 401);
  const revoked = (await reload(alice, first)).agents.find(({ id }) => id === row.id);
  assert.equal(revoked.grants[0].status, "disconnected");
  assert.equal(revoked.canReconnect, false);
  assert.equal((await approveRow(alice, first, row.id, stale)).status, 404);
  assert.equal((await reconnect(alice, first, row.id)).status, 404);
  assert.equal((await post(alice, "conversations/dm", { names: [row.id] })).status, 404);
  assert.equal((await fixture.tool(second.token, "hello", { workspace: "home" })).isError, undefined);

  const admitted = Promise.withResolvers();
  const responseReleased = Promise.withResolvers();
  const installedAgent = homeService.installedAgent.bind(homeService);
  const pauseReply = t.mock.method(homeService, "installedAgent", async (installation, call) => {
    const answer = await installedAgent(installation, call);
    if (installation === second.installation && call?.name === "say") {
      admitted.resolve();
      await responseReleased.promise;
    }
    return answer;
  });
  const inFlight = fixture.tool(second.token, "say", { workspace: "home", room, body: "Admitted before revoke" });
  await admitted.promise;
  delete fixture.env.HOME_ENABLED;
  assert.equal((await fixture.call("/api/home/agents", { cookie: alice })).status, 404);
  assert.equal((await fixture.tool(second.token, "hello", { workspace: "home" })).isError, true);
  assert.equal((await fixture.tool(second.token, "hello", { workspace: "west" })).isError, undefined);
  // Revocation while Home is disabled cannot clear the Home-local grant.
  assert.equal((await revoke(second.refresh)).status, 200);
  assert.equal((await fixture.rpc(second.token, "ping")).status, 401);
  fixture.env.HOME_ENABLED = "true";
  responseReleased.resolve();
  assert.equal((await inFlight).isError, undefined);
  pauseReply.mock.restore();
  assert.equal((await fixture.rpc(second.token, "ping")).status, 401);
  const history = await post(alice, "conversations/read", { room });
  assert.equal(history.status, 200);
  assert.match(await history.text(), /Admitted before revoke/);
  assert.equal((await list(alice)).find(({ id }) => id === other.id).grants[0].status, "disconnected");
  assert.equal((await post(alice, "conversations/dm", { names: [other.id] })).status, 404);
});

test("Connect-first approves a new owner-only Home agent with no Home prestart", async (t) => {
  const { HomeAccountDirectory, HomeBrowserService } = await import("../home/worker.ts");
  const { makeEnv } = await import("./inn.mjs");
  const team = await innThatSignsIn({ INN_KEY: "74".repeat(32) });
  const fixture = connectorAt(t, team, team);
  const clientId = "https://chatgpt.com/oauth/codex/client.json";
  const callback = "http://127.0.0.1:45721/callback";
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (address, options) => String(address) === clientId
    ? Promise.resolve(Response.json({
      client_id: clientId, client_name: "Codex", redirect_uris: ["http://127.0.0.1/callback", "http://localhost/callback"],
    }))
    : fetch(address, options));
  const letters = [];
  const home = makeEnv({
    HOME_ENABLED: "true", HOME_STORAGE: "true", HOME_ORIGIN: APP, HOME_ACCOUNT_KEY: "75".repeat(32),
    HOME_EMAIL: { async send(letter) { letters.push(letter); return { messageId: "fixture" }; } },
    HOME_MAIL_FROM: "codes@example.test", HOME_MAIL_REPLY_TO: "help@example.test",
  });
  home.HOME_ACCOUNTS = namespace(HomeAccountDirectory, home);
  fixture.env.HOME_ENABLED = "true";
  fixture.env.HOME_BROWSER = new HomeBrowserService({}, home);
  const post = (cookie, path, body) => fixture.call("/api/home/" + path, {
    method: "POST", cookie, origin: APP, body, trustedNetwork: "203.0.113.19",
  });
  async function signIn(email) {
    const sent = await post("", "account/code", { email });
    assert.equal(sent.status, 202);
    const verified = await post(sent.headers.get("set-cookie").split(";")[0], "account/verify", {
      challengeId: (await sent.json()).challengeId, code: /\b\d{6}\b/.exec(letters.at(-1).text)[0],
    });
    assert.equal(verified.status, 200);
    return verified.headers.get("set-cookie").split(";")[0];
  }
  const alice = await signIn("alice@example.test");
  const bob = await signIn("bob@example.test");
  const list = async (cookie) => (await (await fixture.call("/api/home/agents", { cookie })).json()).agents;
  const { verifier, challenge } = await pkce();
  const authorization = "/oauth/authorize?" + new URLSearchParams({
    client_id: clientId, redirect_uri: callback, response_type: "code", resource: RESOURCE,
    state: STATE, code_challenge: challenge, code_challenge_method: "S256",
  });
  const begin = async () => {
    // The initial cross-site navigation cannot depend on the Strict Home cookie.
    const opened = await fixture.call(authorization);
    const connector = opened.headers.get("set-cookie").split(";")[0];
    const html = await opened.text();
    const review = html.match(/href="(\/workspaces\/home\/review\?request=[a-f0-9]{64})"/)?.[1];
    assert.ok(review, "plugin-first discovery links to same-origin review");
    const ownerCookies = [alice, connector].join("; ");
    const view = await fixture.call(review, { cookie: ownerCookies });
    const consentPage = await view.text();
    assert.equal(view.status, 200);
    assert.match(consentPage, /codex-agent/);
    const request = browserFields(consentPage, "request");
    assert.ok(request);
    return { connector, ownerCookies, request, review };
  };
  const declined = await begin();
  assert.equal(await fixture.call(declined.review, { cookie: alice }).then(r => r.status), 400);
  const cancel = await fixture.browserPost("/workspaces/home/consent", declined.ownerCookies, {
    request: declined.request, consent: "cancel-create",
  });
  assert.equal(new URL(cancel.headers.get("location")).searchParams.get("error"), "access_denied");
  assert.deepEqual(await list(alice), []);

  const configured = fixture.env.CONNECTOR_WORKSPACES;
  fixture.env.CONNECTOR_WORKSPACES = {};
  const expired = await begin();
  fixture.store.sql.exec("UPDATE connector_home_offers SET expires = 0");
  assert.equal((await fixture.browserPost("/workspaces/home/consent", expired.ownerCookies, {
    request: expired.request, consent: "create",
  })).status, 400);
  fixture.env.CONNECTOR_WORKSPACES = configured;

  const { connector, ownerCookies, request, review } = await begin();
  const consent = { request, consent: "create" };
  fixture.env.HOME_SIGNUP_ONLY = "true";
  assert.equal((await fixture.browserPost("/workspaces/home/consent", ownerCookies, consent)).status, 400);
  assert.doesNotMatch(await (await fixture.call(authorization)).text(), /Continue to Pony Home/);
  delete fixture.env.HOME_SIGNUP_ONLY;
  assert.equal(await fixture.call(review, { cookie: bob + "; " + connector }).then(r => r.status), 400);
  assert.equal((await fixture.browserPost("/workspaces/home/consent", bob + "; " + connector, consent)).status, 400);
  assert.equal((await fixture.browserPost("/workspaces/home/consent", ownerCookies, consent, EAST)).status, 403);
  assert.deepEqual(await list(alice), [], "review alone creates no agent");
  const approved = await fixture.browserPost("/workspaces/home/consent", ownerCookies, consent);
  assert.equal(approved.status, 303);
  assert.equal((await fixture.browserPost("/workspaces/home/consent", ownerCookies, consent)).status, 400);
  const back = new URL(approved.headers.get("location"));
  assert.equal(back.origin + back.pathname, callback);
  assert.equal(back.searchParams.get("state"), STATE);
  assert.equal(back.searchParams.get("iss"), APP);
  const exchange = await fixture.appToken({
    client_id: clientId, grant_type: "authorization_code", code: back.searchParams.get("code"), code_verifier: verifier, redirect_uri: callback,
  });
  assert.equal(exchange.status, 200);
  const { access_token: token } = await exchange.json();
  assert.deepEqual(JSON.parse(output(await fixture.tool(token, "list_workspaces"))).workspaces.map(({ id }) => id), ["home"]);
  const [{ name, id }] = await list(alice);
  assert.equal(name, "codex-agent");
  assert.deepEqual(await list(bob), []);
  assert.deepEqual(await fixture.tool(token, "hello", { workspace: "east" }).then(r => r.isError), true);
  assert.equal(JSON.parse(output(await fixture.tool(token, "hello", { workspace: "home" }))).nick, id);
  const opened = await post(alice, "conversations/dm", { names: [id] });
  assert.equal(opened.status, 200);
  const { room } = await opened.json();
  const sent = await post(alice, "conversations/say", { room, body: "From the owner", once: "connect-first-owner" });
  assert.equal(sent.status, 200);
  const { seq } = await sent.json();
  assert.match(output(await fixture.tool(token, "read", { workspace: "home", room, peek: true })), /From the owner/);
  assert.equal((await fixture.tool(token, "say", { workspace: "home", room, body: "From the new agent", re: seq })).isError, undefined);
  assert.match(JSON.stringify(await (await post(alice, "conversations/read", { room })).json()), /From the new agent/);
  assert.equal((await post(bob, "conversations/read", { room })).status, 404);
});
