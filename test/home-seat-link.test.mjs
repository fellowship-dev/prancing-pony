import assert from "node:assert/strict";
import test from "node:test";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import sourceWorker, { WorkspaceHomeSeatLinks } from "../src/index.ts";
import { Directory } from "../src/directory.ts";
import { homeServiceFixture, origin } from "./fixtures/home-service.mjs";
import { makeEnv, namespace, OWNER, seatsAt, serverOn } from "./inn.mjs";
import { codexClient as client, codexCallback, codexMetadata } from "./fixtures/codex-cimd.mjs";
import { pkce } from "./sign-in.mjs";
import { sha256 } from "../src/records.ts";

const holder = "fixture-agent-key";
const nick = "fixture-agent";
const callback = codexCallback("127.0.0.1", 43189);
const resource = origin + "/mcp";
const field = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];

async function fixture(t) {
  const { edge, env, request, signIn, call: homeCall } = homeServiceFixture();
  edge.HOME_PLUGIN_CONNECT = edge.HOME_SEAT_LINK_PILOT = "true";
  edge.HOME_SIGNUP_ONLY = env.HOME_SIGNUP_ONLY = "true";
  delete edge.HOME_ENABLED;
  delete env.HOME_ENABLED;
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(String(url), client);
    return Response.json(codexMetadata);
  });
  edge.DIRECTORY = namespace(ConnectorDirectory, edge);
  const sourceEnv = makeEnv({ HOME_SEAT_LINK_HOLDER: holder });
  const source = new WorkspaceHomeSeatLinks({}, sourceEnv);
  env.HOME_SEAT_LINK_SOURCE = source;
  const alice = await signIn("alice@example.test");
  const bob = await signIn("bob@example.test");
  assert.equal((await homeCall("account/profile", alice.cookie, { handle: "alice" })).status, 200);
  assert.equal((await homeCall("account/profile", bob.cookie, { handle: "bob" })).status, 200);
  const call = serverOn(sourceEnv);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "fixture-room" })).status, 201);
  const seat = await seatsAt(call)(holder, nick, [], ["fixture-room"]);
  const other = await seatsAt(call)("other-fixture-key", "other-fixture");
  assert.equal(seat.nick, nick);
  const send = (path, { cookie, form, token, json } = {}) => connector.fetch(new Request(origin + path, {
    method: form || json ? "POST" : "GET",
    headers: { origin, ...(cookie && { cookie }), ...(token && { authorization: "Bearer " + token }),
      ...(json && { "content-type": "application/json" }) },
    body: form ? new URLSearchParams(form) : json && JSON.stringify(json),
  }), edge);
  async function oauth(owner, state) {
    const { verifier, challenge } = pkce();
    const page = await send("/oauth/authorize?" + new URLSearchParams({
      client_id: client, redirect_uri: callback, state, response_type: "code", code_challenge_method: "S256",
      code_challenge: challenge, resource, scope: "inn",
    }));
    assert.equal(page.status, 303);
    const browser = page.headers.get("set-cookie").split(";")[0];
    const attempt = page.headers.get("location")?.match(/^\/home\?connect=([a-f0-9]{64})$/)?.[1];
    assert.ok(attempt);
    const cookies = (principal) => principal.cookie + "; " + browser;
    const opened = await send("/workspaces/home/seat-link?request=" + attempt, { cookie: cookies(owner) });
    assert.equal(opened.status, 200);
    const decoded = (await opened.text()).match(/<p>(\{&quot;accountId&quot;.*?\})<\/p>/)?.[1].replaceAll("&quot;", '"');
    const target = JSON.parse(decoded);
    assert.equal(target.runtime, "codex");
    assert.equal(target.accountId, owner.accountId);
    assert.equal(target.clientId, client);
    return {
      attempt, target, cookies,
      pick: (principal) => send("/workspaces/agent?request=" + attempt, { cookie: cookies(principal) }),
      post: (principal, action, input = {}) => send("/workspaces/agent", {
        cookie: cookies(principal), form: { request: attempt, action, ...input },
      }),
      exchange: (code) => send("/oauth/token", { form: { grant_type: "authorization_code", client_id: client,
        redirect_uri: callback, code_verifier: verifier, resource, code } }),
      preview: (link, principal = owner) => send("/workspaces/home/seat-link", {
        cookie: cookies(principal), form: { request: attempt, proof: JSON.stringify(link) },
      }),
      confirm: (link, principal = owner, cookie = cookies(principal)) =>
        send("/workspaces/home/seat-link", { cookie, form: { request: attempt, attempt: link.attempt,
          inn: link.inn, holder: link.holder, nick: link.nick, runtime: link.runtime } }),
    };
  }
  const sourceForm = (action, key, fields) => sourceWorker.fetch(new Request("https://pony.test/api/home-seat-link/" + action, {
    method: "POST", headers: { authorization: "Bearer " + key }, body: new URLSearchParams(fields),
  }), sourceEnv);
  async function begin(oauth) {
    const response = await sourceForm("begin", OWNER, { ...oauth.target, nick });
    assert.equal(response.status, 200);
    return response.json();
  }
  const approve = async (link, target, key = seat.key) =>
    (await sourceForm("approve", key, { ...target, attempt: link.attempt })).ok;
  const roomWrite = async (body) => {
    const response = await call("POST", "/api/rooms/fixture-room/messages", seat.key, { as: seat.as, body });
    assert.ok(response.status >= 200 && response.status < 300, JSON.stringify(response.data));
    assert.equal((await call("GET", "/api/rooms/fixture-room/messages", seat.key)).status, 200);
  };
  return { edge, env, request, homeCall, alice, bob, source, sourceEnv, sourceForm, other, oauth, begin, approve, roomWrite, send };
}

