import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { STAGING_CLIENT } from "../connector/src/workspaces.ts";
import { homeServiceFixture } from "./fixtures/home-service.mjs";
import { codexCallback, codexClient, codexMetadata } from "./fixtures/codex-cimd.mjs";
import { namespace } from "./inn.mjs";
import { approve, innThatSignsIn, knock, pkce, publish, whatThePageWasTold } from "./sign-in.mjs";

const stage = "https://app-stage.prancingpony.chat";
const east = "https://east.pony.test";
const west = "https://west.pony.test";
const review = "/workspaces/owner-review";
const staging = JSON.parse(readFileSync(new URL("../.github/connector-client-stage.json", import.meta.url), "utf8"));
publish(staging.client_id, { client_name: staging.client_name, redirect_uris: staging.redirect_uris });
publish(codexClient, codexMetadata);

const field = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];

test("a staging Home owner can cancel exact-workspace consent without granting their managed agent access", async () => {
  const { edge, call, signIn } = homeServiceFixture({ origin: stage });
  edge.HOME_PLUGIN_CONNECT = "true";
  edge.CONNECTOR_WORKSPACES = {
    east: { name: "Review workspace", origin: east, binding: "INN_EAST" },
    west: { name: "Review workspace", origin: west, binding: "INN_WEST" },
  };
  edge.INN_EAST = edge.INN_WEST = { fetch() { assert.fail("The review must not exchange or use inn credentials"); } };
  edge.DIRECTORY = namespace(ConnectorDirectory, edge);
  const store = edge.DIRECTORY.get("directory");
  const inn = await innThatSignsIn({ OAUTH_WING: "true" });
  const owner = await signIn("review-owner@example.test");
  const other = await signIn("different-owner@example.test");
  for (const [identity, handle] of [[owner, "review-owner"], [other, "different-owner"]]) {
    assert.equal((await call("account/profile", identity.cookie, { handle })).status, 200);
  }
  const send = (path, { cookie, form, payload, marker, origin = stage, fetchSite } = {}) => connector.fetch(new Request(stage + path, {
    method: form || payload ? "POST" : "GET",
    headers: { origin, accept: "application/json", ...(cookie && { cookie }), ...(marker && { authorization: "Bearer " + marker }),
      ...(fetchSite && { "sec-fetch-site": fetchSite }), ...(payload && { "content-type": "application/json" }) },
    body: form ? new URLSearchParams(form) : payload && JSON.stringify(payload),
  }), edge);
  const rpc = async (marker, method, name) => (await send("/mcp", {
    marker, payload: { jsonrpc: "2.0", id: 1, method, ...(name ? { params: { name, arguments: {} } } : {}) },
  })).json();

  async function connectAgent(account, name) {
    const callback = codexCallback("127.0.0.1", 45721);
    const { verifier, challenge } = pkce();
    const start = await send("/oauth/authorize?" + new URLSearchParams({
      client_id: codexClient, redirect_uri: callback, state: "fixture", response_type: "code",
      code_challenge_method: "S256", code_challenge: challenge, resource: stage + "/mcp", scope: "inn",
    }), { cookie: account.cookie });
    assert.equal(start.status, 303);
    const browser = start.headers.get("set-cookie").split(";")[0];
    const cookie = browser + "; " + account.cookie;
    const request = new URL(start.headers.get("location"), stage).searchParams.get("connect");
    const choose = await send("/workspaces/agent", { cookie, form: { request, action: "create", username: name } });
    assert.equal(choose.status, 200);
    const approval = await send("/workspaces/agent", { cookie, form: {
      request, action: "approve", decision: field(await choose.text(), "decision"),
    } });
    assert.equal(approval.status, 303);
    const code = new URL(approval.headers.get("location")).searchParams.get("code");
    const exchanged = await send("/oauth/token", { form: {
      grant_type: "authorization_code", client_id: codexClient, code_verifier: verifier,
      redirect_uri: callback, resource: stage + "/mcp", code,
    } });
    assert.equal(exchanged.status, 200);
    const { access_token: marker } = await exchanged.json();
    const status = JSON.parse((await rpc(marker, "tools/call", "connection_status")).result.content[0].text);
    assert.deepEqual(status.rooms, []);
    return { ...status, marker, cookie };
  }

  const agent = await connectAgent(owner, "review-agent");
  const otherAgent = await connectAgent(other, "other-agent");
  const form = { installation: agent.installation, workspace: "east", origin: east };
  const start = (cookie, fields = form, origin = stage) => send(review, { cookie, form: fields, origin });
  assert.equal((await call("account/session", owner.cookie).then((response) => response.json())).workspaceReview, true);
  const full = await (await send(review, { cookie: agent.cookie })).text();
  assert.match(full, /review-agent/);
  assert.doesNotMatch(full, /other-agent/);
  assert.match(full, /Review workspace · east · https:\/\/east\.pony\.test/);
  assert.match(full, /Review workspace · west · https:\/\/west\.pony\.test/);
  const hidden = await (await send(review, { cookie: otherAgent.cookie })).text();
  assert.match(hidden, /other-agent/);
  assert.doesNotMatch(hidden, /review-agent/);

  assert.equal((await send(review)).status, 401);
  assert.equal((await start(otherAgent.cookie)).status, 404);
  assert.equal((await start(agent.cookie, form, "https://outside.pony.test")).status, 403);
  assert.equal((await start(agent.cookie, { ...form, origin: west })).status, 404);
  assert.equal((await start(agent.cookie, { ...form, workspace: "west" })).status, 404);
  assert.equal((await start(agent.cookie, { ...form, workspace: "unknown" })).status, 404);
  assert.equal((await send("/workspaces?installation=" + agent.installation, { cookie: agent.cookie })).status, 404);
  assert.equal((await send("/workspaces/connect", { cookie: agent.cookie, form: { installation: agent.installation, workspace: "east" } })).status, 400);
  assert.doesNotMatch(await (await send("/workspaces", { cookie: agent.cookie })).text(), new RegExp(agent.installation));

  async function openAtInn() {
    const started = await start(owner.cookie);
    assert.equal(started.status, 303);
    const browser = started.headers.get("set-cookie").split(";")[0];
    const url = new URL(started.headers.get("location"));
    assert.equal(url.origin, east);
    assert.equal(url.pathname, "/oauth/authorize");
    assert.equal(url.searchParams.get("client_id"), STAGING_CLIENT);
    assert.equal(url.searchParams.get("redirect_uri"), stage + "/workspaces/callback");
    assert.equal(url.searchParams.get("resource"), east + "/mcp");
    const screen = await knock(inn.env, "GET", url.pathname + url.search, { at: east });
    assert.equal(screen.status, 200);
    const html = await screen.text();
    assert.match(html, /id="cancel"/);
    return { browser, request: whatThePageWasTold(html).request };
  }

  const opened = await openAtInn();
  const decline = await knock(inn.env, "POST", "/oauth/approve", { at: east, origin: east,
    body: { request: opened.request, deny: true } });
  assert.equal(decline.status, 200);
  const cancel = new URL((await decline.json()).redirect);
  assert.equal(cancel.searchParams.get("error"), "access_denied");
  assert.equal(cancel.searchParams.get("iss"), east);
  const returned = cancel.pathname + cancel.search;
  const withOwner = opened.browser + "; " + owner.cookie;
  assert.equal((await send(returned, { cookie: opened.browser + "; " + other.cookie })).status, 400);
  assert.equal((await send(returned, { cookie: agent.cookie })).status, 400);
  const wrong = new URL(cancel);
  wrong.searchParams.set("iss", west);
  assert.equal((await send(wrong.pathname + wrong.search, { cookie: withOwner })).status, 400);
  const withoutHome = await send(returned, { cookie: opened.browser, fetchSite: "cross-site" });
  assert.match(await withoutHome.text(), /Continue in this browser/);
  const cancelled = await send(returned, { cookie: withOwner });
  assert.equal(cancelled.status, 200);
  assert.match(await cancelled.text(), /Workspace consent was cancelled/);
  assert.equal((await send(returned, { cookie: withOwner })).status, 400);

  const retry = await openAtInn();
  const approved = await approve(inn.env, {
    request: retry.request, invitation: (await inn.invitation()).code, name: "fixture-unexchanged",
  }, { at: east, origin: east });
  assert.equal(approved.status, 200);
  const refused = await send(approved.back.pathname + approved.back.search, { cookie: retry.browser + "; " + owner.cookie });
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /agent’s access is unchanged/);
  assert.equal(store.sql.exec("SELECT count(*) AS total FROM connector_links").one().total, 0);
  assert.equal(store.sql.exec("SELECT count(*) AS total FROM connector_owner_reviews").one().total, 0);
  assert.deepEqual((await rpc(agent.marker, "tools/list")).result.tools.map(({ name }) => name), ["connection_status"]);
  assert.equal((await rpc(agent.marker, "tools/call", "list_workspaces")).error.code, -32601);
});

test("the review route stays off outside staging and its Home link is absent without an inn binding", async () => {
  for (const origin of ["https://app.prancingpony.chat", stage]) {
    const { edge, call, signIn } = homeServiceFixture({ origin });
    edge.HOME_PLUGIN_CONNECT = "true";
    edge.DIRECTORY = namespace(ConnectorDirectory, edge);
    const owner = await signIn("review-owner@example.test");
    assert.equal((await call("account/session", owner.cookie).then((response) => response.json())).workspaceReview, undefined);
    if (origin !== stage) {
      const denied = await connector.fetch(new Request(origin + review, { headers: { cookie: owner.cookie } }), edge);
      assert.equal(denied.status, 404);
    }
  }
});
