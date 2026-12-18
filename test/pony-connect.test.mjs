import test from "node:test";
import assert from "node:assert/strict";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { homeServiceFixture, origin } from "./fixtures/home-service.mjs";
import { namespace } from "./inn.mjs";
import { pkce } from "./sign-in.mjs";
import { codexCallback, codexClient as client, codexMetadata } from "./fixtures/codex-cimd.mjs";

const resource = origin + "/mcp";
const requestFrom = (response) => response.headers.get("set-cookie").split(";")[0];
const field = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];

test("plugin-first consent binds the verified session and chosen agent before issuing a management credential", async (t) => {
  const { edge, env, signIn, call, directory } = homeServiceFixture();
  edge.HOME_PLUGIN_CONNECT = "true";
  edge.CONNECTOR_WORKSPACES = { east: { name: "East test inn", origin: "https://east.pony.test", binding: "INN_EAST" } };
  edge.INN_EAST = { fetch() { assert.fail("Personal sign-in must never contact the team inn"); } };
  edge.DIRECTORY = namespace(ConnectorDirectory, edge);
  const connectorStore = edge.DIRECTORY.get("directory");
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(String(url), client);
    return Response.json(codexMetadata);
  });
  const send = (path, { cookie, form, token, json, accept } = {}) => connector.fetch(new Request(origin + path, {
    method: form || json ? "POST" : "GET",
    headers: { origin, ...(accept && { accept }), ...(cookie && { cookie }), ...(token && { authorization: "Bearer " + token }),
      ...(json && { "content-type": "application/json" }) },
    body: form ? new URLSearchParams(form) : json && JSON.stringify(json),
  }), edge);
  const rpc = (token, method, name) => send("/mcp", { token, json: { jsonrpc: "2.0", id: 1, method, params: { name, arguments: {} } } });
  const wrong = await signIn("wrong@example.test");
  const right = await signIn("right@example.test");
  assert.equal((await call("account/profile", wrong.cookie, { handle: "wrong" })).status, 200);
  assert.equal((await call("account/profile", right.cookie, { handle: "right" })).status, 200);
  directory.registerHomeAgent(wrong.accountId, "wrong-fixture", "agent-wrong", "Wrong owner’s agent", "other");
  directory.registerHomeAgent(wrong.accountId, "wrong-fixture-two", "agent-duplicate", "Wrong owner’s agent", "other");
  directory.registerHomeAgent(right.accountId, "right-fixture", "agent-right", "Right owner’s agent", "other");

  async function begin(state, browserCookie, callback = codexCallback("127.0.0.1", 45721)) {
    const { verifier, challenge } = pkce();
    const page = await send("/oauth/authorize?" + new URLSearchParams({
      client_id: client, redirect_uri: callback, state, response_type: "code", code_challenge_method: "S256",
      code_challenge: challenge, resource, scope: "inn",
    }), { cookie: browserCookie });
    const browser = requestFrom(page);
    const html = await page.text();
    const request = page.headers.get("location")?.match(/^\/home\?connect=([a-f0-9]{64})$/)?.[1];
    return {
      html, browser, callback, request, status: page.status,
      get: (owner) => send("/workspaces/agent?request=" + request, { cookie: browser + "; " + owner.cookie }),
      post: (owner, action, input) => send("/workspaces/agent", { cookie: browser + "; " + owner.cookie,
        form: { request, action, ...input } }),
      exchange: (code, target = resource) => send("/oauth/token", { form: { grant_type: "authorization_code", client_id: client,
        redirect_uri: callback, code_verifier: verifier, resource: target, code } }),
    };
  }
  assert.equal((await rpc("", "initialize")).status, 401);
  const discovery = await (await send("/.well-known/oauth-protected-resource/mcp")).json();
  assert.equal(discovery.resource, resource);
  assert.deepEqual(discovery.authorization_servers, [origin]);
  const metadata = await (await send("/.well-known/oauth-authorization-server")).json();
  assert.equal(metadata.issuer, origin);
  assert.equal(metadata.client_id_metadata_document_supported, true);

  const started = await call("agents/start", wrong.cookie, { name: "Home-first fixture", runtime: "codex" });
  assert.equal(started.status, 200);
  const homeFirst = await begin("home-first", requestFrom(started));
  assert.equal(homeFirst.status, 200);
  assert.match(homeFirst.html, /Allow private chats/);
  assert.match(homeFirst.html, /choose whether your agent may join your private Pony chats/);
  assert.doesNotMatch(homeFirst.html, /restores its access to Personal chats/);
  const canceled = await send("/workspaces/home/consent", {
    cookie: homeFirst.browser + "; " + wrong.cookie,
    form: { consent: "deny", request: field(homeFirst.html, "request") },
  });
  assert.equal(canceled.status, 303);
  assert.equal(new URL(canceled.headers.get("location")).searchParams.get("error"), "access_denied");

  const first = await begin("fixture-state", homeFirst.browser);
  assert.equal(first.status, 303);
  assert.ok(first.request, "canceling Home-first leaves a fresh Codex plugin attempt available");
  assert.equal(first.html, "");
  assert.equal((await send("/workspaces/connect", {
    cookie: first.browser, form: { request: first.request, workspace: "east" },
  })).status, 400, "a personal attempt cannot start a team grant");
  edge.HOME_SIGNUP_ONLY = env.HOME_SIGNUP_ONLY = "true";
  delete edge.HOME_ENABLED;
  delete env.HOME_ENABLED;
  const wrongPicker = await (await first.get(wrong)).text();
  assert.match(wrongPicker, /Wrong owner’s agent · -wrong/);
  assert.match(wrongPicker, /Wrong owner’s agent · licate/);
  const wrongChoice = await (await first.post(wrong, "select", { agent: "agent-wrong" })).text();
  assert.match(wrongChoice, /Wrong owner’s agent/);
  const stale = field(wrongChoice, "decision");
  assert.ok(stale);
  const switched = await first.post(wrong, "switch");
  assert.equal(switched.status, 303);
  assert.equal(switched.headers.get("location"), "/home?connect=" + first.request);
  assert.match(switched.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await first.post(wrong, "approve", { decision: stale })).status, 400);
  const picker = await (await first.get(right)).text();
  assert.match(picker, /Right owner’s agent/);
  assert.match(picker, /@right/);
  assert.match(picker, /value="right-codex"/);
  assert.doesNotMatch(picker, /Wrong owner’s agent/);
  assert.doesNotMatch(picker, new RegExp(right.accountId));
  assert.equal((await first.post(right, "select", { agent: "agent-wrong" })).status, 400);
  assert.equal((await first.post(right, "approve", { decision: stale })).status, 400);
  assert.equal(connectorStore.sql.exec("SELECT * FROM oauth_grants").toArray().length, 0);
  const chosen = await (await first.post(right, "select", { agent: "agent-right" })).text();
  assert.match(chosen, /Connect Right owner’s agent to Codex/);
  assert.match(chosen, /@right/);
  const decision = field(chosen, "decision");
  const approvals = await Promise.all([first.post(right, "approve", { decision }), first.post(right, "approve", { decision })]);
  assert.deepEqual(approvals.map(({ status }) => status).sort(), [303, 400]);
  const bounce = new URL(approvals.find(({ status }) => status === 303).headers.get("location"));
  assert.equal(bounce.origin + bounce.pathname, first.callback);
  assert.equal(bounce.searchParams.get("state"), "fixture-state");
  assert.equal(bounce.searchParams.get("iss"), origin);
  assert.equal((await first.exchange(bounce.searchParams.get("code"), "https://other.example/mcp")).status, 400);
  const tokenResponse = await first.exchange(bounce.searchParams.get("code"));
  assert.equal(tokenResponse.status, 200);
  const tokens = await tokenResponse.json();
  const status = async (token) => JSON.parse((await (await rpc(token, "tools/call", "connection_status")).json()).result.content[0].text);
  const connectionRow = () => connectorStore.agentConnections(right.accountId)[0];
  const manage = (cookie = right.cookie) => send("/workspaces/agents", { cookie, accept: "application/json" });
  assert.equal((await send("/workspaces/agents", { cookie: right.cookie })).headers.get("location"), "/home?view=agents");
  assert.equal((await manage(wrong.cookie)).status, 401);
  assert.equal(connectionRow().status, "waiting-for-check-in");
  assert.equal(connectionRow().firstCheckInAt, null);
  assert.equal((await (await manage()).json()).connections[0].status, "Waiting for check-in");
  assert.equal((await rpc(tokens.access_token, "ping")).status, 200);
  assert.equal(connectionRow().firstCheckInAt, null);
  const refusedCheckIn = t.mock.method(edge.HOME_BROWSER, "retainConnectAgent", async () => false);
  const failedStatus = await (await rpc(tokens.access_token, "tools/call", "connection_status")).json();
  assert.equal(failedStatus.result.isError, true);
  assert.equal(connectionRow().status, "waiting-for-check-in");
  assert.equal(connectionRow().firstCheckInAt, null);
  refusedCheckIn.mock.restore();
  const kept = await status(tokens.access_token);
  const firstCheckInAt = connectionRow().firstCheckInAt;
  assert.ok(firstCheckInAt > 0);
  assert.equal(connectionRow().status, "connected");
  assert.equal((await (await manage()).json()).connections[0].status, "Connected");
  assert.deepEqual(kept, { installation: kept.installation, owner: right.accountId, agent: "agent-right", runtime: "codex", rooms: [], actions: [], manage: origin + "/workspaces/agents" });
  assert.deepEqual(await status(tokens.access_token), kept);
  assert.equal(connectionRow().firstCheckInAt, firstCheckInAt);
  assert.equal(directory.homeAgentsFor(right.accountId).length, 1);
  assert.equal((await (await rpc(tokens.access_token, "tools/call", "say")).json()).error.code, -32601);
  assert.equal((await call("conversations/dm", right.cookie, { names: ["agent-right"] })).status, 404);

  const repeat = await begin("same-agent-fresh-oauth", first.browser, codexCallback("localhost", 45722));
  const repeatedChoice = await repeat.post(right, "select", { agent: "agent-right" });
  const repeatedApproval = await repeat.post(right, "approve", { decision: field(await repeatedChoice.text(), "decision") });
  const repeatBack = new URL(repeatedApproval.headers.get("location"));
  assert.equal(repeatBack.origin + repeatBack.pathname, repeat.callback);
  assert.equal(repeatBack.searchParams.get("iss"), origin);
  assert.equal(repeatBack.searchParams.get("state"), "same-agent-fresh-oauth");
  const repeatedToken = await (await repeat.exchange(repeatBack.searchParams.get("code"))).json();
  const repeatedConnection = await status(repeatedToken.access_token);
  assert.equal(repeatedConnection.agent, kept.agent);
  assert.notEqual(repeatedConnection.installation, kept.installation);
  assert.equal(directory.homeAgentsFor(right.accountId).length, 1);

  const second = await begin("create-state");
  assert.equal((await second.post(right, "create", { username: "not a username" })).status, 400);
  const beforeReview = connectorStore.sql.exec("SELECT * FROM oauth_grants").toArray().length;
  const draft = await second.post(right, "create", { username: "renamed" });
  assert.equal(draft.status, 200);
  const review = await draft.text();
  assert.match(review, /Connect renamed to Codex/);
  assert.match(review, /This creates a new Pony agent/);
  assert.equal(directory.homeAgentsFor(right.accountId).length, 1);
  assert.equal(connectorStore.sql.exec("SELECT * FROM oauth_grants").toArray().length, beforeReview);
  const draftDecision = field(review, "decision");
  assert.ok(draftDecision);
  const back = await second.post(right, "back", { decision: draftDecision });
  assert.match(await back.text(), /name="username" value="renamed"/);
  assert.equal((await second.post(right, "approve", { decision: draftDecision })).status, 400);
  const reviewed = await second.post(right, "create", { username: "renamed" });
  const created = await second.post(right, "approve", { decision: field(await reviewed.text(), "decision") });
  assert.equal(created.status, 303);
  const fresh = await (await second.exchange(new URL(created.headers.get("location")).searchParams.get("code"))).json();
  const other = await status(fresh.access_token);
  assert.notEqual(other.agent, kept.agent);
  assert.deepEqual(await status(fresh.access_token), other);
  const ownedAgents = directory.homeAgentsFor(right.accountId);
  assert.equal(ownedAgents.length, 2);
  assert.equal(ownedAgents.find(({ holder }) => holder === other.agent).runtime, "codex");
  assert.equal(ownedAgents.find(({ holder }) => holder === other.agent).name, "renamed");
  assert.equal(ownedAgents.find(({ holder }) => holder === kept.agent).runtime, "other");
  assert.equal((await send("/oauth/revoke", { form: { client_id: client, token: tokens.refresh_token } })).status, 200);
  assert.equal((await rpc(tokens.access_token, "ping")).status, 401);
  assert.deepEqual(await status(repeatedToken.access_token), repeatedConnection);
  assert.deepEqual(await status(fresh.access_token), other);
  const intruder = await signIn("another@example.test");
  assert.deepEqual((await (await manage(intruder.cookie)).json()).connections, []);
  const disconnect = (owner) => send("/workspaces/agents", { cookie: owner.cookie, form: { installation: other.installation } });
  assert.equal((await disconnect(intruder)).status, 404);
  assert.equal((await disconnect(right)).status, 303);
  assert.equal((await rpc(fresh.access_token, "ping")).status, 401);

  const denied = await begin("denied-state");
  const cancelDraft = await denied.post(right, "create", { username: "abandoned" });
  assert.equal(cancelDraft.status, 200);
  const rejection = await denied.post(right, "deny", {});
  assert.equal(directory.homeAgentsFor(right.accountId).some(({ name }) => name === "abandoned"), false);
  assert.equal(new URL(rejection.headers.get("location")).searchParams.get("error"), "access_denied");
  delete edge.HOME_SIGNUP_ONLY;
  delete env.HOME_SIGNUP_ONLY;
  edge.HOME_ENABLED = env.HOME_ENABLED = "true";
  const inventory = async () => (await (await call("agents", right.cookie)).json()).agents;
  assert.equal((await inventory()).find(({ id }) => id === kept.agent).connectionAction, "enable-chats");
  const accessStart = await call("agents/start", right.cookie, { agentId: kept.agent });
  assert.equal(accessStart.status, 200);
  const chat = await begin("review-personal-chats", requestFrom(accessStart) + "; " + right.cookie);
  assert.equal(chat.status, 200);
  assert.match(chat.html, /Agent: Right owner’s agent/);
  assert.doesNotMatch(chat.html, /restores its access to Personal chats/);
  assert.match(chat.html, /Workspace: Personal chats/);
  assert.equal((await call("conversations/dm", right.cookie, { names: [kept.agent] })).status, 404);
  const approvedChat = await send("/workspaces/home/consent", {
    cookie: chat.browser + "; " + right.cookie,
    form: { consent: "home", request: field(chat.html, "request") },
  });
  assert.equal(approvedChat.status, 303);
  const chatTokens = await (await chat.exchange(new URL(approvedChat.headers.get("location")).searchParams.get("code"))).json();
  const checkedIn = await send("/mcp", { token: chatTokens.access_token, json: {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hello", arguments: { workspace: "home" } },
  } });
  assert.equal((await checkedIn.json()).result._meta.nick, kept.agent);
  assert.equal((await inventory()).filter(({ id }) => id === kept.agent).length, 1);
  assert.deepEqual(await status(repeatedToken.access_token), repeatedConnection);
  assert.equal((await (await rpc(repeatedToken.access_token, "tools/call", "say")).json()).error.code, -32601);
});