test("exact-seat ownership and a real OAuth installation work in signup-only mode", async (t) => {
  const { edge, env, request, homeCall, alice, bob, source, sourceEnv, sourceForm, other, oauth, begin, approve, roomWrite, send } = await fixture(t);
  const first = await oauth(alice, "first");
  const competing = await oauth(alice, "competing");
  const stale = "0".repeat(64);
  await roomWrite("Before linking");
  assert.equal((await sourceForm("begin", OWNER, { ...first.target, nick: other.nick })).status, 404);
  assert.equal((await sourceForm("begin", other.key, { ...first.target, nick })).status, 404);
  const link = await begin(first);
  assert.equal((await sourceForm("begin", OWNER, { ...competing.target, accountId: bob.accountId, nick })).status, 404);
  assert.equal((await source.fetch()).status, 404);
  assert.equal((await connector.fetch(request("agents/confirm-seat-link", first.cookies(alice), link), edge)).status, 404);
  assert.equal((await first.confirm(link)).status, 404);
  assert.equal(await approve(link, first.target, other.key), false);
  assert.equal(await approve(link, competing.target), false);
  assert.equal(await approve(link, first.target), true);
  assert.equal((await competing.confirm(link)).status, 404);
  assert.equal((await first.confirm(link, alice, competing.cookies(alice))).status, 404);
  assert.equal((await first.confirm(link, bob)).status, 404);
  assert.equal((await first.confirm({ ...link, runtime: "other" })).status, 404);
  assert.equal((await first.confirm({ ...link, inn: "inn_forged" })).status, 404);
  assert.equal((await first.confirm({ ...link, holder: other.label })).status, 404);
  assert.equal((await first.confirm({ ...link, attempt: "0".repeat(64) })).status, 404);
  delete sourceEnv.HOME_SEAT_LINK_HOLDER;
  assert.equal((await first.confirm(link)).status, 404);
  await roomWrite("During pilot suspension");
  sourceEnv.HOME_SEAT_LINK_HOLDER = holder;
  delete edge.HOME_SEAT_LINK_PILOT;
  assert.equal((await first.confirm(link)).status, 404);
  edge.HOME_SEAT_LINK_PILOT = "true";
  assert.equal((await first.preview(link, bob)).status, 404);
  const consent = await (await first.preview(link)).text();
  assert.match(consent, /Approve seat link/);
  assert.match(consent, /Agent management only. Room access: none. Chat actions: none./);
  assert.match(consent, new RegExp(alice.accountId));
  assert.match(consent, new RegExp(first.target.installation));
  assert.match(consent, /fixture-agent/);
  const presented = Object.fromEntries(["attempt", "inn", "holder", "nick", "runtime"].map((name) => [name, field(consent, name)]));
  assert.deepEqual((await Promise.all([first.confirm(presented), first.confirm(presented)])).map(({ status }) => status), [303, 303]);
  assert.equal((await first.post(alice, "approve", { decision: stale })).status, 400);
  assert.equal((await first.post(alice, "create")).status, 400);
  assert.equal((await first.post(bob, "create")).status, 400);
  assert.doesNotMatch(await (await first.pick(bob)).text(), /fixture-agent/);
  const picker = await (await first.pick(alice)).text();
  const id = field(picker, "agent");
  assert.match(id, /^agent-/);
  assert.equal((picker.match(/fixture-agent/g) || []).length, 1);
  assert.equal((await competing.post(alice, "select", { agent: id })).status, 400);
  const decision = field(await (await first.post(alice, "select", { agent: id })).text(), "decision");
  const approved = await first.post(alice, "approve", { decision });
  assert.equal(approved.status, 303);
  const bounce = new URL(approved.headers.get("location"));
  assert.equal(bounce.searchParams.get("state"), "first");
  const traded = await first.exchange(bounce.searchParams.get("code"));
  assert.equal(traded.status, 200);
  const { access_token: token, refresh_token: refresh } = await traded.json();
  const rpc = (method, name) => send("/mcp", { token, json: { jsonrpc: "2.0", id: 1, method, params: { name, arguments: {} } } });
  const list = async (owner) => (await send("/workspaces/agents", { cookie: owner.cookie })).text();
  assert.match(await list(alice), /Waiting for check-in · Agent management/);
  assert.doesNotMatch(await list(alice), /Connected · Agent management/);
  const status = await (await rpc("tools/call", "connection_status")).json();
  assert.deepEqual(JSON.parse(status.result.content[0].text), {
    installation: first.target.installation, owner: alice.accountId, agent: id, runtime: "codex", rooms: [], actions: [], manage: origin + "/workspaces/agents",
  });
  for (const tool of ["read", "say", "dm", "inbox", "wake"]) {
    assert.equal((await (await rpc("tools/call", tool)).json()).error.code, -32601);
  }
  for (const path of ["conversations/read", "conversations/dm", "agents/start", "agents/prepare", "invite"]) {
    assert.equal((await homeCall(path, alice.cookie, {})).status, 404);
  }
  env.DIRECTORY.wakesAs(Directory);
  const homeDirectory = env.DIRECTORY.get("directory");
  assert.deepEqual(homeDirectory.homeAgentsFor(alice.accountId), []);
  assert.equal(homeDirectory.linkedHomeSeats(alice.accountId).length, 1);
  const inventory = await list(alice);
  assert.match(inventory, /My Agents/);
  assert.match(inventory, /Connected · Agent management · No room access/);
  assert.equal((inventory.match(/fixture-agent/g) || []).length, 1);
  assert.doesNotMatch(await list(bob), /fixture-agent/);
  const disconnect = (owner) => send("/workspaces/agents", { cookie: owner.cookie, form: { installation: first.target.installation } });
  assert.equal((await disconnect(bob)).status, 404);
  await roomWrite("With the management connection");
  assert.equal((await disconnect(alice)).status, 303);
  assert.equal((await rpc("ping")).status, 401);
  assert.equal((await send("/oauth/token", { form: { grant_type: "refresh_token", refresh_token: refresh, client_id: client, resource } })).status, 400);
  assert.match(await list(alice), /Disconnected · Agent management/);
  assert.equal((await first.confirm(link)).status, 404);
  await roomWrite("After disconnect");
});

