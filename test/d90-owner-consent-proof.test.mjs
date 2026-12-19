import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import test from "node:test";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { homeServiceFixture, origin as defaultOrigin } from "./fixtures/home-service.mjs";
import { codexCallback, codexClient, codexMetadata } from "./fixtures/codex-cimd.mjs";
import { namespace, OWNER, readThroughTheFence, worker } from "./inn.mjs";
const browserFetch = globalThis.fetch;
const { approve, CALLBACK, CLAUDE, innThatSignsIn, knock, pkce, whatThePageWasTold } = await import("./sign-in.mjs");
const ui = process.env.D90_UI_DIR;
const origin = ui ? "https://app.pony.test" : defaultOrigin;

test("D-90 proof: separate room consent, exact readback, stored reply, revoke and disconnect", async (t) => {
  const { edge, call, signIn } = homeServiceFixture({ origin });
  const west = await innThatSignsIn({ OAUTH_WING: "true" });
  const eastOrigin = "https://brightwater-east.pony.test";
  const westOrigin = "https://brightwater-west.pony.test";
  const east = ui && process.env.D90_LIVE_INN
    ? (await import("./fixtures/d90-live-inn.mjs")).liveInn(eastOrigin, browserFetch)
    : await innThatSignsIn({ OAUTH_WING: "true" });
  const doc = "https://raw.githubusercontent.com/fellowship-dev/prancing-pony/main/.github/connector-client.json";
  edge.D90_OWNER_PROOF = true;
  edge.HOME_PLUGIN_CONNECT = "true";
  edge.CONNECTOR_WORKSPACES = {
    east: { name: "Brightwater", binding: "INN_EAST", origin: eastOrigin },
    west: { name: "Brightwater", binding: "INN_WEST", origin: westOrigin },
  };
  if (!ui) t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let eastInventoryUnavailable = false;
  let westInventoryUnavailable = false;
  let westRevocationUnavailable = false;
  const forwarded = [];
  function bound(inn, expectedOrigin) {
    return { async fetch(request) {
      assert.equal(new URL(request.url).origin, expectedOrigin);
      const path = new URL(request.url).pathname;
      const inventoryRead = path === "/mcp" && (await request.clone().json()).params?.name === "list_rooms";
      const unavailable = (inventoryRead && (expectedOrigin === eastOrigin ? eastInventoryUnavailable : westInventoryUnavailable))
        || (expectedOrigin === westOrigin && westRevocationUnavailable && path === "/oauth/revoke");
      const result = unavailable ? new Response("synthetic outage", { status: 503 }) : await (inn.fetch ? inn.fetch(request) : worker.fetch(request, inn.env));
      forwarded.push({ origin: expectedOrigin, path, status: result.status });
      return result;
    } };
  }
  edge.INN_EAST = bound(east, eastOrigin);
  edge.INN_WEST = bound(west, westOrigin);
  edge.DIRECTORY = namespace(ConnectorDirectory, edge);
  let store = edge.DIRECTORY.get("directory");
  let scheduledAt = null;
  const storage = store.ctx.storage;
  storage.getAlarm = async () => scheduledAt;
  storage.setAlarm = async (at) => { scheduledAt = at; };
  storage.deleteAlarm = async () => { scheduledAt = null; };
  let waking;
  store.ctx.blockConcurrencyWhile = (work) => { waking = work(); return waking; };
  const runAlarm = async () => {
    assert.ok(scheduledAt !== null, "there is a scheduled retry");
    t.mock.timers.tick(Math.max(0, scheduledAt - Date.now()));
    scheduledAt = null;
    await store.alarm();
  };
  t.mock.method(globalThis, "fetch", async (address) => {
    if (ui && /^http:\/\/127\.0\.0\.1:\d+\/json$/.test(String(address))) return browserFetch(address);
    if (String(address) === codexClient) return Response.json(codexMetadata);
    if (String(address) === CLAUDE) return Response.json({ client_id: CLAUDE, client_name: "Fixture standalone", redirect_uris: [CALLBACK] });
    assert.equal(String(address), doc, "only synthetic client documents may be fetched");
    return Response.json({ client_id: doc, client_name: "Fixture connector", redirect_uris: [origin + "/workspaces/callback"] });
  });

  const field = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];
  const owner = await signIn("proof-owner@example.test");
  const other = await signIn("proof-other@example.test", "203.0.113.10");
  assert.equal((await call("account/profile", owner.cookie, { handle: "proof-owner" })).status, 200);
  const send = (path, { cookie, form, marker, json } = {}) => connector.fetch(new Request(new URL(path, origin), {
    method: form || json ? "POST" : "GET",
    headers: { origin, accept: "application/json", ...(cookie && { cookie }),
      ...(marker && { authorization: "Bearer " + marker }), ...(json && { "content-type": "application/json" }) },
    body: form ? new URLSearchParams(form) : json && JSON.stringify(json),
  }), edge);
  const data = (answer) => readThroughTheFence(answer.result.content[0].text);
  async function connectManagement(name, priorSession) {
    const callback = codexCallback("127.0.0.1", 45721);
    const { verifier, challenge } = pkce();
    const launched = await send("/oauth/authorize?" + new URLSearchParams({
      client_id: codexClient, redirect_uri: callback, state: "fixture-codex", response_type: "code",
      code_challenge: challenge, code_challenge_method: "S256", resource: origin + "/mcp", scope: "inn",
    }), { cookie: priorSession ?? owner.cookie });
    assert.equal(launched.status, 303);
    const browser = launched.headers.get("set-cookie")?.split(";")[0] ?? priorSession?.split("; ")[0];
    const request = new URL(launched.headers.get("location"), origin).searchParams.get("connect");
    const session = browser + "; " + owner.cookie;
    const agentAction = (action, more = {}) => send("/workspaces/agent", { cookie: session, form: { request, action, ...more } });
    const create = await agentAction("create", { username: name });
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
    const tools = async () => (await rpc("tools/list")).result.tools.map(({ name }) => name);
    return { session, browser, rpc, tool, tools, marker };
  }
  const { session, browser, rpc, tool, tools, marker } = await connectManagement("rowan-codex");
  const otherSession = browser + "; " + other.cookie;
  const connected = data(await tool("connection_status", {}));
  const { installation } = connected;
  assert.deepEqual(connected.rooms, []);
  assert.deepEqual(connected.actions, []);
  assert.deepEqual(await tools(), ["connection_status"]);
  assert.equal((await tool("list_workspaces", {})).error.code, -32601);
  assert.deepEqual(forwarded, []);
  const ownerReadback = async (cookie = session) => {
    const response = await send("/workspaces/agents", { cookie });
    assert.equal(response.status, 200);
    return response.json();
  };
  const inventory = async (cookie) => (await ownerReadback(cookie)).connections;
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
  if (ui) {
    const { assetsFrom } = await import("./inn.mjs");
    const { join } = await import("node:path");
    const { walkD90Integration } = await import("./walk-d90-integration.mjs");
    edge.HOME_ASSETS = assetsFrom(join(ui, "connector/site"));
    edge.HOME_SIGNUP_ONLY = "true";
    for (const { env } of [east, west]) {
      if (!env) continue;
      env.ASSETS = assetsFrom(join(ui, "site"));
      env.SOCKETS = "false";
      env.INN_NAME = "Brightwater";
    }
    const query = (back, extra = "") => "/home?" + new URLSearchParams({ pane: "agents", bring: "Brightwater", room: "stable", back }) + extra;
    const result = await send(query(eastOrigin + "/?room=stable", "&bring_id=west"), { cookie: session });
    assert.equal(result.status, 303);
    assert.equal(new URL(result.headers.get("location"), origin).searchParams.get("bring_id"), "east");
    const unbound = await send(query("https://unconfigured.pony.test/?room=stable", "&bring_id=east"), { cookie: session });
    assert.equal(unbound.status, 303);
    assert.equal(new URL(unbound.headers.get("location"), origin).searchParams.has("bring_id"), false);
    if (east.local) assert.equal((await east.call("POST", "/api/rooms", OWNER, { name: "stable", visibility: "private" })).status, 201);
    assert.equal((await east.call("POST", "/api/rooms", OWNER, { name: "side-room", visibility: "private" })).status, 201);
    const { data: { key } } = await east.call("POST", "/api/keys", OWNER, { label: "fixture-owner", rooms: ["stable", "side-room"] });
    const { data: member } = await east.call("POST", "/api/hello", key, { name: "fixture-owner" });
    assert.equal((await east.call("POST", "/api/rooms/stable/messages", key, { as: member.as, body: "D-90: the blue lantern is lit." })).status, 201);
    if (Number(process.env.D90_WIDTH) <= 390) {
      for (let line = 1; line <= 18; line++) {
        const body = `Room history ${line}. The group discussed the review checklist, upcoming work and what would make the next handoff easier to follow on a phone.`;
        const saved = await east.call("POST", "/api/rooms/stable/messages", key, { as: member.as, body });
        assert.equal(saved.status, 201, "seed the long room history");
      }
    }
    const { data: westKey } = await west.call("POST", "/api/keys", OWNER, { label: "fixture-owner", rooms: ["stable"] });
    await west.call("POST", "/api/hello", westKey.key, { name: "fixture-owner" });
    await walkD90Integration({
      edge, origin, east, eastOrigin, west, westOrigin, session, installation, memberKey: key, tool, data, inventory, ownerReadback,
      linkWest: () => linkWorkspace("west", westOrigin, west, westKey, "rowan-west"),
      setEastOutage: (value) => { eastInventoryUnavailable = value; },
      startNewManagement: async () => {
        const linked = await connectManagement("rowan-dialog", session);
        const state = data(await linked.tool("connection_status", {}));
        assert.deepEqual(state.rooms, []);
        assert.deepEqual(await linked.tools(), ["connection_status"]);
        return { id: state.installation, rpc: linked.rpc };
      },
    });
    return;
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
  await linkWorkspace("east", eastOrigin, east, people[0], "rowan-east");
  const exactEast = { id: "east", origin: eastOrigin, name: "Brightwater", nick: "rowan-east", status: "confirmed", rooms: ["stable"] };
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
  const exactWest = { id: "west", origin: westOrigin, name: "Brightwater", nick: "rowan-west", status: "confirmed", rooms: ["stable"] };
  await linkWorkspace("west", westOrigin, west, people[1], "rowan-west");
  assert.deepEqual((await inventory())[0].workspaces, [exactEast, exactWest]);
  edge.CONNECTOR_WORKSPACES = { west: edge.CONNECTOR_WORKSPACES.west, east: edge.CONNECTOR_WORKSPACES.east };
  assert.deepEqual((await inventory())[0].workspaces, [exactWest, exactEast]);
  westInventoryUnavailable = true;
  const duringOutage = (await inventory())[0];
  assert.equal(duringOutage.installation, installation);
  const exactUnverifiedWest = { ...exactWest, status: "unverified", rooms: null };
  assert.deepEqual(duringOutage.workspaces, [exactUnverifiedWest, exactEast]);
  assert.deepEqual(await inventory(otherSession), []);
  const stillLinked = await send("/workspaces?installation=" + installation, { cookie: session });
  assert.match(await stillLinked.text(), /rowan-west/);
  westInventoryUnavailable = false;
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
  const oldWestAccess = store.sql.exec("SELECT access FROM connector_links WHERE installation = ? AND workspace = ?", installation, "west").one().access;
  const readWithOldWestGrant = () => knock(west.env, "POST", "/mcp", {
    at: westOrigin, key: oldWestAccess, body: { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "read", arguments: { room: "stable" } } },
  });
  const initialWest = await readWithOldWestGrant();
  assert.equal(initialWest.status, 200);
  assert.equal((await initialWest.json()).result.isError, undefined);

  const cleanup = () => store.sql.exec(`SELECT installation, workspace, origin, attempts
    FROM connector_agent_revocations WHERE installation = ? ORDER BY workspace`, installation).toArray().map(row => ({ ...row }));
  const before = forwarded.length;
  westRevocationUnavailable = true;
  assert.equal((await send("/workspaces/agents", { cookie: otherSession, form: { installation } })).status, 404);
  assert.deepEqual(cleanup(), []);
  assert.equal((await send("/workspaces/agents", { cookie: session, form: { installation } })).status, 204);
  assert.equal(forwarded.length, before, "disconnect completed before any remote revoke");
  assert.equal(store.sql.exec("SELECT count(*) AS n FROM connector_links WHERE installation = ?", installation).one().n, 0);
  assert.deepEqual(await (await send("/workspaces/agents", { cookie: session })).json(), { connections: [], setup: null, remoteRevocations: { pending: 2, failed: 0 } });
  assert.equal((await rpc("tools/list")).status, 401);
  assert.equal((await send(manages, { cookie: session })).status, 404);
  assert.equal((await action("connect", "west")).status, 404);
  assert.equal((await (await soloRead()).json()).result.isError, undefined);
  assert.deepEqual(cleanup(), [
    { installation, workspace: "east", origin: eastOrigin, attempts: 0 },
    { installation, workspace: "west", origin: westOrigin, attempts: 0 },
  ]);
  await runAlarm();
  const firstAttempt = forwarded.slice(before).filter(({ path }) => path === "/oauth/revoke");
  assert.deepEqual(firstAttempt.map(({ origin, status }) => [origin, status]).sort(), [[eastOrigin, 200], [westOrigin, 503]]);
  assert.equal((await readWithOldWestGrant()).status, 200, "remote cleanup is still pending");
  const afterFailure = cleanup();
  assert.deepEqual(afterFailure, [{ installation, workspace: "west", origin: westOrigin, attempts: 1 }]);
  assert.ok(scheduledAt > Date.now());
  edge.DIRECTORY.wakesAs(ConnectorDirectory);
  store = edge.DIRECTORY.get("directory");
  await waking;
  assert.deepEqual(cleanup(), afterFailure, "the pending revoke survives recreation of the Directory object");
  assert.equal((await rpc("tools/list")).status, 401);
  await runAlarm();
  assert.deepEqual(cleanup(), [{ ...afterFailure[0], attempts: 2 }]);
  westRevocationUnavailable = false;
  await runAlarm();
  assert.deepEqual(cleanup(), []);
  assert.equal((await readWithOldWestGrant()).status, 401);
  assert.equal((await (await soloRead()).json()).result.isError, undefined);
  const remoteAttempts = forwarded.slice(before).filter(({ path }) => path === "/oauth/revoke");
  assert.deepEqual(remoteAttempts.filter(({ origin }) => origin === westOrigin).map(({ status }) => status), [503, 503, 200]);
  const soloRevoked = await send("/workspaces/revoke", { cookie: soloBrowser, form: { installation: soloInstallation, workspace: "west" } });
  assert.equal(soloRevoked.status, 303);
  assert.equal((await (await soloRead()).json()).result.isError, true);
  const saved = await east.call("GET", "/api/rooms/stable/messages", people[0].key);
  assert.deepEqual(saved.data.messages, stored.data.messages);

  if (process.env.D90_EVIDENCE) writeFileSync(process.env.D90_EVIDENCE, JSON.stringify({
    baseline: { manage: 404, tools: ["connection_status"] },
    installation, workspaces: [exactEast, exactWest], duringOutage: duringOutage.workspaces, storedReply: stored.data.messages[1],
    recovery: { disconnect: 204, localMcp: 401, originalLinkCount: 0, afterFailure, survivedDirectoryWake: true,
      remainingRetries: cleanup().length, oldRemoteGrantAfterRetry: 401, standaloneUnaffected: true, remoteAttempts },
    checks: ["separate inn consent", "decline leaves management only", "wrong Home account denied",
      "exact room readback", "same display names in both orders", "single revoke preserves other link",
      "disconnect revokes both links and leaves stored reply", "unrelated standalone survives managed disconnect"],
    revoked: forwarded.filter(({ path }) => path === "/oauth/revoke"),
  }, null, 2) + "\n");
});
