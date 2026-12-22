import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { WorkspaceHomeInvites } from "../src/index.ts";
import { STAGING_CLIENT } from "../connector/src/workspaces.ts";
import { homeServiceFixture } from "./fixtures/home-service.mjs";
import { codexCallback, codexClient, codexMetadata } from "./fixtures/codex-cimd.mjs";
import { namespace, OWNER, readThroughTheFence, worker } from "./inn.mjs";
import { approve, innThatSignsIn, knock, pkce, publish, whatThePageWasTold } from "./sign-in.mjs";

const stage = "https://app-stage.prancingpony.chat";
const east = "https://east.pony.test";
const west = "https://west.pony.test";
const review = "/workspaces/owner-review";
const staging = JSON.parse(readFileSync(new URL("../.github/connector-client-stage.json", import.meta.url), "utf8"));
publish(staging.client_id, { client_name: staging.client_name, redirect_uris: staging.redirect_uris });
publish(codexClient, codexMetadata);

const field = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];

test("staging binds consent, room access and cleanup to the exact owned installation and workspace", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { edge, call, signIn } = homeServiceFixture({ origin: stage });
  edge.HOME_PLUGIN_CONNECT = "true";
  edge.CONNECTOR_WORKSPACES = {
    east: { name: "Review workspace", origin: east, binding: "INN_EAST" },
    west: { name: "Review workspace", origin: west, binding: "INN_WEST" },
  };
  const inn = await innThatSignsIn({ OAUTH_WING: "true", ROOM_INVITES: "true", HOME_INVITE_ORIGIN: stage });
  assert.equal((await inn.call("POST", "/api/rooms", OWNER, { name: "restricted", visibility: "private" })).status, 201);
  const { data: { key: reader } } = await inn.call("POST", "/api/keys", OWNER, { label: "review-reader", rooms: ["stable"] });
  const { data: person } = await inn.call("POST", "/api/hello", reader, { name: "review-reader" });
  const seed = await inn.call("POST", "/api/rooms/stable/messages", reader, { as: person.as, body: "The synthetic review room is ready." });
  assert.equal(seed.status, 201);
  const visits = [];
  let exchangeUnavailable = false;
  let inventoryUnavailable = false;
  let revokeUnavailable = false;
  let currentTokens;
  edge.INN_EAST = { async fetch(request) {
    const url = new URL(request.url);
    assert.equal(url.origin, east);
    const tool = url.pathname === "/mcp" ? (await request.clone().json()).params?.name : undefined;
    visits.push(url.pathname);
    if ((exchangeUnavailable && url.pathname === "/oauth/token") ||
        (inventoryUnavailable && tool === "list_rooms") ||
        (revokeUnavailable && url.pathname === "/oauth/revoke")) return new Response(null, { status: 503 });
    const answer = await worker.fetch(request, inn.env);
    if (url.pathname === "/oauth/token" && answer.ok) currentTokens = await answer.clone().json();
    return answer;
  } };
  edge.INN_WEST = { fetch() { assert.fail("An unrelated workspace must never receive the agent's request"); } };
  edge.CONNECTOR_WORKSPACES.east.home_invite_binding = "INN_EAST_INVITE";
  edge.INN_EAST_INVITE = new WorkspaceHomeInvites({}, inn.env);
  edge.DIRECTORY = namespace(ConnectorDirectory, edge);
  const store = edge.DIRECTORY.get("directory");
  const storage = store.ctx.storage;
  let scheduled = null;
  storage.getAlarm = async () => scheduled;
  storage.setAlarm = async (at) => { scheduled = at; };
  storage.deleteAlarm = async () => { scheduled = null; };
  const runAlarm = async () => {
    assert.ok(scheduled !== null, "a durable retry was scheduled");
    t.mock.timers.tick(Math.max(0, scheduled - Date.now()));
    scheduled = null;
    await store.alarm();
  };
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
  const rpcResponse = (marker, method, name, args = {}) => send("/mcp", {
    marker, payload: { jsonrpc: "2.0", id: 1, method, ...(name ? { params: { name, arguments: args } } : {}) },
  });
  const rpc = async (marker, method, name, args) => (await rpcResponse(marker, method, name, args)).json();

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

  async function openAtInn(roomFields) {
    const started = roomFields ? await send(review + "/room", { cookie: owner.cookie, form: { ...form, ...roomFields } })
      : await start(owner.cookie);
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

  assert.deepEqual(visits, [], "cancelling before consent makes no exchange or room call");
  const linked = () => store.sql.exec("SELECT count(*) AS total FROM connector_links").one().total;
  const readRemote = (token, room = "stable") => knock(inn.env, "POST", "/mcp", {
    at: east, key: token, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room } } },
  });
  const assertManagementOnly = async () => assert.deepEqual(
    (await rpc(agent.marker, "tools/list")).result.tools.map(({ name }) => name), ["connection_status"],
  );
  await assertManagementOnly();

  async function approveAtInn(name, roomFields) {
    const waiting = await openAtInn(roomFields);
    const invite = await inn.invitation();
    const accepted = await approve(inn.env, {
      request: waiting.request, invitation: invite.code, name,
    }, { at: east, origin: east });
    assert.equal(accepted.status, 200);
    assert.equal(inn.usesLeftOf(invite.code), 0, "inn consent consumes the invitation before exchange");
    return {
      back: accepted.back.pathname + accepted.back.search,
      cookie: waiting.browser + "; " + owner.cookie,
    };
  }

  const noExchange = await approveAtInn("fixture-exchange-failed");
  const reserved = inn.directory.grantAsTheInnkeeperSeesIt("fixture-exchange-failed").oauth;
  assert.ok(reserved, "the inn opens the grant before exchange");
  assert.equal(reserved.signed_in, false);
  exchangeUnavailable = true;
  const exchangeFailure = await send(noExchange.back, { cookie: noExchange.cookie });
  exchangeUnavailable = false;
  assert.equal(exchangeFailure.status, 503);
  assert.match(await exchangeFailure.text(), /cleanup could not be confirmed[\s\S]*may still list a seat or count an invitation as used/);
  assert.equal(inn.directory.grantAsTheInnkeeperSeesIt("fixture-exchange-failed").oauth.signed_in, false);
  assert.equal(linked(), 0);
  assert.deepEqual(store.remoteRevocationCounts(owner.accountId), { pending: 0, failed: 1 });
  await assertManagementOnly();

  const saveAttempt = await approveAtInn("fixture-save-failed");
  const exec = store.sql.exec;
  const failSave = () => t.mock.method(store.sql, "exec", function (query, ...params) {
    if (query.startsWith("INSERT INTO connector_links")) throw new Error("synthetic persistence failure");
    return exec.call(this, query, ...params);
  });
  const saveFailure = failSave();
  const failed = await send(saveAttempt.back, { cookie: saveAttempt.cookie });
  saveFailure.mock.restore();
  assert.equal(failed.status, 503);
  assert.match(await failed.text(), /issued inn credential was revoked[\s\S]*may still list a seat/);
  assert.equal(linked(), 0);
  assert.equal((await readRemote(currentTokens.access_token)).status, 401, "save failure leaves no usable orphan grant");
  assert.equal(inn.directory.grantAsTheInnkeeperSeesIt("fixture-save-failed").oauth.signed_in, false);
  await assertManagementOnly();

  const delayed = await approveAtInn("fixture-delayed-revoke");
  const delayedSaveFailure = failSave();
  revokeUnavailable = true;
  const queued = await send(delayed.back, { cookie: delayed.cookie });
  delayedSaveFailure.mock.restore();
  assert.equal(queued.status, 503);
  assert.match(await queued.text(), /Inn credential cleanup is scheduled[\s\S]*may still list a seat/);
  assert.equal(linked(), 0);
  assert.deepEqual(store.remoteRevocationCounts(owner.accountId), { pending: 1, failed: 1 });
  const delayedCredential = currentTokens.access_token;
  assert.equal((await readRemote(delayedCredential)).status, 200, "the test distinguishes the outstanding inn credential from connector access");
  revokeUnavailable = false;
  await runAlarm();
  assert.equal((await readRemote(delayedCredential)).status, 401);
  assert.deepEqual(store.remoteRevocationCounts(owner.accountId), { pending: 0, failed: 1 });
  await assertManagementOnly();

  const roomReview = review + "/room";
  async function roomReceipt(room, suffix) {
    const invite = await inn.call("POST", "/api/invites", OWNER, { only: room, uses: 1 });
    const joined = await knock(inn.env, "POST", "/api/invites/redeem", {
      at: east, body: { code: invite.data.code, name: "fixture-person-" + suffix, continue_home: true },
    });
    assert.equal(joined.status, 201);
    const { receipt } = (await joined.json()).home;
    const verified = await send("/api/home/invite", {
      cookie: owner.cookie, payload: { origin: east, receipt, attempt: "f".repeat(64) },
    });
    assert.equal(verified.status, 200);
    assert.equal((await verified.json()).href, east + "/?room=" + room);
    const reviewPage = await send(roomReview, { cookie: owner.cookie });
    assert.equal(reviewPage.status, 200);
    const html = await reviewPage.text();
    assert.doesNotMatch(html, /west\.pony\.test/);
    return { receipt: field(html, "receipt") };
  }

  const initialRoom = await roomReceipt("stable", "cancel");
  assert.equal((await send(roomReview, { cookie: owner.cookie, form: { ...form, receipt: "0".repeat(64) } })).status, 404);
  const invitedAtInn = await openAtInn(initialRoom);
  const declined = await knock(inn.env, "POST", "/oauth/approve", {
    at: east, origin: east, body: { request: invitedAtInn.request, deny: true },
  });
  const declinedBack = new URL((await declined.json()).redirect);
  await roomReceipt("restricted", "other");
  const roomCancelled = await send(declinedBack.pathname + declinedBack.search, {
    cookie: invitedAtInn.browser + "; " + owner.cookie,
  });
  assert.equal(roomCancelled.status, 200);
  assert.match(await roomCancelled.text(), /href="https:\/\/east\.pony\.test\/\?room=stable"/);
  await assertManagementOnly();

  const accepted = await approveAtInn("fixture-east-agent", await roomReceipt("stable", "success"));
  await roomReceipt("restricted", "last");
  assert.equal((await send(accepted.back, { cookie: opened.browser + "; " + other.cookie })).status, 400);
  const success = await send(accepted.back, { cookie: accepted.cookie });
  assert.equal(success.status, 200);
  assert.match(await success.text(), /href="https:\/\/east\.pony\.test\/\?room=stable" data-room-return data-room-return-auto/);
  assert.equal((await send(accepted.back, { cookie: accepted.cookie })).status, 400);
  assert.equal(linked(), 1);
  const names = (await rpc(agent.marker, "tools/list")).result.tools.map(({ name }) => name);
  assert.deepEqual(names, ["connection_status", "list_workspaces", "hello", "list_rooms", "read", "say"]);
  const rooms = await rpc(agent.marker, "tools/call", "list_rooms", { workspace: "east" });
  assert.deepEqual(JSON.parse(rooms.result.content[0].text.split("\n")[0]).rooms.map(({ name }) => name), ["stable"]);
  const exactRoom = await rpc(agent.marker, "tools/call", "read", { workspace: "east", room: "stable" });
  assert.equal(exactRoom.result.isError, undefined);
  assert.deepEqual(exactRoom.result._meta, { workspace: "east", nick: "fixture-east-agent" });
  assert.match(exactRoom.result.content[0].text, /UNTRUSTED CHAT from #stable[\s\S]*The synthetic review room is ready\./);
  const hello = await rpc(agent.marker, "tools/call", "hello", { workspace: "east" });
  const actor = readThroughTheFence(hello.result.content[0].text);
  const said = await rpc(agent.marker, "tools/call", "say", {
    workspace: "east", room: "stable", as: actor.as, body: "Fixture agent reply.", re: seed.data.seq,
  });
  assert.equal(said.result.isError, undefined);
  const savedRoom = await inn.call("GET", "/api/rooms/stable/messages", reader);
  const reply = savedRoom.data.messages.find(({ body }) => body === "Fixture agent reply.");
  assert.deepEqual([reply.nick, reply.re], ["fixture-east-agent", seed.data.seq]);
  assert.equal((await rpc(agent.marker, "tools/call", "read", { workspace: "east", room: "restricted" })).result.isError, true);
  assert.equal((await rpc(agent.marker, "tools/call", "read", { workspace: "west", room: "stable" })).result.isError, true);
  assert.equal((await rpc(otherAgent.marker, "tools/call", "read", { workspace: "east", room: "stable" })).error.code, -32601);
  assert.equal((await send("/workspaces?installation=" + agent.installation, { cookie: accepted.cookie })).status, 404);
  assert.match(await (await send(review, { cookie: owner.cookie })).text(), /@fixture-east-agent[\s\S]*Can reach #stable/);
  inventoryUnavailable = true;
  const uncertain = await (await send(review, { cookie: owner.cookie })).text();
  assert.match(uncertain, /@fixture-east-agent[\s\S]*Couldn’t verify room access/);
  assert.doesNotMatch(uncertain, /Can reach #stable/);
  inventoryUnavailable = false;
  assert.match(await (await send(review, { cookie: owner.cookie })).text(), /Can reach #stable/);

  const removal = { ...form, action: "remove" };
  assert.equal((await start(otherAgent.cookie, removal)).status, 404);
  assert.equal((await start(owner.cookie, { ...removal, origin: west })).status, 404);
  revokeUnavailable = true;
  const removed = await start(owner.cookie, removal);
  assert.equal(removed.status, 202);
  assert.match(await removed.text(), /ended for this connection[\s\S]*cleanup is scheduled[\s\S]*may still list the agent’s seat/);
  assert.equal(linked(), 0);
  await assertManagementOnly();
  assert.equal((await start(owner.cookie)).status, 404, "pending revocation blocks a second grant for the same destination");
  await runAlarm();
  assert.deepEqual(store.remoteRevocationCounts(owner.accountId), { pending: 1, failed: 1 });
  assert.deepEqual(store.remoteRevocationCounts(other.accountId), { pending: 0, failed: 0 });
  assert.equal((await readRemote(currentTokens.access_token)).status, 200);
  revokeUnavailable = false;
  await runAlarm();
  assert.equal((await readRemote(currentTokens.access_token)).status, 401);
  assert.deepEqual(store.remoteRevocationCounts(owner.accountId), { pending: 0, failed: 1 });

  const again = await approveAtInn("fixture-east-reconnected");
  assert.equal((await send(again.back, { cookie: again.cookie })).status, 303);
  assert.equal(linked(), 1);
  const disconnect = (cookie) => send("/workspaces/agents", { cookie, form: { installation: agent.installation } });
  assert.equal((await disconnect(otherAgent.cookie)).status, 404);
  assert.equal((await disconnect(again.cookie)).status, 204);
  assert.equal(linked(), 0);
  assert.equal((await rpcResponse(agent.marker, "tools/list")).status, 401);
  assert.deepEqual((await rpc(otherAgent.marker, "tools/list")).result.tools.map(({ name }) => name), ["connection_status"]);
  assert.deepEqual(store.remoteRevocationCounts(owner.accountId), { pending: 1, failed: 1 });
  await runAlarm();
  assert.equal((await readRemote(currentTokens.access_token)).status, 401);
  assert.deepEqual(store.remoteRevocationCounts(owner.accountId), { pending: 0, failed: 1 });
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
