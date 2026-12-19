import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import test from "node:test";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { homeServiceFixture, origin as defaultOrigin } from "./fixtures/home-service.mjs";
import { codexCallback, codexClient, codexMetadata } from "./fixtures/codex-cimd.mjs";
import { namespace, OWNER, readThroughTheFence, worker } from "./inn.mjs";
const browserFetch = globalThis.fetch;
const { approve, CALLBACK, CLAUDE, innThatSignsIn, knock, pkce, whatThePageWasTold } = await import("./sign-in.mjs");
const origin = process.env.D90_UI_DIR ? "https://app.pony.test" : defaultOrigin;

test("D-90 proof: separate room consent, exact readback, stored reply, revoke and disconnect", async (t) => {
  const { edge, call, signIn } = homeServiceFixture({ origin });
  const east = await innThatSignsIn({ OAUTH_WING: "true" });
  const west = await innThatSignsIn({ OAUTH_WING: "true" });
  const eastOrigin = "https://brightwater-east.pony.test";
  const westOrigin = "https://brightwater-west.pony.test";
  const doc = "https://raw.githubusercontent.com/fellowship-dev/prancing-pony/main/.github/connector-client.json";
  edge.D90_OWNER_PROOF = true;
  edge.HOME_PLUGIN_CONNECT = "true";
  edge.CONNECTOR_WORKSPACES = {
    east: { name: "Brightwater", binding: "INN_EAST", origin: eastOrigin },
    west: { name: "Brightwater", binding: "INN_WEST", origin: westOrigin },
  };
  const forwarded = [];
  function bound(inn, expectedOrigin) {
    return { async fetch(request) {
      assert.equal(new URL(request.url).origin, expectedOrigin);
      const path = new URL(request.url).pathname;
      const result = await worker.fetch(request, inn.env);
      forwarded.push({ origin: expectedOrigin, path, status: result.status });
      return result;
    } };
  }
  edge.INN_EAST = bound(east, eastOrigin);
  edge.INN_WEST = bound(west, westOrigin);
  edge.DIRECTORY = namespace(ConnectorDirectory, edge);
  const store = edge.DIRECTORY.get("directory");
  t.mock.method(globalThis, "fetch", async (address) => {
    if (process.env.D90_UI_DIR && /^http:\/\/127\.0\.0\.1:\d+\/json$/.test(String(address))) return browserFetch(address);
    if (String(address) === codexClient) return Response.json(codexMetadata);
    if (String(address) === CLAUDE) return Response.json({ client_id: CLAUDE, client_name: "Fixture standalone", redirect_uris: [CALLBACK] });
    assert.equal(String(address), doc, "only synthetic client documents may be fetched");
    return Response.json({ client_id: doc, client_name: "Fixture connector", redirect_uris: [origin + "/workspaces/callback"] });
  });

  const field = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];
  const owner = await signIn("proof-owner@example.test");
  const other = await signIn("proof-other@example.test", "203.0.113.10");
  assert.equal((await call("account/profile", owner.cookie, { handle: "proof-owner" })).status, 200);
  const callback = codexCallback("127.0.0.1", 45721);
  const { verifier, challenge } = pkce();
  const send = (path, { cookie, form, marker, json } = {}) => connector.fetch(new Request(new URL(path, origin), {
    method: form || json ? "POST" : "GET",
    headers: { origin, accept: "application/json", ...(cookie && { cookie }),
      ...(marker && { authorization: "Bearer " + marker }), ...(json && { "content-type": "application/json" }) },
    body: form ? new URLSearchParams(form) : json && JSON.stringify(json),
  }), edge);
  const launched = await send("/oauth/authorize?" + new URLSearchParams({
    client_id: codexClient, redirect_uri: callback, state: "fixture-codex", response_type: "code",
    code_challenge: challenge, code_challenge_method: "S256", resource: origin + "/mcp", scope: "inn",
  }), { cookie: owner.cookie });
  assert.equal(launched.status, 303);
  const browser = launched.headers.get("set-cookie").split(";")[0];
  const request = new URL(launched.headers.get("location"), origin).searchParams.get("connect");
  const session = browser + "; " + owner.cookie;
  const otherSession = browser + "; " + other.cookie;
  const agentAction = (action, more = {}) => send("/workspaces/agent", { cookie: session, form: { request, action, ...more } });
  const create = await agentAction("create", { username: "rowan-codex" });
  assert.equal(create.status, 200);
  const consent = await create.text();
  assert.match(consent, /grants no room or chat access/);
  const approved = await agentAction("approve", { decision: field(consent, "decision") });
  assert.equal(approved.status, 303);
  const code = new URL(approved.headers.get("location")).searchParams.get("code");
  const exchanged = await send("/oauth/token", { form: {
    grant_type: "authorization_code", client_id: codexClient, redirect_uri: callback, code_verifier: verifier, resource: origin + "/mcp", code,
  } });
  assert.equal(exchanged.status, 200);
  const { access_token: marker } = await exchanged.json();
  const rpc = async (method, params = {}) => {
    const result = await send("/mcp", { marker, json: { jsonrpc: "2.0", method, params, id: 1 } });
    return { status: result.status, ...await result.json() };
  };
  const tool = (name, args) => rpc("tools/call", { name, arguments: args });
  const data = (answer) => readThroughTheFence(answer.result.content[0].text);
  const tools = async () => (await rpc("tools/list")).result.tools.map(({ name }) => name);
  const connected = data(await tool("connection_status", {}));
  const { installation } = connected;
  assert.deepEqual(connected.rooms, []);
  assert.deepEqual(connected.actions, []);
  assert.deepEqual(await tools(), ["connection_status"]);
  assert.equal((await tool("list_workspaces", {})).error.code, -32601);
  assert.deepEqual(forwarded, []);
  const inventory = async (cookie = session) => (await (await send("/workspaces/agents", { cookie })).json()).connections;
  assert.deepEqual((await inventory())[0].workspaces, []);
  assert.deepEqual(await inventory(otherSession), []);
  const manages = "/workspaces?installation=" + installation + "&workspace=east";
  edge.D90_OWNER_PROOF = false;
  assert.equal((await send(manages, { cookie: session })).status, 404);
  edge.D90_OWNER_PROOF = true;

  const directory = await send(manages, { cookie: session });
  assert.equal(directory.status, 200);
  assert.match(await directory.text(), new RegExp(installation + "[\\s\\S]*Brightwater · east · " + eastOrigin));
  assert.equal((await send("/workspaces", { cookie: session })).status, 200);
  assert.doesNotMatch(await (await send("/workspaces", { cookie: session })).text(), new RegExp(installation));
  const action = (verb, workspace, cookie = session) => send("/workspaces/" + verb, { cookie, form: { installation, workspace } });
  for (const cookie of [browser, otherSession]) {
    assert.equal((await send(manages, { cookie })).status, 404);
    assert.equal((await action("connect", "east", cookie)).status, 404);
    assert.equal((await action("revoke", "east", cookie)).status, 404);
  }

  if (process.env.D90_UI_DIR) {
    const { assetsFrom } = await import("./inn.mjs");
    const { join } = await import("node:path");
    const { walkD90Integration } = await import("./walk-d90-integration.mjs");
    edge.HOME_ASSETS = assetsFrom(join(process.env.D90_UI_DIR, "connector/site"));
    edge.HOME_SIGNUP_ONLY = "true";
    const fixture = east.env;
    fixture.ASSETS = assetsFrom(join(process.env.D90_UI_DIR, "site"));
    fixture.SOCKETS = "false";
    fixture.INN_NAME = "Brightwater";
    await east.call("POST", "/api/rooms", OWNER, { name: "side-room", visibility: "private" });
    const { data: { key } } = await east.call("POST", "/api/keys", OWNER, { label: "fixture-owner", rooms: ["stable", "side-room"] });
    const { data: member } = await east.call("POST", "/api/hello", key, { name: "fixture-owner" });
    const seed = await east.call("POST", "/api/rooms/stable/messages", key, { as: member.as, body: "D-90: the blue lantern is lit." });
    assert.equal(seed.status, 201);
    await walkD90Integration({ edge, origin, east, eastOrigin, west, westOrigin, session, installation, memberKey: key, tool, data, inventory });
    return;
  }

  async function openApproval(workspace, at, inn) {
    const started = await action("connect", workspace);
    assert.equal(started.status, 303);
    const url = new URL(started.headers.get("location"));
    assert.equal(url.origin, at);
    assert.equal(url.pathname, "/oauth/authorize");
    const screen = await knock(inn.env, "GET", url.pathname + url.search, { at });
    assert.equal(screen.status, 200);
    return { request: whatThePageWasTold(await screen.text()).request, state: url.searchParams.get("state") };
  }
  const canceled = await openApproval("east", eastOrigin, east);
  const decline = await send("/workspaces/callback?" + new URLSearchParams({ state: canceled.state, iss: eastOrigin, error: "access_denied" }), { cookie: session });
  assert.equal(decline.status, 303);
  assert.deepEqual((await inventory())[0].workspaces, []);
  assert.deepEqual(await tools(), ["connection_status"]);

  const people = [];
  for (const inn of [east, west]) {
    assert.equal((await inn.call("POST", "/api/rooms", OWNER, { name: "hidden", visibility: "private" })).status, 201);
    const { data: { key } } = await inn.call("POST", "/api/keys", OWNER, { label: "fixture-owner", rooms: ["stable", "hidden"] });
    const { data: person } = await inn.call("POST", "/api/hello", key, { name: "fixture-owner" });
    people.push({ key, ...person });
  }
  async function linkWorkspace(workspace, at, inn, person, nick) {
    const waiting = await openApproval(workspace, at, inn);
    assert.equal((await inventory())[0].workspaces.some(({ id }) => id === workspace), false);
    const permission = await approve(inn.env, { request: waiting.request, key: person.key, name: nick, rooms: ["stable"] }, { at, origin: at });
    assert.equal(permission.status, 200, permission.said);
    assert.equal((await send(permission.back, { cookie: otherSession })).status, 400);
    const done = await send(permission.back, { cookie: session });
    assert.equal(done.status, 303);
    assert.equal(new URL(done.headers.get("location"), origin).searchParams.get("installation"), installation);
    assert.equal((await send(permission.back, { cookie: session })).status, 400);
  }
  await linkWorkspace("east", eastOrigin, east, people[0], "rowan-east");
  const exactEast = { id: "east", origin: eastOrigin, name: "Brightwater", nick: "rowan-east", rooms: ["stable"] };
  assert.deepEqual((await inventory())[0].workspaces, [exactEast]);
  assert.equal((await inventory())[0].installation, installation);
  assert.ok((await tools()).includes("list_rooms"));
  assert.equal((await tool("read", { workspace: "west", room: "stable" })).result.isError, true);
  assert.equal((await tool("read", { workspace: "east", room: "hidden" })).result.isError, true);
  const room = data(await tool("list_rooms", { workspace: "east" })).rooms.map(({ name }) => name);
  assert.deepEqual(room, ["stable"]);
  const mention = await east.call("POST", "/api/rooms/stable/messages", people[0].key, {
    as: people[0].as, body: "@rowan-east can you confirm the fixture?",
  });
  assert.equal(mention.status, 201);
  const agentInInn = data(await tool("hello", { workspace: "east" }));
  const reply = "Confirmed in the synthetic review room.";
  assert.equal((await tool("say", { workspace: "east", room: "stable", as: agentInInn.as, body: reply, re: mention.data.seq })).result.isError, undefined);
  const stored = await east.call("GET", "/api/rooms/stable/messages", people[0].key);
  assert.equal(stored.status, 200);
  assert.deepEqual(stored.data.messages.map(({ nick, body, re }) => ({ nick, body, re })), [
    { nick: "fixture-owner", body: "@rowan-east can you confirm the fixture?", re: undefined },
    { nick: "rowan-east", body: reply, re: mention.data.seq },
  ]);
  const exactWest = { id: "west", origin: westOrigin, name: "Brightwater", nick: "rowan-west", rooms: ["stable"] };
  await linkWorkspace("west", westOrigin, west, people[1], "rowan-west");
  assert.deepEqual((await inventory())[0].workspaces, [exactEast, exactWest]);
  edge.CONNECTOR_WORKSPACES = { west: edge.CONNECTOR_WORKSPACES.west, east: edge.CONNECTOR_WORKSPACES.east };
  assert.deepEqual((await inventory())[0].workspaces, [exactWest, exactEast]);

  assert.equal((await action("revoke", "east")).status, 303);
  assert.deepEqual((await inventory())[0].workspaces, [exactWest]);
  assert.equal((await tool("read", { workspace: "east", room: "stable" })).result.isError, true);
  assert.equal((await tool("read", { workspace: "west", room: "stable" })).result.isError, undefined);
  await linkWorkspace("east", eastOrigin, east, people[0], "rowan-east-retry");
  const soloPkce = pkce();
  const soloStart = await send("/oauth/authorize?" + new URLSearchParams({
    client_id: CLAUDE, redirect_uri: CALLBACK, state: "fixture-standalone", response_type: "code",
    code_challenge: soloPkce.challenge, code_challenge_method: "S256", resource: origin + "/mcp", scope: "inn",
  }));
  assert.equal(soloStart.status, 200);
  const soloBrowser = soloStart.headers.get("set-cookie").split(";")[0];
  const soloRequest = field(await soloStart.text(), "request");
  const soloConnect = await send("/workspaces/connect", { cookie: soloBrowser, form: { request: soloRequest, workspace: "west" } });
  assert.equal(soloConnect.status, 303);
  const soloUrl = new URL(soloConnect.headers.get("location"));
  assert.equal(soloUrl.origin, westOrigin);
  const soloApproval = await knock(west.env, "GET", soloUrl.pathname + soloUrl.search, { at: westOrigin });
  assert.equal(soloApproval.status, 200);
  const soloPermission = await approve(west.env, {
    request: whatThePageWasTold(await soloApproval.text()).request, key: people[1].key, name: "fixture-standalone", rooms: ["stable"],
  }, { at: westOrigin, origin: westOrigin });
  assert.equal(soloPermission.status, 200, soloPermission.said);
  const soloBack = await send(soloPermission.back, { cookie: soloBrowser });
  assert.equal(soloBack.status, 303);
  const soloCode = new URL(soloBack.headers.get("location")).searchParams.get("code");
  const soloTokens = await send("/oauth/token", { form: {
    grant_type: "authorization_code", client_id: CLAUDE, redirect_uri: CALLBACK, code_verifier: soloPkce.verifier,
    resource: origin + "/mcp", code: soloCode,
  } });
  assert.equal(soloTokens.status, 200);
  const { access_token: soloMarker } = await soloTokens.json();
  const soloManager = await send("/workspaces", { cookie: soloBrowser });
  const soloInstallation = (await soloManager.text()).match(/installation=(app-[a-f0-9]{20})/)?.[1];
  assert.ok(soloInstallation && soloInstallation !== installation);
  const soloRead = () => send("/mcp", { marker: soloMarker, json: {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { workspace: "west", room: "stable" } },
  } });
  assert.equal((await (await soloRead()).json()).result.isError, undefined);
  const before = forwarded.length;
  assert.equal((await send("/workspaces/agents", { cookie: otherSession, form: { installation } })).status, 404);
  assert.equal((await send("/workspaces/agents", { cookie: session, form: { installation } })).status, 204);
  assert.deepEqual(forwarded.slice(before).filter(({ path }) => path === "/oauth/revoke").map(({ origin }) => origin).sort(), [eastOrigin, westOrigin]);
  assert.equal(store.sql.exec("SELECT count(*) AS n FROM connector_links WHERE installation = ?", installation).one().n, 0);
  assert.deepEqual(await inventory(), []);
  assert.equal((await rpc("tools/list")).status, 401);
  assert.equal((await (await soloRead()).json()).result.isError, undefined);
  const soloRevoked = await send("/workspaces/revoke", { cookie: soloBrowser, form: { installation: soloInstallation, workspace: "west" } });
  assert.equal(soloRevoked.status, 303);
  assert.equal((await (await soloRead()).json()).result.isError, true);
  const saved = await east.call("GET", "/api/rooms/stable/messages", people[0].key);
  assert.deepEqual(saved.data.messages, stored.data.messages);

  if (process.env.D90_EVIDENCE) writeFileSync(process.env.D90_EVIDENCE, JSON.stringify({
    baseline: { manage: 404, tools: ["connection_status"] },
    installation, workspaces: [exactEast, exactWest], storedReply: stored.data.messages[1],
    checks: ["separate inn consent", "decline leaves management only", "wrong Home account denied",
      "exact room readback", "same display names in both orders", "single revoke preserves other link",
      "disconnect revokes both links and leaves stored reply", "unrelated standalone survives managed disconnect"],
    revoked: forwarded.filter(({ path }) => path === "/oauth/revoke"),
  }, null, 2) + "\n");
});
