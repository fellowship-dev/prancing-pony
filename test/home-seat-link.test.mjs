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
    assert.equal(page.status, 200);
    const browser = page.headers.get("set-cookie").split(";")[0];
    const attempt = (await page.text()).match(/\/home\?connect=([a-f0-9]{64})/)?.[1];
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
  const stale = field(await (await first.post(alice, "create")).text(), "decision");
  assert.ok(stale);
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
  assert.match(consent, /Home management only. Room access: none. Chat actions: none./);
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
  const list = async (owner) => (await send("/workspaces/agents", { cookie: owner.cookie })).text();
  const inventory = await list(alice);
  assert.match(inventory, /My Agents/);
  assert.match(inventory, /Connected · Home management · No room access/);
  assert.equal((inventory.match(/fixture-agent/g) || []).length, 1);
  assert.doesNotMatch(await list(bob), /fixture-agent/);
  const disconnect = (owner) => send("/workspaces/agents", { cookie: owner.cookie, form: { installation: first.target.installation } });
  assert.equal((await disconnect(bob)).status, 404);
  await roomWrite("With the management connection");
  assert.equal((await disconnect(alice)).status, 303);
  assert.equal((await rpc("ping")).status, 401);
  assert.equal((await send("/oauth/token", { form: { grant_type: "refresh_token", refresh_token: refresh, client_id: client, resource } })).status, 400);
  assert.match(await list(alice), /Disconnected · Home management/);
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
