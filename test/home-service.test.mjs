import assert from "node:assert/strict";
import test from "node:test";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import home, { HomeAccountDirectory } from "../home/worker.ts";
import { namespace, OWNER, worker as legacy } from "./inn.mjs";
import { Directory } from "../src/directory.ts";
import { WorkspaceHomeInvites } from "../src/index.ts";

import { homeServiceFixture, origin } from "./fixtures/home-service.mjs";
import { sha256 } from "../src/records.ts";

import { CALLBACK, CLAUDE, CLAUDE_CODE, ON_THIS_COMPUTER, approve, innThatSignsIn, pkce, publish, whatThePageWasTold } from "./sign-in.mjs";

const cookieOf = (response) => response.headers.get("set-cookie").split(";")[0];
const homePage = origin + "/home";

test("the connector composes verified account sessions with one private holder per account", async () => {
  const { call, request, signIn, directory, env, edge } = homeServiceFixture();
  const alice = await signIn("alice@example.test");
  const bob = await signIn("bob@example.test");
  const again = await signIn("ALICE@example.test");
  assert.equal(again.accountId, alice.accountId);
  const forged = { accountId: alice.accountId, owner: true, as: "owner" };
  const forgedHeaders = { authorization: "Bearer owner-secret", "x-home-account": alice.accountId };
  assert.equal((await call("conversations/hello", undefined, forged, forgedHeaders)).status, 401);
  assert.equal((await call("conversations/hello", bob.cookie, forged, forgedHeaders)).status, 400);
  assert.equal((await call("conversations/hello", alice.cookie, {}, { origin: "https://outside.test" })).status, 403);
  assert.equal((await call("conversations/hello", alice.cookie, {}, { "sec-fetch-site": "cross-site" })).status, 401);
  assert.equal((await call("conversations/hello", alice.cookie, {}, { upgrade: "websocket" })).status, 404);
  assert.equal((await call("conversations/hello", alice.cookie, { large: "x".repeat(16385) })).status, 413);
  const hello = async (cookie) => {
    const response = await call("conversations/hello", cookie, {});
    assert.equal(response.status, 200);
    const identity = await response.json();
    assert.deepEqual(Object.keys(identity), ["nick"]);
    return identity.nick;
  };
  const [nick, retried, other] = await Promise.all([hello(alice.cookie), hello(again.cookie), hello(bob.cookie)]);
  const larger = new Request(request("conversations/hello", alice.cookie, {}), { body: " ".repeat(3000) + "{}" });
  assert.equal((await connector.fetch(larger, edge)).status, 200);
  const accountBody = new Request(request("account/code", alice.cookie, {}), { body: " ".repeat(3000) + "{}" });
  assert.equal((await connector.fetch(accountBody, edge)).status, 413);
  assert.equal(nick, retried);
  assert.notEqual(nick, other);
  assert.equal(await directory.holderOf(nick), nick);
  assert.deepEqual(directory.workspaceMembers().map(({ nick }) => nick).sort(), [nick, other].sort());
  assert.deepEqual(await (await call("conversations/workspace_members", bob.cookie, {})).json(), { members: [{ nick: other }] });
  assert.deepEqual(await (await call("conversations/list_rooms", alice.cookie, {})).json(), { rooms: [] });
  assert.equal((await call("conversations/dm", alice.cookie, { names: [other] })).status, 404);
  // Seed a stored room directly. Creating it through an agent grant is a later unit.
  const room = "dm-home-" + (await sha256(alice.accountId)).slice(0, 32) + "-" + "a".repeat(24);
  assert.equal(directory.openHomeGroup({ room, sides: [{ name: nick, holder: nick }, { name: other, holder: other }] }).room, room);
  assert.deepEqual((await (await call("conversations/list_rooms", alice.cookie, {})).json()).rooms.map(({ name }) => name), [room]);
  assert.deepEqual(await (await call("conversations/list_rooms", bob.cookie, {})).json(), { rooms: [] });
  assert.equal((await call("conversations/read", bob.cookie, { room })).status, 404);

  for (const action of ["read", "search", "say"]) {
    assert.equal((await call("conversations/" + action, alice.cookie, {
      room: "dm-home-" + "a".repeat(32) + "-" + "b".repeat(24),
      ...(action === "search" ? { q: "private" } : action === "say" ? { body: "private" } : {}),
    })).status, 404);
  }
  for (const action of ["socket", "watch", "create_room", "toString"]) {
    assert.equal((await call("conversations/" + action, alice.cookie, {})).status, 404);
  }
  assert.equal((await legacy.fetch(request("account/session", alice.cookie), env)).status, 404);
  assert.equal((await legacy.fetch(request("api/rooms", undefined, undefined, forgedHeaders, origin + "/"), env)).status, 404);
  assert.equal((await call("account/logout", alice.cookie, {})).status, 204);
  assert.equal((await call("conversations/hello", alice.cookie, {})).status, 401);

  await directory.revokeKey(nick);
  assert.equal((await call("conversations/hello", again.cookie, {})).status, 401);
  assert.equal((await call("account/session", again.cookie)).status, 200);
  assert.deepEqual(directory.workspaceMembers().map(({ nick }) => nick), [other]);
});

test("public service ingress stays closed and disabling either side preserves Home", async () => {
  const { edge, env, request, call, signIn } = homeServiceFixture();
  const { cookie, accountId } = await signIn("owner@example.test");
  const who = await (await call("conversations/hello", cookie, {})).json();
  for (const path of ["account/session", "conversations/hello"]) {
    const req = request(path, cookie, path.startsWith("conversations") ? {} : undefined);
    assert.equal((await home.fetch(req, env)).status, 404);
    assert.equal((await edge.HOME_BROWSER.fetch(req)).status, 404);
  }
  assert.equal((await connector.fetch(request("account/session", cookie, undefined, {}, "https://alias.test/api/home/"), edge)).status, 404);
  delete edge.HOME_ENABLED;
  assert.equal((await call("account/session", cookie)).status, 404);
  edge.HOME_ENABLED = "true";
  assert.equal((await call("account/code", undefined, { email: "other@example.test" }, {
    "cf-connecting-ip": "", "x-real-ip": "203.0.113.11", "x-forwarded-for": "203.0.113.12",
  })).status, 503);
  delete env.HOME_ENABLED;
  assert.equal((await call("account/session", cookie)).status, 404);
  env.HOME_ENABLED = "true";
  env.HOME_ACCOUNTS.wakesAs(HomeAccountDirectory);
  env.DIRECTORY.wakesAs(Directory);
  assert.deepEqual(await (await call("account/session", cookie)).json(), { accountId });
  assert.deepEqual(await (await call("conversations/hello", cookie, {})).json(), who);
});

