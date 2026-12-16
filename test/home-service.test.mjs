import assert from "node:assert/strict";
import test from "node:test";
import connector from "../connector/src/index.ts";
import home, { HomeBrowserService, HomeAccountDirectory } from "../home/worker.ts";
import { makeEnv, namespace, worker as legacy } from "./inn.mjs";
import { Directory } from "../src/directory.ts";

const origin = "https://app.prancingpony.chat";
const base = origin + "/api/home/";
const cookieOf = (response) => response.headers.get("set-cookie").split(";")[0];

function fixture() {
  const letters = [];
  const env = makeEnv({
    HOME_ENABLED: "true", HOME_STORAGE: "true", HOME_ORIGIN: origin, HOME_ACCOUNT_KEY: "21".repeat(32),
    HOME_EMAIL: { async send(letter) { letters.push(letter); return { messageId: "fixture" }; } },
    HOME_MAIL_FROM: "codes@example.test", HOME_MAIL_REPLY_TO: "help@example.test", OWNER_TOKEN: undefined,
  });
  env.HOME_ACCOUNTS = namespace(HomeAccountDirectory, env);
  const edge = { CONNECTOR_ORIGIN: origin, HOME_ENABLED: "true", HOME_BROWSER: new HomeBrowserService({}, env) };
  const request = (path, cookie, body, headers = {}, url = base) => new Request(url + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      origin, "content-type": "application/json", "cf-connecting-ip": "203.0.113.9",
      ...(cookie ? { cookie } : {}), ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const call = (path, cookie, body, headers) => connector.fetch(request(path, cookie, body, headers), edge);
  async function signIn(email) {
    const sent = await call("account/code", undefined, { email });
    assert.equal(sent.status, 202);
    const { challengeId } = await sent.json();
    const letter = letters.findLast(({ to }) => to === email.toLowerCase());
    assert.match(letter.text, /10 minutes/);
    const code = /\b\d{6}\b/.exec(letter.text)[0];
    const verified = await call("account/verify", cookieOf(sent), { challengeId, code });
    assert.equal(verified.status, 200);
    return { cookie: cookieOf(verified), ...(await verified.json()) };
  }
  return { edge, env, request, call, signIn, directory: env.DIRECTORY.get("directory") };
}

test("the connector composes verified account sessions with one private holder per account", async () => {
  const { call, request, signIn, directory, env, edge } = fixture();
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
  const { edge, env, request, call, signIn } = fixture();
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
