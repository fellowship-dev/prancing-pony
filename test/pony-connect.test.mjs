import test from "node:test";
import assert from "node:assert/strict";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { homeServiceFixture, origin } from "./fixtures/home-service.mjs";
import { namespace } from "./inn.mjs";
import { pkce } from "./sign-in.mjs";

const client = "https://runtime.example.test/cimd";
const callback = "https://runtime.example.test/callback";
const resource = origin + "/mcp";
const requestFrom = (response) => response.headers.get("set-cookie").split(";")[0];
const field = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];

test("plugin-first consent binds the verified session and chosen agent before issuing a management credential", async (t) => {
  const { edge, env, signIn, call, directory } = homeServiceFixture();
  edge.HOME_PLUGIN_CONNECT = "true";
  edge.HOME_SIGNUP_ONLY = env.HOME_SIGNUP_ONLY = "true";
  delete edge.HOME_ENABLED;
  delete env.HOME_ENABLED;
  edge.DIRECTORY = namespace(ConnectorDirectory, edge);
  const connectorStore = edge.DIRECTORY.get("directory");
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(String(url), client);
    return Response.json({ client_id: client, client_name: "Fixture runtime", redirect_uris: [callback] });
  });
  const send = (path, { cookie, form, token, json } = {}) => connector.fetch(new Request(origin + path, {
    method: form || json ? "POST" : "GET",
    headers: { origin, ...(cookie && { cookie }), ...(token && { authorization: "Bearer " + token }),
      ...(json && { "content-type": "application/json" }) },
    body: form ? new URLSearchParams(form) : json && JSON.stringify(json),
  }), edge);
  const rpc = (token, method, name) => send("/mcp", { token, json: { jsonrpc: "2.0", id: 1, method, params: { name, arguments: {} } } });
  const wrong = await signIn("wrong@example.test");
  const right = await signIn("right@example.test");
  directory.registerHomeAgent(wrong.accountId, "wrong-fixture", "agent-wrong", "Wrong owner’s agent", "other");
  directory.registerHomeAgent(right.accountId, "right-fixture", "agent-right", "Right owner’s agent", "other");

  async function begin(state) {
    const { verifier, challenge } = pkce();
    const page = await send("/oauth/authorize?" + new URLSearchParams({
      client_id: client, redirect_uri: callback, state, response_type: "code", code_challenge_method: "S256",
      code_challenge: challenge, resource, scope: "inn",
    }));
    assert.equal(page.status, 200);
    const browser = requestFrom(page);
    const html = await page.text();
    const request = html.match(/\/home\?connect=([a-f0-9]{64})/)?.[1];
    assert.match(html, /Continue/);
    assert.ok(request);
    return {
      get: (owner) => send("/workspaces/agent?request=" + request, { cookie: browser + "; " + owner.cookie }),
      post: (owner, action, input) => send("/workspaces/agent", { cookie: browser + "; " + owner.cookie,
        form: { request, action, ...input } }),
      exchange: (code) => send("/oauth/token", { form: { grant_type: "authorization_code", client_id: client,
        redirect_uri: callback, code_verifier: verifier, resource, code } }),
    };
  }
  assert.equal((await rpc("", "initialize")).status, 401);
  assert.equal((await send("/.well-known/oauth-authorization-server")).status, 200);
  const first = await begin("fixture-state");
  assert.match(await (await first.get(wrong)).text(), /Wrong owner’s agent/);
  const stale = field(await (await first.post(wrong, "select", { agent: "agent-wrong" })).text(), "decision");
  assert.ok(stale);
  assert.equal((await call("account/logout", wrong.cookie, {})).status, 204);
  assert.equal((await first.post(wrong, "approve", { decision: stale })).status, 400);
  const picker = await (await first.get(right)).text();
  assert.match(picker, /Right owner’s agent/);
  assert.doesNotMatch(picker, /Wrong owner’s agent/);
  assert.equal((await first.post(right, "select", { agent: "agent-wrong" })).status, 400);
  assert.equal((await first.post(right, "approve", { decision: stale })).status, 400);
  assert.equal(connectorStore.sql.exec("SELECT * FROM oauth_grants").toArray().length, 0);
  const chosen = await (await first.post(right, "select", { agent: "agent-right" })).text();
  assert.match(chosen, /Room access: none. Chat actions: none./);
  const decision = field(chosen, "decision");
  const approvals = await Promise.all([first.post(right, "approve", { decision }), first.post(right, "approve", { decision })]);
  assert.deepEqual(approvals.map(({ status }) => status).sort(), [303, 400]);
  const bounce = new URL(approvals.find(({ status }) => status === 303).headers.get("location"));
  assert.equal(bounce.origin + bounce.pathname, callback);
  assert.equal(bounce.searchParams.get("state"), "fixture-state");
  const tokenResponse = await first.exchange(bounce.searchParams.get("code"));
  assert.equal(tokenResponse.status, 200);
  const tokens = await tokenResponse.json();
  const status = async (token) => JSON.parse((await (await rpc(token, "tools/call", "connection_status")).json()).result.content[0].text);
  const kept = await status(tokens.access_token);
  assert.deepEqual(kept, { installation: kept.installation, owner: right.accountId, agent: "agent-right", rooms: [], actions: [], manage: origin + "/workspaces/agents" });
  assert.deepEqual(await status(tokens.access_token), kept);
  assert.equal(directory.homeAgentsFor(right.accountId).length, 1);
  assert.equal((await (await rpc(tokens.access_token, "tools/call", "say")).json()).error.code, -32601);
  assert.equal((await call("conversations/dm", right.cookie, { names: ["agent-right"] })).status, 404);

  const second = await begin("create-state");
  const create = field(await (await second.post(right, "create", {})).text(), "decision");
  const created = await second.post(right, "approve", { decision: create });
  assert.equal(created.status, 303);
  const fresh = await (await second.exchange(new URL(created.headers.get("location")).searchParams.get("code"))).json();
  const other = await status(fresh.access_token);
  assert.notEqual(other.agent, kept.agent);
  assert.deepEqual(await status(fresh.access_token), other);
  assert.equal(directory.homeAgentsFor(right.accountId).length, 2);
  assert.equal((await send("/oauth/revoke", { form: { client_id: client, token: tokens.refresh_token } })).status, 200);
  assert.equal((await rpc(tokens.access_token, "ping")).status, 401);
  assert.deepEqual(await status(fresh.access_token), other);
  const intruder = await signIn("another@example.test");
  const disconnect = (owner) => send("/workspaces/agents", { cookie: owner.cookie, form: { installation: other.installation } });
  assert.equal((await disconnect(intruder)).status, 404);
  assert.equal((await disconnect(right)).status, 303);
  assert.equal((await rpc(fresh.access_token, "ping")).status, 401);

  const denied = await begin("denied-state");
  const rejection = await denied.post(right, "deny", {});
  assert.equal(new URL(rejection.headers.get("location")).searchParams.get("error"), "access_denied");
});