test("signup-only mode can verify an account without opening conversations or agent setup", async () => {
  const { edge, env, request, call, signIn } = homeServiceFixture();
  edge.HOME_ENABLED = "false";
  edge.HOME_SIGNUP_ONLY = "true";
  env.HOME_ENABLED = "false";
  env.HOME_SIGNUP_ONLY = "true";
  const { cookie, accountId } = await signIn("signup-only@example.test");
  assert.deepEqual(await (await call("account/session", cookie)).json(), { accountId, signupOnly: true });

  edge.HOME_ENABLED = "true";
  env.HOME_ENABLED = "true";
  for (const path of ["agents/start", "conversations/hello", "conversations/say", "conversations/list_rooms", "invite"]) {
    assert.equal((await call(path, cookie, {})).status, 404);
    assert.equal((await edge.HOME_BROWSER.browser(request(path, cookie, {}), "203.0.113.9")).status, 404);
  }
  const privateAccounts = env.HOME_ACCOUNTS.get("home");
  assert.deepEqual(await privateAccounts.agentInventory(request("agents", cookie)), { status: 404 });
  assert.equal((await privateAccounts.disconnectAgent(request("agents/disconnect", cookie, {}))).status, 404);
  assert.equal(await privateAccounts.inviteSelection(request("invite", cookie)), null);
  assert.equal(await privateAccounts.inviteAttempt(request("invite", cookie, {}), "https://pony.test", "pony", "a".repeat(64)), null);

  delete edge.HOME_SIGNUP_ONLY;
  assert.deepEqual(await (await call("account/session", cookie)).json(), { accountId, signupOnly: true });
  assert.equal((await call("agents/setup", cookie)).status, 404);
  edge.HOME_SIGNUP_ONLY = "true";
  delete env.HOME_SIGNUP_ONLY;
  assert.deepEqual(await (await call("account/session", cookie)).json(), { accountId, signupOnly: true });
  assert.equal((await call("conversations/hello", cookie, {})).status, 404);
  assert.equal((await call("account/logout", cookie, {})).status, 204);
  assert.equal((await call("account/session", cookie)).status, 401);
});

test("only the configured canonical Home route serves the shell", async () => {
  const { edge } = homeServiceFixture();
  const served = [];
  edge.HOME_ASSETS = { fetch(request) {
    served.push(new URL(request.url).pathname);
    return Promise.resolve(new Response(request.method === "HEAD" ? null : "<main>Home shell</main>", {
      headers: { "content-type": "text/html", "cache-control": "public, max-age=3600" },
    }));
  } };
  const get = (url = homePage, method = "GET") => connector.fetch(new Request(url, { method }), edge);
  const landing = await get(homePage + "?chat=private");
  assert.equal(landing.status, 200);
  assert.equal(landing.headers.get("cache-control"), "no-store");
  assert.equal(landing.headers.get("referrer-policy"), "strict-origin");
  assert.equal(await landing.text(), "<main>Home shell</main>");
  assert.equal((await get(homePage, "HEAD")).status, 200);
  assert.equal((await get(homePage, "POST")).status, 405);
  for (const path of ["/home.html", "/home/", "/start", "/app/main.js"]) {
    assert.equal((await get(origin + path)).status, 404);
  }
  assert.deepEqual(served, ["/home.html", "/home.html"]);
  assert.equal((await get(origin + "/mcp", "POST")).status, 401);
  assert.equal((await get("https://other.test/home")).status, 404);
  delete edge.HOME_BROWSER;
  assert.equal((await get()).status, 404);
  edge.HOME_BROWSER = {};
  delete edge.HOME_ENABLED;
  assert.equal((await get()).status, 404);
  assert.equal((await get(origin + "/app/home.js")).status, 404);
});