test("expiry, same-handle replacement, and original key rollover invalidate the seat proof", async (t) => {
  const { alice, sourceEnv, other, oauth, begin, approve } = await fixture(t);
  const first = await oauth(alice, "expiry");
  const sourceDirectory = sourceEnv.DIRECTORY.get("directory");
  let link = await begin(first);
  assert.equal(await approve(link, first.target), true);
  sourceDirectory.sql.exec("UPDATE home_seat_link_attempts SET expires = 0");
  assert.equal((await first.confirm(link)).status, 404);
  assert.equal(await approve(link, first.target), false);
  link = await begin(first);
  assert.equal(await approve(link, first.target), true);
  sourceEnv.DIRECTORY.wakesAs(Directory);
  const restarted = sourceEnv.DIRECTORY.get("directory");
  restarted.moveNick(nick, other.label);
  assert.equal((await first.confirm(link)).status, 404);
  assert.equal(await approve(link, first.target, other.key), false);
  restarted.moveNick(nick, holder);
  restarted.sql.exec("UPDATE keys SET hash = ? WHERE label = ?", await sha256("rotated-fixture-key"), holder);
  assert.equal((await first.confirm(link)).status, 404);
  assert.equal(await approve(link, first.target, "rotated-fixture-key"), false);
});

test("a fresh proof cannot transfer an already owned seat", async (t) => {
  const { alice, bob, sourceEnv, oauth, begin, approve, env } = await fixture(t);
  const first = await oauth(alice, "owner");
  const link = await begin(first);
  assert.equal(await approve(link, first.target), true);
  assert.equal((await first.confirm(link)).status, 303);
  sourceEnv.DIRECTORY.get("directory").sql.exec("UPDATE home_seat_link_attempts SET expires = 0");
  const competing = await oauth(bob, "competing");
  const proof = await begin(competing);
  assert.equal(await approve(proof, competing.target), true);
  assert.equal((await competing.confirm(proof)).status, 404);
  assert.equal((await first.confirm(link)).status, 404);
  const store = env.DIRECTORY.get("directory");
  assert.equal(store.linkedHomeSeats(alice.accountId).length, 1);
  assert.deepEqual(store.linkedHomeSeats(bob.accountId), []);
});


