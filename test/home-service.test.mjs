import assert from "node:assert/strict";
import test from "node:test";
import connector from "../connector/src/index.ts";
import home, { HomeAccountDirectory } from "../home/worker.ts";
import { worker as legacy } from "./inn.mjs";
import { Directory } from "../src/directory.ts";

import { homeServiceFixture, origin } from "./fixtures/home-service.mjs";
import { sha256 } from "../src/records.ts";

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
