import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import test from "node:test";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { HomeAccounts } from "../home/src/accounts.ts";
import { sha256 } from "../src/records.ts";
import { homeServiceFixture, origin } from "./fixtures/home-service.mjs";
import { namespace } from "./inn.mjs";

test("D-90: the managed owner reaches My Agents but cannot start team workspace approval", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("The integration fixture must stay in process"));
  const fixture = homeServiceFixture();
  const owner = "fixture-account-a";
  const other = "fixture-account-b";
  const agent = "fixture-agent";
  const name = "rowan-codex";
  const managed = "app-" + "0".repeat(20);
  const team = "app-" + "1".repeat(20);
  const browserMarker = "2".repeat(64);
  const browser = await sha256(browserMarker);
  const managedMarker = "pony_at_" + "3".repeat(64);
  const teamMarker = "pony_at_" + "4".repeat(64);
  const managedHash = await sha256(managedMarker);
  const teamHash = await sha256(teamMarker);

  const innCalls = [];
  const inn = { fetch(request) {
    innCalls.push({ method: request.method, path: new URL(request.url).pathname });
    throw new Error("This baseline never reaches the inn");
  } };
  const edge = fixture.edge;
  edge.HOME_PLUGIN_CONNECT = "true";
  edge.CONNECTOR_WORKSPACES = {
    east: { name: "Brightwater", origin: "https://brightwater-east.example.test", binding: "INN_EAST" },
    west: { name: "Brightwater", origin: "https://brightwater-west.example.test", binding: "INN_WEST" },
  };
  edge.INN_EAST = inn;
  edge.INN_WEST = inn;
  edge.DIRECTORY = namespace(ConnectorDirectory, edge);
  const store = edge.DIRECTORY.get("directory");

  // Already-authenticated test principals and a preexisting management connection.
  // The markers satisfy the HTTP parsers and have no meaning outside these mocks.
  t.mock.method(HomeAccounts.prototype, "authenticate", async (request) => {
    const marker = /(?:^|; )__Host-pony-home=(fixture-account-[ab])(?:;|$)/.exec(request.headers.get("cookie") ?? "");
    return marker ? { accountId: marker[1] } : null;
  });
  t.mock.method(store, "appFor", (hash) => hash === managedHash ? { label: managed } : hash === teamHash ? { label: team } : null);
  const now = Date.now();
  t.mock.method(store, "agentConnections", (account) => account === owner ? [{
    installation: managed, agent, app: "Codex", name, firstCheckInAt: now, status: "connected",
  }] : []);
  assert.equal(fixture.directory.registerHomeAgent(owner, managed, agent, name, "codex"), true);
  for (const installation of [managed, team]) {
    store.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", installation, browser, "Codex", now + 300_000);
  }
  store.sql.exec(`INSERT INTO connector_agent_signins
    (request, browser, installation, app, back, account, choice, expires, approved, firstCheckInAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, "fixture-request", browser, managed, "Codex", "https://client.example.test/",
    owner, JSON.stringify({ accountId: owner, agent, name, runtime: "codex", create: false }),
    now + 300_000, 1, now);

  const browserRequest = (path, account, form, withBrowser = true) => {
    const headers = new Headers({ origin, accept: "application/json" });
    const cookies = [
      withBrowser && "__Host-pony-connector=" + browserMarker,
      account && "__Host-pony-home=" + account,
    ].filter(Boolean);
    if (cookies.length) headers.set("cookie", cookies.join("; "));
    return connector.fetch(new Request(origin + path, {
      method: form ? "POST" : "GET", headers, ...(form ? { body: new URLSearchParams(form) } : {}),
    }), edge);
  };
  const rpc = async (method, params, marker = managedMarker) => {
    const response = await connector.fetch(new Request(origin + "/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + marker, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }), edge);
    assert.equal(response.status, 200);
    return response.json();
  };

  const session = await browserRequest("/api/home/account/session", owner);
  assert.equal(session.status, 200);
  assert.equal((await session.json()).accountId, owner);
  const inventory = await browserRequest("/workspaces/agents", owner);
  assert.equal(inventory.status, 200);
  const managementInventory = await inventory.json();
  assert.deepEqual(managementInventory, {
    connections: [{ installation: managed, app: "Codex", name, status: "Connected", canDisconnect: true }],
    setup: { id: managed, app: "Codex", name, phase: "managed" },
  });
  const homeResponse = await browserRequest("/api/home/agents", owner);
  assert.equal(homeResponse.status, 200);
  const home = await homeResponse.json();
  assert.equal(home.agents.length, 1);
  assert.deepEqual(home.agents[0].grants, []);
  assert.equal(home.agents[0].id, agent);
  assert.equal(home.agents[0].connectionAction, "enable-chats");
  assert.equal(Object.hasOwn(home.agents[0], "workspaces"), false);
  const otherInventory = await browserRequest("/workspaces/agents", other);
  assert.equal(otherInventory.status, 200);
  assert.deepEqual(await otherInventory.json(), { connections: [], setup: null });
  const otherHome = await browserRequest("/api/home/agents", other);
  assert.equal(otherHome.status, 200);
  assert.deepEqual(await otherHome.json(), { agents: [] });

  const path = "/workspaces?installation=" + managed;
  const direct = await browserRequest(path, owner);
  assert.equal(direct.status, 404);
  assert.match(await direct.text(), /Open the connection in the browser used to approve it/);
  const form = { installation: managed, workspace: "east" };
  const refusal = {};
  for (const [title, account, withBrowser] of [
    ["ownerOriginalBrowser", owner, true], ["ownerWithoutConnectorCookie", owner, false],
    ["otherAccountSameBrowser", other, true], ["signedOutSameBrowser", undefined, true],
  ]) {
    const manage = await browserRequest(path + "&workspace=east", account, undefined, withBrowser);
    const connect = await browserRequest("/workspaces/connect", account, form, withBrowser);
    const revoke = await browserRequest("/workspaces/revoke", account, form, withBrowser);
    assert.equal(manage.status, 404, title);
    assert.match(await manage.text(), /Open the connection in the browser used to approve it/);
    assert.equal(connect.status, withBrowser ? 400 : 403, title);
    assert.equal(revoke.status, withBrowser ? 404 : 403, title);
    assert.equal(connect.headers.has("location"), false, title);
    refusal[title] = { manage: manage.status, connect: connect.status, revoke: revoke.status };
  }

  const ordinary = await browserRequest("/workspaces?installation=" + team, owner);
  assert.equal(ordinary.status, 200);
  const ordinaryPage = await ordinary.text();
  assert.match(ordinaryPage, /name="workspace" value="east"/);
  assert.match(ordinaryPage, /name="workspace" value="west"/);

  const tools = (await rpc("tools/list", {})).result.tools.map(({ name }) => name);
  assert.deepEqual(tools, ["connection_status"]);
  const checkIn = JSON.parse((await rpc("tools/call", { name: "connection_status" })).result.content[0].text);
  assert.deepEqual(checkIn, { installation: managed, owner, agent, runtime: "codex", rooms: [], actions: [], manage: origin + "/workspaces/agents" });
  const refusedTools = {};
  for (const tool of ["list_workspaces", "list_rooms", "read", "say"]) {
    const result = await rpc("tools/call", { name: tool, arguments: { workspace: "east", room: "review" } });
    assert.equal(result.error.code, -32601, tool);
    refusedTools[tool] = result.error.code;
  }
  const ordinaryTools = (await rpc("tools/list", {}, teamMarker)).result.tools.map(({ name }) => name);
  assert.ok(ordinaryTools.includes("list_workspaces") && ordinaryTools.includes("list_rooms"));
  const inventoryAfter = await browserRequest("/workspaces/agents", owner);
  assert.equal(inventoryAfter.status, 200);
  assert.deepEqual(await inventoryAfter.json(), managementInventory);
  const homeAfter = await browserRequest("/api/home/agents", owner);
  assert.equal(homeAfter.status, 200);
  assert.deepEqual(await homeAfter.json(), home);
  assert.deepEqual(innCalls, []);
  const untouched = {
    pending: store.sql.exec("SELECT count(*) AS n FROM connector_pending").one().n,
    links: store.sql.exec("SELECT count(*) AS n FROM connector_links").one().n,
    connectorGrants: store.sql.exec("SELECT count(*) AS n FROM oauth_grants").one().n,
    homeGrants: fixture.directory.sql.exec("SELECT count(*) AS n FROM oauth_grants").one().n,
  };
  assert.deepEqual(untouched, { pending: 0, links: 0, connectorGrants: 0, homeGrants: 0 });
  if (process.env.D90_EVIDENCE) {
    writeFileSync(process.env.D90_EVIDENCE, JSON.stringify({
      managementInventory, home, directManage: direct.status, refusal, readbackUnchanged: true, ordinaryControl: { manage: ordinary.status, workspaceChoices: ["east", "west"] },
      tools, checkIn, refusedTools, innCalls, untouched,
    }, null, 2) + "\n");
  }
});