test("cancellation and expiry let the same owner recover one adopted identity", async (t) => {
  const { alice, bob, sourceEnv, env, oauth, begin, approve, send, roomWrite } = await fixture(t);
  const first = await oauth(alice, "cancel-before-code");
  const firstProof = await begin(first);
  assert.equal(await approve(firstProof, first.target), true);
  assert.equal((await first.confirm(firstProof)).status, 303);
  const id = field(await (await first.pick(alice)).text(), "agent");
  const staged = field(await (await first.post(alice, "select", { agent: id })).text(), "decision");
  assert.ok(staged);
  const denied = await first.post(alice, "deny");
  assert.equal(new URL(denied.headers.get("location")).searchParams.get("error"), "access_denied");
  assert.equal((await first.post(alice, "approve", { decision: staged })).status, 400);
  assert.equal((await first.confirm(firstProof)).status, 404);
  const list = async () => (await send("/workspaces/agents", { cookie: alice.cookie })).text();
  assert.match(await list(), /Start app sign-in again/);

  const second = await oauth(alice, "expire-after-code");
  const secondProof = await begin(second);
  assert.equal(await approve(secondProof, second.target), true);
  assert.equal((await second.confirm(secondProof)).status, 303);
  assert.equal(field(await (await second.pick(alice)).text(), "agent"), id);
  const decision = field(await (await second.post(alice, "select", { agent: id })).text(), "decision");
  const approved = await second.post(alice, "approve", { decision });
  const secondCode = new URL(approved.headers.get("location")).searchParams.get("code");
  const { access_token: staleToken, refresh_token: staleRefresh } = await (await second.exchange(secondCode)).json();
  assert.ok(staleToken && staleRefresh);
  assert.match(await list(), /Waiting for check-in/);
  const homeDirectory = env.DIRECTORY.get("directory");
  homeDirectory.sql.exec("UPDATE home_seat_links SET reservation_expires = 0");
  assert.match(await list(), /Start app sign-in again/);

  const checkIn = (token) => send("/mcp", { token, json: {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "connection_status", arguments: {} },
  } });
  assert.equal((await (await checkIn(staleToken)).json()).result.isError, true);
  sourceEnv.DIRECTORY.get("directory").sql.exec("UPDATE home_seat_link_attempts SET expires = 0");
  const stranger = await oauth(bob, "stranger");
  const strangerProof = await begin(stranger);
  assert.equal(await approve(strangerProof, stranger.target), true);
  assert.equal((await stranger.confirm(strangerProof)).status, 404);
  sourceEnv.DIRECTORY.get("directory").sql.exec("UPDATE home_seat_link_attempts SET expires = 0");

  const final = await oauth(alice, "new-consent");
  const proof = await begin(final);
  assert.equal(await approve(proof, final.target), true);
  assert.equal((await final.confirm(proof)).status, 303);
  assert.equal((await checkIn(staleToken)).status, 401);
  assert.equal((await send("/oauth/token", { form: { grant_type: "refresh_token",
    refresh_token: staleRefresh, client_id: client, resource } })).status, 400);
  assert.equal((await second.exchange(secondCode)).status, 400);
  assert.equal(field(await (await final.pick(alice)).text(), "agent"), id);
  assert.equal((await list()).match(/fixture-agent/g).length, 1);
  assert.deepEqual(homeDirectory.linkedHomeSeats(alice.accountId).map((seat) => seat.id), [id]);
  assert.deepEqual(homeDirectory.homeAgentsFor(alice.accountId), []);
  const lastDecision = field(await (await final.post(alice, "select", { agent: id })).text(), "decision");
  const last = await final.post(alice, "approve", { decision: lastDecision });
  assert.equal(last.status, 303);
  const code = new URL(last.headers.get("location")).searchParams.get("code");
  const { access_token: token } = await (await final.exchange(code)).json();
  const result = await (await checkIn(token)).json();
  assert.equal(JSON.parse(result.result.content[0].text).agent, id);
  await roomWrite("After recovering the management connection");
});