test("verified Home starts two independent OAuth installs without any team workspace", { timeout: 10_000 }, async (t) => {
  const { edge, env, call, signIn, directory } = homeServiceFixture();
  edge.CONNECTOR_WORKSPACES = {};
  edge.DIRECTORY = namespace(ConnectorDirectory, edge);
  const store = edge.DIRECTORY.get("directory");
  let alice = await signIn("alice@example.test");
  const bob = await signIn("bob@example.test");
  const home = edge.HOME_BROWSER;
  const activationEntered = Promise.withResolvers();
  const activationReleased = Promise.withResolvers();
  const activation = t.mock.method(home, "activateAgent", async () => {
    activationEntered.resolve();
    await activationReleased.promise;
    throw new Error("fixture outage");
  });

  const send = (path, { cookie, body, headers } = {}) => connector.fetch(new Request(origin + path, {
    method: body ? "POST" : "GET",
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    body,
  }), edge);
  const launch = (owner, name, runtime) => call("agents/start", owner?.cookie, { name, runtime });
  async function begin(browser, client, callback, state, overrides = {}, expected = 200, consentPage = true) {
    const keys = pkce();
    const response = await send("/oauth/authorize?" + new URLSearchParams({
      response_type: "code", client_id: client, redirect_uri: callback,
      code_challenge_method: "S256", code_challenge: keys.challenge, state, resource: origin + "/mcp",
      ...overrides,
    }), { cookie: browser });
    assert.equal(response.status, expected);
    if (expected !== 200 || !consentPage) return response;
    const page = await response.text();
    assert.match(page, /Allow private chats/);
    assert.doesNotMatch(page, /first workspace|invitation/i);
    const request = page.match(/name="request" value="([a-f0-9]{64})"/)?.[1];
    assert.ok(request);
    return { request, keys, state, callback, client, page };
  }
  const consent = (attempt, browser, owner, choice = "home", more = {}, source = origin) =>
    send("/workspaces/home/consent", {
      cookie: [browser, owner?.cookie].filter(Boolean).join("; "),
      headers: { origin: source },
      body: new URLSearchParams({ request: attempt.request, consent: choice, ...more }),
    });
  const token = (attempt, back, more = {}) => send("/oauth/token", {
    body: new URLSearchParams({
      grant_type: "authorization_code", client_id: attempt.client, code: back.searchParams.get("code"),
      code_verifier: attempt.keys.verifier, redirect_uri: attempt.callback, resource: origin + "/mcp", ...more,
    }),
  });
  const rpc = async (token, method, params) => {
    const response = await send("/mcp", {
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).result;
  };
  const tool = (bearer, name, args) => rpc(bearer, "tools/call", { name, arguments: args });
  const agents = async (person) => (await (await call("agents", person.cookie)).json()).agents;
  const approvedAt = (attempt, response) => {
    assert.equal(response.status, 303);
    const back = new URL(response.headers.get("location"));
    assert.equal(back.origin + back.pathname, attempt.callback);
    assert.equal(back.searchParams.get("iss"), origin);
    assert.equal(back.searchParams.get("state"), attempt.state);
    assert.match(back.searchParams.get("code"), /^pony_ac_[a-f0-9]{64}$/);
    return back;
  };

  assert.equal((await launch(null, "First", "other")).status, 401);
  const started = await launch(alice, "First", "other");
  assert.equal(started.status, 200);
  const browser = cookieOf(started);
  const launched = await started.json();
  assert.match(launched.id, /^[a-f0-9]{64}$/);
  assert.equal(launched.endpoint, origin + "/mcp");
  const status = async (owner, cookie = browser) => (await (await call("agents/setup", owner.cookie + "; " + cookie)).json()).setup;
  assert.equal((await status(alice)).id, launched.id);
  assert.equal((await status(alice)).phase, "install");
  assert.equal(await status(bob), null);
  assert.equal(await status(alice, "unrelated=1"), null);
  assert.equal((await call("agents/setup", browser)).status, 401);
  await begin(browser, CLAUDE, CALLBACK, "bad-redirect", { redirect_uri: "https://wrong.test/callback" }, 400);
  await begin(browser, CLAUDE, CALLBACK, "", {}, 400);
  const abandoned = await begin(browser, CLAUDE, CALLBACK, "abandoned");
  assert.doesNotMatch(abandoned.page, /Agent: First/);
  const anotherAccount = await begin(browser + "; " + bob.cookie, CLAUDE, CALLBACK, "other-account");
  assert.doesNotMatch(anotherAccount.page, /Agent: First/);
  const denied = await begin(browser + "; " + alice.cookie, CLAUDE, CALLBACK, "denied");
  assert.match(denied.page, /Agent: First/);
  assert.doesNotMatch(denied.page, /restores its access to Personal chats/);
  assert.equal((await status(alice)).phase, "approval");
  assert.equal((await status(alice)).appName, "Claude (claude.ai)");
  assert.equal((await consent(abandoned, browser, alice)).status, 400);
  assert.equal((await consent(denied, browser, bob)).status, 400);
  assert.equal((await consent(denied, "", alice)).status, 400);
  assert.equal((await consent(denied, browser, alice, "home", {}, "https://wrong.test")).status, 403);
  assert.equal((await consent(denied, browser, alice, "home", { state: "wrong" })).status, 400);
  const cancelled = await consent(denied, browser, alice, "deny");
  assert.equal(cancelled.status, 303);
  const deniedBack = new URL(cancelled.headers.get("location"));
  assert.deepEqual([deniedBack.searchParams.get("error"), deniedBack.searchParams.get("state"), deniedBack.searchParams.get("iss")],
    ["access_denied", "denied", origin]);
  assert.equal(deniedBack.searchParams.has("code"), false);
  assert.equal((await status(alice)).phase, "denied");
  assert.equal((await consent(denied, browser, alice)).status, 400);
  assert.deepEqual(await agents(alice), []);

  const stale = await begin(browser, CLAUDE, CALLBACK, "cancelled-start-is-gone", {}, 400);
  assert.match(await stale.text(), /choose Add agent again/);
  assert.equal(cookieOf(await call("agents/start", alice.cookie + "; " + browser, { name: "First", runtime: "other" })), browser);
  const expired = await begin(browser, CLAUDE, CALLBACK, "expired");
  store.sql.exec("UPDATE connector_home_starts SET expires = 0");
  assert.equal((await status(alice)).phase, "expired");
  assert.equal((await consent(expired, browser, alice)).status, 400);
  const restarted = await call("agents/start", alice.cookie + "; " + browser, { name: "First", runtime: "other" });
  assert.equal(restarted.status, 200);
  assert.equal(cookieOf(restarted), browser);
  const beforeExpiry = await begin(browser, CLAUDE, CALLBACK, "code-expires");
  const expiredBack = approvedAt(beforeExpiry, await consent(beforeExpiry, browser, alice));
  store.sql.exec("UPDATE oauth_codes SET expires_at = 0");
  assert.equal((await token(beforeExpiry, expiredBack)).status, 400);
  assert.deepEqual(await agents(alice), []);

  const first = await begin(browser, CLAUDE, CALLBACK, "first");
  env.HOME_SIGNUP_ONLY = "true";
  assert.equal((await consent(first, browser, alice)).status, 400);
  delete env.HOME_SIGNUP_ONLY;
  const confirmations = await Promise.all([consent(first, browser, alice), consent(first, browser, alice)]);
  assert.deepEqual(confirmations.map(({ status }) => status).sort(), [303, 400]);
  const back = approvedAt(first, confirmations.find(({ status }) => status === 303));
  assert.equal((await status(alice)).phase, "approved");
  assert.equal((await status(alice)).agentId, undefined);
  assert.equal((await token(first, back, { redirect_uri: CALLBACK + "?extra=yes" })).status, 400);
  assert.equal((await token(first, back, { code_verifier: pkce().verifier })).status, 400);
  assert.equal((await token(first, back, { client_id: CLAUDE_CODE })).status, 400);
  assert.equal((await token(first, back, { resource: origin + "/api/home/mcp" })).status, 400);
  assert.deepEqual(await agents(alice), []);
  assert.equal(store.sql.exec("SELECT * FROM connector_installations").toArray().length, 0);
  assert.equal(activation.mock.callCount(), 0);
  env.HOME_SIGNUP_ONLY = "true";
  const blockedExchange = await token(first, back);
  assert.equal(blockedExchange.status, 400);
  assert.equal((await blockedExchange.json()).error, "invalid_grant");
  delete env.HOME_SIGNUP_ONLY;
  const exchange = token(first, back);
  const exchanged = await Promise.race([exchange, activationEntered.promise]);
  if (!exchanged) activationReleased.resolve();
  assert.ok(exchanged, "the token exchange must finish without entering private activation");
  assert.equal(exchanged.status, 200);
  const access = (await exchanged.json()).access_token;
  const pendingInstallation = store.sql.exec("SELECT installation FROM connector_installations").toArray()[0].installation;
  assert.equal((await call("agents/prepare", bob.cookie + "; " + browser, {
    installation: pendingInstallation, name: "Stolen", runtime: "other",
  })).status, 404);

  await rpc(access, "initialize", {});
  await rpc(access, "tools/list", {});
  assert.equal(activation.mock.callCount(), 0);
  const slow = tool(access, "list_workspaces", {});
  await activationEntered.promise;
  const pendingManager = "/workspaces?installation=" + pendingInstallation;
  const ownerCookies = browser + "; " + alice.cookie;
  const otherCookies = browser + "; " + bob.cookie;
  const pendingVisible = async (cookie) =>
    (await (await send("/workspaces", { cookie })).text()).includes(pendingInstallation);
  try {
    await t.test("workspace access stays owner-bound through pending activation and its expiry", async () => {
      assert.deepEqual(await agents(alice), []);
      assert.equal((await send(pendingManager, { cookie: ownerCookies })).status, 200);
      assert.equal(await pendingVisible(ownerCookies), true);
      for (const cookie of [browser, otherCookies]) {
        assert.equal((await send(pendingManager, { cookie })).status, 404);
        assert.equal(await pendingVisible(cookie), false);
      }
      await rpc(access, "ping", {});
      const [{ browser: bound, expires }] = store.sql.exec(
        "SELECT browser, expires FROM connector_installations WHERE installation = ?", pendingInstallation,
      ).toArray();
      const [{ expires: activationExpires }] = store.sql.exec(
        "SELECT expires FROM connector_home_activation WHERE installation = ?", pendingInstallation,
      ).toArray();
      assert.equal(activationExpires, expires, "pending ownership and connector access expire together after exchange");
      const standalone = "app-0123456789abcdef0123";
      const standaloneManager = "/workspaces?installation=" + standalone;
      store.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", standalone, bound, "standalone.fixture", expires);
      try {
        assert.equal((await send(standaloneManager, { cookie: browser })).status, 200);
        store.sql.exec("UPDATE connector_installations SET expires = 0 WHERE installation = ?", pendingInstallation);
        store.sql.exec("UPDATE connector_home_activation SET expires = 0 WHERE installation = ?", pendingInstallation);
        for (const cookie of [ownerCookies, otherCookies, browser]) {
          assert.equal((await send(pendingManager, { cookie })).status, 404);
          assert.equal(await pendingVisible(cookie), false);
          assert.equal((await send(standaloneManager, { cookie })).status, 200);
        }
      } finally {
        store.sql.exec("UPDATE connector_installations SET expires = ? WHERE installation = ?", expires, pendingInstallation);
        store.sql.exec("UPDATE connector_home_activation SET expires = ? WHERE installation = ?", activationExpires, pendingInstallation);
        store.sql.exec("DELETE FROM connector_installations WHERE installation = ?", standalone);
      }
    });
  } finally {
    activationReleased.resolve();
  }
  assert.deepEqual(JSON.parse((await slow).content[0].text).workspaces, []);
  assert.equal(activation.mock.callCount(), 1);
  activation.mock.restore();
  const listed = await tool(access, "list_workspaces", {});
  const firstHome = JSON.parse(listed.content[0].text).workspaces;
  assert.deepEqual(firstHome.map(({ id }) => id), ["home"]);
  assert.equal((await send(pendingManager, { cookie: ownerCookies })).status, 200);
  assert.equal(await pendingVisible(ownerCookies), true);
  assert.equal((await send(pendingManager, { cookie: otherCookies })).status, 404);
  assert.equal(await pendingVisible(otherCookies), false);
  assert.equal((await agents(alice))[0].grants[0].status, "waiting-for-check-in");
  assert.equal((await agents(alice))[0].firstCallAt, null);
  assert.equal((await status(alice)).agentId, firstHome[0].nick);
  assert.equal((await tool(access, "hello", { workspace: "home" }))._meta.nick, firstHome[0].nick);
  assert.equal((await agents(alice))[0].grants[0].status, "connected");
  assert.equal((await agents(alice))[0].firstReplyAt, null);
  assert.deepEqual(await agents(bob), []);

  const secondStart = await call("agents/start", alice.cookie + "; " + browser, { name: "Second", runtime: "claude-code" });
  assert.equal(secondStart.status, 200);
  assert.equal(cookieOf(secondStart), browser);
  const second = await begin(browser, CLAUDE_CODE, ON_THIS_COMPUTER, "second");
  const secondBack = approvedAt(second, await consent(second, browser, alice));
  const secondToken = await token(second, secondBack);
  assert.equal(secondToken.status, 200);
  const { access_token: secondAccess, refresh_token: secondRefresh } = await secondToken.json();
  const secondHello = await tool(secondAccess, "hello", { workspace: "home" });
  assert.notEqual(secondHello._meta.nick, firstHome[0].nick);
  const owned = await agents(alice);
  assert.deepEqual(owned.map(({ name, runtime }) => [name, runtime]).sort(), [["First", "other"], ["Second", "claude-code"]]);
  assert.equal(store.sql.exec("SELECT installation FROM connector_installations").toArray().length, 2);
  assert.equal(store.sql.exec("SELECT * FROM connector_links").toArray().length, 0);
  const homeRows = directory.homeAgentsFor(alice.accountId);
  assert.equal(new Set(homeRows.map(({ keyHash }) => keyHash)).size, 2);
  assert.equal((await tool(access, "hello", { workspace: "home" }))._meta.nick, firstHome[0].nick);

  const participants = [firstHome[0].nick, secondHello._meta.nick];
  const roster = await call("conversations/workspace_members", alice.cookie, {});
  assert.equal(roster.status, 200);
  const { members } = await roster.json();
  assert.ok(participants.every((nick) => members.some((member) => member.nick === nick)));
  const open = async (names) => {
    const response = await call("conversations/dm", alice.cookie, { names });
    assert.equal(response.status, 200);
    const chat = await response.json();
    assert.equal(chat.may_say, true);
    return chat.room;
  };
  const room = await open(participants);
  assert.equal(await open([...participants].reverse()), room);
  assert.equal((await call("conversations/dm", bob.cookie, { names: participants })).status, 404);
  const browserPost = { room, body: "Fixture group prompt", once: "fixture-group-prompt" };
  const sends = await Promise.all(Array.from({ length: 2 }, () => call("conversations/say", alice.cookie, browserPost)));
  assert.ok(sends.every(({ status }) => status === 200));
  const [{ seq: prompt }, { seq: retry }] = await Promise.all(sends.map((response) => response.json()));
  assert.equal(prompt, retry);
  assert.ok(Number.isSafeInteger(prompt));
  const firstReply = JSON.parse((await tool(access, "say", {
    workspace: "home", room, re: prompt, body: "Fixture first answer", once: "fixture-first-answer",
  })).content[0].text);
  const secondRead = await tool(secondAccess, "read", { workspace: "home", room });
  assert.match(secondRead.content[0].text, /Fixture first answer/);
  await tool(secondAccess, "say", {
    workspace: "home", room, re: firstReply.seq, body: "Fixture reply to first answer", once: "fixture-second-answer",
  });
  const history = await call("conversations/read", alice.cookie, { room, peek: true });
  assert.equal(history.status, 200);
  const { messages } = await history.json();
  assert.equal(messages.filter(({ body }) => body === browserPost.body).length, 1);
  assert.ok(messages.some(({ nick, re, body }) =>
    nick === participants[1] && re === firstReply.seq && body === "Fixture reply to first answer"));
  assert.equal((await call("conversations/read", bob.cookie, { room })).status, 404);

  const teamOrigin = "https://team.pony.test";
  const team = await innThatSignsIn({ HOME_INVITE_ORIGIN: origin, ROOM_INVITES: "true" });
  publish("https://raw.githubusercontent.com/fellowship-dev/prancing-pony/main/.github/connector-client.json", {
    redirect_uris: [origin + "/workspaces/callback"],
  });
  edge.CONNECTOR_WORKSPACES.team = {
    name: "Team", origin: teamOrigin, binding: "INN_TEAM", home_invite_binding: "INN_TEAM_HOME",
  };
  edge.INN_TEAM = { fetch: (request) => legacy.fetch(request, team.env) };
  edge.INN_TEAM_HOME = new WorkspaceHomeInvites({}, team.env);
  const { data: { code: inviteCode } } = await team.call("POST", "/api/invites", OWNER, { uses: 1 });
  const redemption = await edge.INN_TEAM.fetch(new Request(teamOrigin + "/api/invites/redeem", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
    body: JSON.stringify({ code: inviteCode, name: "alice-member", continue_home: true }),
  }));
  assert.equal(redemption.status, 201);
  const joined = await redemption.json();
  assert.equal((await call("invite", alice.cookie, {
    origin: teamOrigin, receipt: joined.home.receipt, attempt: "a".repeat(64),
  })).status, 200);
  const bothCookies = browser + "; " + alice.cookie;
  const installation = homeRows.find(({ nick }) => nick === firstHome[0].nick).installation;
  const chooserPage = await send("/workspaces?workspace=team", { cookie: bothCookies });
  assert.match(await chooserPage.text(), new RegExp("installation=" + installation + "&amp;workspace=team"));
  const manageTeam = "/workspaces?installation=" + installation + "&workspace=team";
  const selectedPage = await send(manageTeam, { cookie: bothCookies });
  assert.match(await selectedPage.text(), /Selected workspace: Team[\s\S]+Continue to Team approval/);
  const switched = await send(manageTeam, { cookie: browser + "; " + bob.cookie });
  assert.doesNotMatch(await switched.text(), /Selected workspace:/);
  await team.directory.setGrantAccessHash("alice-member", await sha256("replacement-key"));
  const rotated = await send(manageTeam, { cookie: bothCookies });
  assert.doesNotMatch(await rotated.text(), /Selected workspace:/);
  const unknownSelection = await send("/workspaces?installation=" + installation + "&workspace=unknown", { cookie: browser });
  assert.doesNotMatch(await unknownSelection.text(), /Selected workspace:/);
  assert.equal(store.sql.exec("SELECT * FROM connector_links").toArray().length, 0);
  const startTeam = (cookie) => send("/workspaces/connect", {
    cookie, headers: { origin },
    body: new URLSearchParams({ installation, workspace: "team" }),
  });
  assert.equal((await startTeam(browser)).status, 400);
  assert.equal((await startTeam(browser + "; " + bob.cookie)).status, 400);
  const teamStart = await startTeam(bothCookies);
  assert.equal(teamStart.status, 303);
  assert.equal((await tool(access, "hello", { workspace: "team" })).isError, true);
  const teamPage = await edge.INN_TEAM.fetch(new Request(teamStart.headers.get("location")));
  const teamRequest = whatThePageWasTold(await teamPage.text()).request;
  const teamGrant = await approve(team.env, { request: teamRequest, invitation: (await team.invitation()).code, name: "team-agent" }, {
    at: teamOrigin, origin: teamOrigin,
  });
  assert.equal(teamGrant.status, 200);
  const workspaceCallback = teamGrant.back.pathname + teamGrant.back.search;
  const crossSite = await send(workspaceCallback, { cookie: browser, headers: { "sec-fetch-site": "cross-site" } });
  assert.equal(crossSite.status, 200);
  assert.match(await crossSite.text(), /Continue in this browser/);
  assert.equal((await send(workspaceCallback, { cookie: browser + "; " + bob.cookie })).status, 400);
  assert.equal((await send(workspaceCallback, { cookie: bothCookies })).status, 303);
  assert.equal((await tool(access, "hello", { workspace: "team" }))._meta.nick, "team-agent");
  assert.equal((await tool(secondAccess, "hello", { workspace: "team" })).isError, true);

  const secondInstallation = homeRows.find(({ nick }) => nick === secondHello._meta.nick).installation;
  store.sql.exec("UPDATE oauth_grants SET refresh_expires_at = 0 WHERE label = ?", secondInstallation);
  assert.equal((await send("/oauth/token", { body: new URLSearchParams({
    grant_type: "refresh_token", client_id: CLAUDE_CODE, refresh_token: secondRefresh, resource: origin + "/mcp",
  }) })).status, 400);
  let ownerBrowser = { cookie: alice.cookie + "; " + browser };
  const expiredRow = (await agents(ownerBrowser)).find(({ id }) => id === secondHello._meta.nick);
  assert.equal(expiredRow.grants[0].status, "disconnected");
  assert.equal(expiredRow.canReconnect, false);
  assert.equal((await status(alice)).phase, "expired", "an exchanged OAuth code cannot keep expired setup pending");
  assert.equal((await call("agents/prepare", ownerBrowser.cookie, { id: expiredRow.id })).status, 404);

  await t.test("Home logout isolates personal consent and private rooms across accounts on the same browser", async () => {
    const started = await call("agents/start", ownerBrowser.cookie, { agentId: expiredRow.id });
    assert.equal(started.status, 200);
    const { id: pendingId } = await started.json();
    assert.equal(cookieOf(started), browser);
    const { challenge } = pkce();
    const consentPath = "/oauth/authorize?" + new URLSearchParams({
      response_type: "code", client_id: CLAUDE_CODE, redirect_uri: ON_THIS_COMPUTER,
      code_challenge_method: "S256", code_challenge: challenge, state: "shared-browser-recovery", resource: origin + "/mcp",
    });
    const getConsent = async (cookie) => {
      const page = await send(consentPath, { cookie });
      assert.equal(page.status, 200);
      assert.equal(page.headers.get("cache-control"), "no-store");
      return page.text();
    };
    const consentForA = await getConsent(ownerBrowser.cookie);
    assert.match(consentForA, /This reconnects Second and restores its access to Personal chats/);
    assert.match(consentForA, /Allow private chats/);
    const logout = await call("account/logout", ownerBrowser.cookie, {});
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get("set-cookie"), /^__Host-pony-home=.*Max-Age=0/);
    assert.equal((await call("account/session", alice.cookie)).status, 401);
    assert.equal((await call("agents/setup", browser)).status, 401);
    assert.doesNotMatch(await getConsent(browser), /This reconnects Second|Allow private chats/);

    const nextOwner = await signIn("bob@example.test", "203.0.113.43");
    assert.equal(nextOwner.accountId, bob.accountId);
    const nextBrowser = { cookie: nextOwner.cookie + "; " + browser };
    assert.deepEqual(await agents(nextBrowser), []);
    assert.equal(await status(nextOwner), null);
    assert.equal((await call("conversations/read", nextBrowser.cookie, { room, peek: true })).status, 404);
    assert.deepEqual((await (await call("conversations/list_rooms", nextBrowser.cookie, {})).json()).rooms, []);
    for (const visit of ["first load", "reload"]) {
      const page = await getConsent(nextBrowser.cookie);
      assert.match(page, /account that started this connection/, visit);
      assert.doesNotMatch(page, /This reconnects Second|Allow private chats/, visit);
    }
    assert.equal((await call("account/logout", nextBrowser.cookie, {})).status, 204);
    alice = await signIn("alice@example.test", "203.0.113.44");
    ownerBrowser = { cookie: alice.cookie + "; " + browser };
    assert.equal((await status(alice)).id, pendingId);
    const returned = await getConsent(ownerBrowser.cookie);
    assert.match(returned, /This reconnects Second and restores its access to Personal chats/);
    const request = returned.match(/name="request" value="([a-f0-9]{64})"/)?.[1];
    assert.ok(request);
    const cancelled = await consent({ request }, browser, alice, "deny");
    assert.equal(cancelled.status, 303);
    const callback = new URL(cancelled.headers.get("location"));
    assert.equal(callback.searchParams.get("error"), "access_denied");
    assert.equal(callback.searchParams.has("code"), false);
    assert.equal((await status(alice)).phase, "denied");
    const returnedHistory = await call("conversations/read", ownerBrowser.cookie, { room, peek: true });
    assert.equal(returnedHistory.status, 200);
    assert.match(await returnedHistory.text(), /Fixture first answer/);
  });

  await t.test("Home logout hides the previously linked team identity on a shared browser", async () => {
    const formerOwnerPage = await send(manageTeam, { cookie: ownerBrowser.cookie });
    assert.equal(formerOwnerPage.status, 200);
    assert.equal((await formerOwnerPage.text()).includes("team-agent"), true, "fixture has a linked identity");
    assert.equal((await call("account/logout", ownerBrowser.cookie, {})).status, 204);
    const nextOwner = await signIn("bob@example.test", "203.0.113.45");
    const nextBrowser = nextOwner.cookie + "; " + browser;
    const workspaceList = async () => JSON.parse((await tool(access, "list_workspaces", {})).content[0].text).workspaces.map(({ id }) => id);
    assert.deepEqual(await workspaceList(), ["home", "team"], "Home logout does not change runtime grants");
    const managementVisibility = [];
    for (const cookie of [browser, nextBrowser, nextBrowser]) {
      const manager = await send(manageTeam, { cookie });
      managementVisibility.push((await manager.text()).includes("team-agent"));
      const listing = await send("/workspaces", { cookie });
      assert.equal((await listing.text()).includes(installation), false);
      const revoke = await send("/workspaces/revoke", { cookie, headers: { origin },
        body: new URLSearchParams({ installation, workspace: "team" }) });
      assert.equal(revoke.status, 404);
      assert.equal((await startTeam(cookie)).status, 400);
    }
    assert.deepEqual(await workspaceList(), ["home", "team"], "refused browser actions preserve runtime listing");
    assert.equal((await tool(access, "hello", { workspace: "team" }))._meta.nick, "team-agent");
    assert.equal((await call("account/logout", nextBrowser, {})).status, 204);
    alice = await signIn("alice@example.test", "203.0.113.46");
    ownerBrowser = { cookie: alice.cookie + "; " + browser };
    assert.equal((await (await send(manageTeam, { cookie: ownerBrowser.cookie })).text()).includes("team-agent"), true);
    assert.deepEqual(managementVisibility, [false, false, false], "signed-out, account B, and account B reload must hide A's linked identity");
    assert.match(await (await send("/workspaces", { cookie: ownerBrowser.cookie })).text(), new RegExp(installation));
    const revoke = await send("/workspaces/revoke", { cookie: ownerBrowser.cookie, headers: { origin },
      body: new URLSearchParams({ installation, workspace: "team" }) });
    assert.equal(revoke.status, 303);
    assert.deepEqual(await workspaceList(), ["home"]);
    assert.equal((await tool(access, "hello", { workspace: "team" })).isError, true);
  });

  const choose = async (state) => {
    const { challenge } = pkce();
    return send("/oauth/authorize?" + new URLSearchParams({
      response_type: "code", client_id: CLAUDE_CODE, redirect_uri: ON_THIS_COMPUTER,
      code_challenge_method: "S256", code_challenge: challenge, ...(state ? { state } : {}), resource: origin + "/mcp",
    }), { cookie: browser });
  };
  assert.equal((await launch(ownerBrowser, "Second", "claude-code")).status, 200);
  const chooser = await (await choose("cancel-with-team")).text();
  assert.match(chooser, /Allow private chats/);
  assert.match(chooser, /Choose a team workspace/);
  const noState = await choose();
  assert.equal(noState.status, 200);
  const legacyTeamChooser = await noState.text();
  assert.match(legacyTeamChooser, /Choose the first workspace/);
  assert.doesNotMatch(legacyTeamChooser, /Allow private chats/);
  const cancelRequest = chooser.match(/name="request" value="([a-f0-9]{64})"/)[1];
  assert.equal((await consent({ request: cancelRequest }, browser, alice, "deny")).status, 303);
  const teamChooser = await (await choose("team-after-cancel")).text();
  assert.match(teamChooser, /Choose the first workspace/);
  assert.doesNotMatch(teamChooser, /Allow private chats/);

  assert.equal((await launch(ownerBrowser, "Pending Home choice", "claude-code")).status, 200);
  const homeTeamChooser = await begin(ownerBrowser.cookie, CLAUDE_CODE, ON_THIS_COMPUTER, "home-team-choice");
  const selectTeam = (cookie) => send("/workspaces/connect", {
    cookie, headers: { origin }, body: new URLSearchParams({ request: homeTeamChooser.request, workspace: "team" }),
  });
  assert.equal((await selectTeam(browser + "; " + bob.cookie)).status, 400);
  const selectedTeam = await selectTeam(ownerBrowser.cookie);
  assert.equal(selectedTeam.status, 303);
  const teamState = new URL(selectedTeam.headers.get("location")).searchParams.get("state");
  const cancelTeam = (cookie) => send("/workspaces/callback?" + new URLSearchParams({
    state: teamState, iss: teamOrigin, error: "access_denied",
  }), { cookie });
  assert.equal((await cancelTeam(browser + "; " + bob.cookie)).status, 400);
  const cancelledTeam = await cancelTeam(ownerBrowser.cookie);
  assert.equal(cancelledTeam.status, 303);
  assert.equal(new URL(cancelledTeam.headers.get("location")).searchParams.get("error"), "access_denied");

  delete edge.CONNECTOR_WORKSPACES.team;
  assert.equal((await launch(ownerBrowser, "Second", "claude-code")).status, 200);
  const recovery = await begin(browser, CLAUDE_CODE, ON_THIS_COMPUTER, "fresh-after-expiry");
  const recovered = await token(recovery, approvedAt(recovery, await consent(recovery, browser, alice)));
  assert.equal(recovered.status, 200);
  const newIdentity = await tool((await recovered.json()).access_token, "hello", { workspace: "home" });
  assert.notEqual(newIdentity._meta.nick, expiredRow.id);
  assert.equal((await agents(ownerBrowser)).find(({ id }) => id === expiredRow.id).grants[0].status, "disconnected");
  assert.equal((await token(first, back)).status, 400);
  assert.equal((await send("/mcp", {
    headers: { authorization: "Bearer " + access, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  })).status, 401);
  const revokedRow = (await agents(ownerBrowser)).find(({ id }) => id === firstHome[0].nick);
  assert.equal(revokedRow.grants[0].status, "disconnected");
  assert.equal(revokedRow.canReconnect, false);

  const restore = (owner, agentId) => call("agents/start", owner.cookie, { agentId });
  assert.equal((await restore(bob, expiredRow.id)).status, 404);
  assert.equal((await restore(ownerBrowser, newIdentity._meta.nick)).status, 409, "live installations cannot be replaced");
  assert.equal(expiredRow.connectionAction, "sign-in");
  assert.equal((await restore(ownerBrowser, expiredRow.id)).status, 200);
  const declinedRestore = await begin(browser + "; " + alice.cookie, CLAUDE_CODE, ON_THIS_COMPUTER, "decline-restoration");
  assert.equal(new URL((await consent(declinedRestore, browser, alice, "deny")).headers.get("location")).searchParams.get("error"), "access_denied");
  assert.equal(directory.homeAgentFor(secondInstallation).holder, expiredRow.id);
  assert.equal((await restore(ownerBrowser, expiredRow.id)).status, 200);
  const review = await begin(browser, CLAUDE_CODE, ON_THIS_COMPUTER, "review-existing", {}, 200, false);
  const reviewPage = await review.text();
  assert.match(reviewPage, /Review agent access/);
  assert.doesNotMatch(reviewPage, /Second|Allow private chats/);
  const reviewLink = reviewPage.match(/href="([^"]+)">Review agent access/)?.[1]?.replaceAll("&amp;", "&");
  assert.match(reviewLink, /^\/oauth\/authorize\?/);
  const following = await send(reviewLink, { cookie: browser + "; " + alice.cookie });
  assert.equal(following.status, 200);
  assert.match(await following.text(), /This reconnects Second and restores its access to Personal chats/);
  const wrongReview = await begin(browser + "; " + bob.cookie, CLAUDE_CODE, ON_THIS_COMPUTER, "wrong-recovery-owner", {}, 200, false);
  assert.doesNotMatch(await wrongReview.text(), /Second|Allow private chats/);
  const restoreAttempt = await begin(browser + "; " + alice.cookie, CLAUDE_CODE, ON_THIS_COMPUTER, "restore-existing");
  assert.match(restoreAttempt.page, /This reconnects Second and restores its access to Personal chats/);
  assert.doesNotMatch(restoreAttempt.page, /existing chats|chat history/);
  assert.equal((await consent(restoreAttempt, browser, bob)).status, 400);
  const restoreToken = await token(restoreAttempt, approvedAt(restoreAttempt, await consent(restoreAttempt, browser, alice)));
  assert.equal(restoreToken.status, 200);
  assert.equal(directory.homeAgentFor(secondInstallation).holder, expiredRow.id, "approval and token exchange alone do not change Home");
  const restoredAccess = (await restoreToken.json()).access_token;
  assert.equal((await tool(restoredAccess, "hello", { workspace: "home" }))._meta.nick, expiredRow.id);
  assert.equal(directory.homeAgentFor(secondInstallation), null);
  const supersededManager = "/workspaces?installation=" + secondInstallation;
  assert.equal((await send(supersededManager, { cookie: browser + "; " + bob.cookie })).status, 404);
  assert.equal((await send(supersededManager, { cookie: ownerBrowser.cookie })).status, 200);
  assert.equal((await agents(alice)).filter(({ id }) => id === expiredRow.id).length, 1);
  assert.match((await tool(restoredAccess, "read", { workspace: "home", room })).content[0].text, /Fixture first answer/);
  assert.equal(store.sql.exec("SELECT * FROM connector_links WHERE installation != ?", installation).toArray().length, 0);

  const noChats = await launch(bob, "Quiet agent", "claude-code");
  const quietBrowser = cookieOf(noChats);
  const quiet = await begin(quietBrowser + "; " + bob.cookie, CLAUDE_CODE, ON_THIS_COMPUTER, "quiet-first");
  assert.match(quiet.page, /Agent: Quiet agent/);
  assert.doesNotMatch(quiet.page, /restores its access to Personal chats/);
  const quietToken = await token(quiet, approvedAt(quiet, await consent(quiet, quietBrowser, bob)));
  assert.equal(quietToken.status, 200);
  const quietHello = await tool((await quietToken.json()).access_token, "hello", { workspace: "home" });
  const quietId = quietHello._meta.nick;
  assert.deepEqual((await (await call("conversations/list_rooms", bob.cookie, {})).json()).rooms, []);
  const quietInstallation = directory.homeAgentsFor(bob.accountId).find(({ holder }) => holder === quietId).installation;
  store.sql.exec("UPDATE connector_installations SET expires = 0 WHERE installation = ?", quietInstallation);
  assert.equal((await restore({ cookie: bob.cookie + "; " + quietBrowser }, quietId)).status, 200);
  const quietReview = await begin(quietBrowser + "; " + bob.cookie, CLAUDE_CODE, ON_THIS_COMPUTER, "quiet-recovery");
  assert.match(quietReview.page, /This reconnects Quiet agent and restores its access to Personal chats/);
  assert.doesNotMatch(quietReview.page, /existing chats|chat history/);

  assert.equal((await launch(ownerBrowser, "Unused", "claude-code")).status, 200);
  const unused = await begin(browser, CLAUDE_CODE, ON_THIS_COMPUTER, "unused-before-signup-only");
  const unusedBack = approvedAt(unused, await consent(unused, browser, alice));
  const unusedExchange = await token(unused, unusedBack);
  assert.equal(unusedExchange.status, 200);
  const unusedAccess = (await unusedExchange.json()).access_token;
  env.HOME_SIGNUP_ONLY = "true";
  assert.equal((await token(unused, unusedBack)).status, 400);
  delete env.HOME_SIGNUP_ONLY;
  assert.equal((await send("/mcp", {
    headers: { authorization: "Bearer " + unusedAccess, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  })).status, 401);
});