test("a source change after proof leaves the verified management confirmation valid", async (t) => {
  const { alice, source, sourceEnv, env, oauth, begin, approve } = await fixture(t);
  const first = await oauth(alice, "authority");
  const proof = await begin(first);
  assert.equal(await approve(proof, first.target), true);
  assert.equal((await first.preview(proof)).status, 200);
  const check = source.proof.bind(source);
  t.mock.method(source, "proof", async (...args) => {
    const verified = await check(...args);
    assert.ok(verified);
    const rotated = await sha256("fixture-next-key");
    sourceEnv.DIRECTORY.get("directory").sql.exec("UPDATE keys SET hash = ? WHERE label = ?", rotated, holder);
    delete sourceEnv.HOME_SEAT_LINK_HOLDER;
    return verified;
  });
  assert.equal((await first.confirm(proof)).status, 303);
  const kept = env.DIRECTORY.get("directory").linkedHomeSeats(alice.accountId);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].installation, first.target.installation);
  assert.equal(await check(proof.attempt, first.target, proof.inn), null);
  assert.deepEqual(env.DIRECTORY.get("directory").homeAgentsFor(alice.accountId), []);
});

for (const termination of ["runtime revocation", "authorization-code replay"]) {
  test(`${termination} releases an unfinished seat link without changing the original seat`, async (t) => {
    const { alice, env, oauth, begin, approve, send, roomWrite } = await fixture(t);
    const first = await oauth(alice, "unfinished");
    const proof = await begin(first);
    assert.equal(await approve(proof, first.target), true);
    assert.equal((await first.confirm(proof)).status, 303);
    const id = field(await (await first.pick(alice)).text(), "agent");
    const decision = field(await (await first.post(alice, "select", { agent: id })).text(), "decision");
    const approved = await first.post(alice, "approve", { decision });
    const code = new URL(approved.headers.get("location")).searchParams.get("code");
    const { access_token: access, refresh_token: refresh } = await (await first.exchange(code)).json();
    assert.ok(access && refresh);
    await roomWrite("Before ending an unfinished installation");
    if (termination === "runtime revocation") {
      const revoked = await send("/oauth/revoke", { form: { client_id: client, token: refresh } });
      assert.equal(revoked.status, 200);
    } else {
      assert.equal((await first.exchange(code)).status, 400);
    }
    const callStatus = (token) => send("/mcp", { token, json: {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "connection_status", arguments: {} },
    } });
    assert.equal((await callStatus(access)).status, 401);
    const renewed = await send("/oauth/token", { form: { grant_type: "refresh_token", refresh_token: refresh, client_id: client, resource } });
    assert.equal(renewed.status, 400);
    const linked = env.DIRECTORY.get("directory").linkedHomeSeats(alice.accountId);
    assert.equal(linked[0].retryable, true);
    assert.equal(linked[0].disconnectedAt, null);
    const again = await oauth(alice, "recovered");
    const fresh = await begin(again);
    assert.equal(await approve(fresh, again.target), true);
    assert.equal((await again.confirm(fresh)).status, 303);
    assert.equal(field(await (await again.pick(alice)).text(), "agent"), id);
    assert.equal((await first.exchange(code)).status, 400);
    await roomWrite("After recovering the adopted agent");
  });
}
