import assert from "node:assert/strict";
import test from "node:test";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import worker, { Directory, WorkspaceHomeInvites } from "../src/index.ts";
import { HomeBrowserService, HomeAccountDirectory } from "../home/worker.ts";
import { sha256 } from "../src/records.ts";
import { makeEnv, namespace, OWNER, serverOn } from "./inn.mjs";

const homeOrigin = "https://app.prancingpony.chat";
const teamOrigin = "https://pony.test";

function fixture(atHome = homeOrigin) {
  const letters = [];
  const home = makeEnv({
    HOME_ENABLED: "true", HOME_STORAGE: "true", HOME_ORIGIN: atHome, HOME_ACCOUNT_KEY: "29".repeat(32),
    HOME_EMAIL: { async send(letter) { letters.push(letter); return { messageId: "fixture" }; } },
    HOME_MAIL_FROM: "codes@example.test", HOME_MAIL_REPLY_TO: "help@example.test",
  });
  home.HOME_ACCOUNTS = namespace(HomeAccountDirectory, home);
  const team = makeEnv({ ROOM_INVITES: "true", HOME_INVITE_ORIGIN: atHome });
  const teamCall = serverOn(team);
  const teamDirectory = team.DIRECTORY.get("directory");
  const workspaceInvites = new WorkspaceHomeInvites({}, team);
  const edge = {
    HOME_ENABLED: "true", CONNECTOR_ORIGIN: atHome, HOME_BROWSER: new HomeBrowserService({}, home),
    CONNECTOR_WORKSPACES: {
      team: { name: "Team", origin: teamOrigin, binding: "INN_TEAM", home_invite_binding: "INN_TEAM_HOME" },
      other: { name: "Other", origin: "https://other.example.test", binding: "INN_TEAM", home_invite_binding: "INN_TEAM_HOME" },
    },
    INN_TEAM: { fetch() { throw new Error("unexpected workspace HTTP request"); } },
    INN_TEAM_HOME: workspaceInvites,
  };
  const homeCall = (path, cookie, body, origin = atHome) => connector.fetch(new Request(atHome + "/api/home/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      origin, "content-type": "application/json", "cf-connecting-ip": "203.0.113.9",
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }), edge);
  const cookieOf = (response) => response.headers.get("set-cookie").split(";")[0];

  async function signIn(email) {
    const sent = await homeCall("account/code", null, { email });
    assert.equal(sent.status, 202);
    const { challengeId } = await sent.json();
    const code = /\b\d{6}\b/.exec(letters.findLast(({ to }) => to === email).text)[0];
    const verified = await homeCall("account/verify", cookieOf(sent), { challengeId, code });
    assert.equal(verified.status, 200);
    return { cookie: cookieOf(verified), accountId: (await verified.json()).accountId };
  }

  const invite = async () => {
    const made = await teamCall("POST", "/api/invites", OWNER, { uses: 1 });
    assert.equal(made.status, 201);
    return made.data.code;
  };

  const redeem = (code, name) => teamCall("POST", "/api/invites/redeem", null, { code, name, continue_home: true });
  const complete = (cookie, attempt, receipt, origin = teamOrigin) => homeCall("invite", cookie, { origin, attempt, receipt });
  return { edge, home, team, teamCall, teamDirectory, signIn, invite, redeem, complete, homeCall, workspaceInvites };
}

test("the real Home route binds a receipt to the first verified account and attempt, then recovers retries", async () => {
  const world = fixture();
  const alice = await world.signIn("alice@example.test");
  const bob = await world.signIn("bob@example.test");
  const attempt = "a".repeat(64);
  const code = await world.invite();
  const result = await world.redeem(code, "alice");
  assert.equal(result.status, 201);
  assert.equal((await world.redeem(code, "second")).status, 410);
  const { receipt } = result.data.home;
  assert.equal((await world.complete(null, attempt, receipt)).status, 401);
  assert.equal((await world.complete(alice.cookie, attempt, receipt, "https://elsewhere.example")).status, 404);
  assert.equal((await world.complete(alice.cookie, attempt, receipt, "https://other.example.test")).status, 409);
  assert.equal((await world.homeCall("invite", alice.cookie, { origin: teamOrigin, attempt, receipt }, teamOrigin)).status, 403);
  assert.equal((await world.complete(alice.cookie, attempt, result.data.key)).status, 400);
  assert.equal((await world.teamCall("POST", "/internal/home-invite-proof", result.data.key, { attempt, receipt })).status, 404);
  assert.equal(world.workspaceInvites.fetch().status, 404);

  world.edge.INN_TEAM_HOME = {
    async consume(...args) {
      assert.equal(await world.workspaceInvites.consume(...args), true);
      throw new Error("fixture dropped the workspace RPC response");
    },
  };
  assert.equal((await world.complete(alice.cookie, attempt, receipt)).status, 503);
  world.edge.INN_TEAM_HOME = world.workspaceInvites;
  assert.equal((await world.complete(bob.cookie, attempt, receipt)).status, 409);
  assert.equal((await world.complete(alice.cookie, "b".repeat(64), receipt)).status, 409);
  const recovered = await Promise.all([
    world.complete(alice.cookie, attempt, receipt),
    world.complete(alice.cookie, attempt, receipt),
  ]);
  for (const response of recovered) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { workspace: "team", name: "Team", href: teamOrigin + "/" });
  }

  world.teamDirectory.setGrantAccessHash("alice", await sha256("replacement-key"));
  assert.equal((await world.complete(alice.cookie, attempt, receipt)).status, 409);
  assert.deepEqual(await (await world.homeCall("invite", alice.cookie)).json(), { selection: null });

  const racingReceipt = (await world.redeem(await world.invite(), "racing")).data.home.receipt;
  const finish = await Promise.all([
    world.complete(alice.cookie, "c".repeat(64), racingReceipt),
    world.complete(bob.cookie, "c".repeat(64), racingReceipt),
  ]);
  assert.deepEqual(finish.map(({ status }) => status).sort(), [200, 409]);
});

test("Home resumes only the verified workspace of the active session", async () => {
  const world = fixture();
  const alice = await world.signIn("alice@example.test");
  const bob = await world.signIn("bob@example.test");
  const joined = await world.redeem(await world.invite(), "alice");
  const { receipt } = joined.data.home;
  const resume = async (cookie) => {
    const response = await world.homeCall("invite", cookie);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    return (await response.json()).selection;
  };
  assert.equal(await resume(alice.cookie), null);
  assert.equal(await world.workspaceInvites.resume(await sha256(receipt), "a".repeat(64), homeOrigin, teamOrigin), false);
  assert.equal((await world.complete(alice.cookie, "a".repeat(64), receipt)).status, 200);

  world.home.HOME_ACCOUNTS.wakesAs(HomeAccountDirectory);
  assert.deepEqual(await resume(alice.cookie), { workspace: "team", name: "Team", href: teamOrigin + "/" });
  assert.equal(await resume(bob.cookie), null);
  assert.equal(await resume(null), null);

  const binding = world.edge.CONNECTOR_WORKSPACES.team;
  delete binding.home_invite_binding;
  assert.equal(await resume(alice.cookie), null);
  binding.home_invite_binding = "INN_TEAM_HOME";
  binding.origin = "https://replacement.example.test";
  assert.equal(await resume(alice.cookie), null);
  binding.origin = teamOrigin;
  delete world.team.HOME_INVITE_ORIGIN;
  assert.equal(await resume(alice.cookie), null);
  world.team.HOME_INVITE_ORIGIN = homeOrigin;

  assert.equal((await world.homeCall("account/logout", alice.cookie, {})).status, 204);
  assert.equal(await resume(alice.cookie), null);
  const again = await world.signIn("alice@example.test");
  assert.equal(again.accountId, alice.accountId);
  assert.equal(await resume(again.cookie), null);

  const second = await world.redeem(await world.invite(), "new-member");
  assert.equal((await world.complete(again.cookie, "b".repeat(64), second.data.home.receipt)).status, 200);
  assert.equal((await resume(again.cookie)).workspace, "team");
  world.teamDirectory.sql.exec("UPDATE home_invite_receipts SET expires_at = 0");
  assert.equal(await resume(again.cookie), null);
});

test("an expired or disabled continuation preserves the original workspace entry", async () => {
  const world = fixture();
  const { cookie } = await world.signIn("alice@example.test");
  const attempt = "a".repeat(64);
  const joined = await world.redeem(await world.invite(), "recent");
  const { receipt } = joined.data.home;
  world.teamDirectory.sql.exec("UPDATE home_invite_receipts SET expires_at = 0");
  assert.equal((await world.complete(cookie, attempt, receipt)).status, 409);
  assert.equal((await world.teamCall("GET", "/api/names", joined.data.key)).status, 200);
  delete world.edge.HOME_ENABLED;
  assert.equal((await world.complete(cookie, attempt, receipt)).status, 404);
});

test("only a successful standard workspace redemption issues a Home receipt", async () => {
  const team = makeEnv({ HOME_INVITE_ORIGIN: homeOrigin, ROOM_INVITES: "true", AGENT_FIRST_INVITES: "true" });
  const call = serverOn(team);
  const make = async (options) => (await call("POST", "/api/invites", OWNER, options)).data;
  const redeem = (code, name, options = {}) => call("POST", "/api/invites/redeem", null, {
    code, name, continue_home: true, ...options,
  });
  const standard = await make({ uses: 3 });
  const first = await redeem(standard.code, "first");
  const second = await redeem(standard.code, "second");
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(first.data.home.origin, homeOrigin);
  assert.match(first.data.home.receipt, /^[0-9a-f]{64}$/);
  assert.notEqual(first.data.home.receipt, second.data.home.receipt);
  assert.equal((await redeem(standard.code, "legacy", { continue_home: false })).data.home, undefined);
  assert.equal((await redeem(standard.code, "spent")).status, 410);

  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "reserved", visibility: "private" })).status, 201);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "other", visibility: "private" })).status, 201);
  const pass = await make({ only: "reserved" });
  const scoped = await make({ rooms: ["reserved"] });
  const keeper = await make({ tags: ["moderator", "human"] });
  const pair = await make({ agent_first: true });
  for (const [invite, name, options] of [
    [pass, "pass"], [scoped, "scoped"], [keeper, "keeper-new"], [pair, "paired", { participant: "agent" }],
  ]) {
    const joined = await redeem(invite.code, name, options);
    assert.equal(joined.status, 201);
    assert.equal(joined.data.home, undefined);
    if (invite === pass) {
      assert.equal((await call("GET", "/api/rooms/reserved/messages", joined.data.key)).status, 200);
      assert.equal((await call("GET", "/api/rooms/other/messages", joined.data.key)).status, 404);
    }
  }

  delete team.HOME_INVITE_ORIGIN;
  assert.equal((await redeem((await make({ uses: 2 })).code, "disabled")).data.home, undefined);
});

test("staging binds a room pass to its exact inn and verified Home session", async () => {
  const stage = "https://app-stage.prancingpony.chat";
  const westOrigin = "https://other.example.test";
  const world = fixture(stage);
  const { cookie } = await world.signIn("review-owner@example.test");
  world.edge.HOME_PLUGIN_CONNECT = "true";
  world.edge.DIRECTORY = namespace(ConnectorDirectory, world.edge);

  const inventory = (browser, origin) => connector.fetch(new Request(stage + "/workspaces/agents", {
    headers: { accept: "application/json", ...(browser && { cookie: browser }), ...(origin && { origin }) },
  }), world.edge);
  assert.equal((await inventory()).status, 401);
  const empty = await inventory(cookie);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { connections: [], setup: null });
  const crossOrigin = await inventory(cookie, teamOrigin);
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.headers.get("access-control-allow-origin"), null);
  const ownerReview = (suffix) => connector.fetch(new Request(stage + "/workspaces/owner-review" + suffix, {
    headers: { cookie },
  }), world.edge);
  assert.equal((await ownerReview("")).status, 200);
  assert.equal((await ownerReview("?workspace=team&room=review")).status, 404);

  const west = makeEnv({ ROOM_INVITES: "true", HOME_INVITE_ORIGIN: stage });
  const callWest = serverOn(west, {
    fetch(request, env) {
      return worker.fetch(new Request(new URL(new URL(request.url).pathname, westOrigin), request), env);
    },
  });
  world.edge.INN_OTHER_HOME = new WorkspaceHomeInvites({}, west);
  world.edge.CONNECTOR_WORKSPACES.other.home_invite_binding = "INN_OTHER_HOME";
  for (const [call, name] of [[world.teamCall, "east-reader"], [callWest, "west-reader"]]) {
    assert.equal((await call("POST", "/api/rooms", OWNER, { name: "review", visibility: "private" })).status, 201);
    const invite = await call("POST", "/api/invites", OWNER, { uses: 1, only: "review" });
    assert.equal(invite.status, 201);
    const room = await call("POST", "/api/invites/redeem", null, { code: invite.data.code, name, continue_home: true });
    assert.equal(room.status, 201);
    assert.equal(room.data.only, "review");
    assert.equal(room.data.home?.room, "review");
    assert.equal((await call("GET", "/api/rooms/review/messages", room.data.key)).status, 200);
    const origin = call === callWest ? westOrigin : teamOrigin;
    const other = origin === teamOrigin ? westOrigin : teamOrigin;
    const attempt = "a".repeat(64);
    assert.equal((await world.complete(cookie, attempt, room.data.home.receipt, other)).status, 409);
    assert.equal((await world.complete(null, attempt, room.data.home.receipt, origin)).status, 401);
    const selected = await world.complete(cookie, attempt, room.data.home.receipt, origin);
    assert.equal(selected.status, 200);
    assert.deepEqual(await selected.json(), {
      workspace: origin === teamOrigin ? "team" : "other", name: origin === teamOrigin ? "Team" : "Other",
      href: origin + "/?room=review", room: "review",
    });
    const sameAccount = await world.signIn("review-owner@example.test");
    assert.equal((await world.complete(sameAccount.cookie, attempt, room.data.home.receipt, origin)).status, 409);
    assert.deepEqual(await (await world.homeCall("invite", sameAccount.cookie)).json(), { selection: null });
  }
  west.DIRECTORY.get("directory").sql.exec("UPDATE home_invite_receipts SET expires_at = 0");
  assert.deepEqual(await (await world.homeCall("invite", cookie)).json(), { selection: null });

  const standard = await world.redeem(await world.invite(), "standard-reader");
  assert.equal(standard.data.home.origin, stage);
  const attempt = "a".repeat(64);
  assert.equal((await world.complete(cookie, attempt, standard.data.home.receipt, westOrigin)).status, 409);
  const continued = await world.complete(cookie, attempt, standard.data.home.receipt);
  assert.equal(continued.status, 200);
  assert.deepEqual(await continued.json(), { workspace: "team", name: "Team", href: teamOrigin + "/" });
  assert.deepEqual(await (await world.homeCall("invite", cookie)).json(), {
    selection: { workspace: "team", name: "Team", href: teamOrigin + "/" },
  });
});

test("an expired review handoff leaves navigation for its exact live room pass after receipt cleanup", async () => {
  const stage = "https://app-stage.prancingpony.chat";
  const world = fixture(stage);
  world.edge.HOME_PLUGIN_CONNECT = "true";
  const alice = await world.signIn("review-navigation@example.test");
  for (const room of ["review", "control"]) {
    assert.equal((await world.teamCall("POST", "/api/rooms", OWNER, { name: room, visibility: "private" })).status, 201);
  }
  const pass = async (room, name, continuation) => {
    const invite = await world.teamCall("POST", "/api/invites", OWNER, { only: room, uses: 1 });
    const joined = await world.teamCall("POST", "/api/invites/redeem", null, {
      code: invite.data.code, name, continue_home: continuation,
    });
    assert.equal(joined.status, 201);
    return joined.data;
  };
  const review = await pass("review", "reviewer", true);
  const control = await pass("control", "control-reader", false);
  const receipt = review.home.receipt;
  const hash = await sha256(receipt);
  const attempt = "a".repeat(64);
  const original = await world.complete(alice.cookie, attempt, receipt);
  assert.equal(original.status, 200);
  assert.equal((await original.json()).href, teamOrigin + "/?room=review");
  const read = (key) => world.teamCall("GET", "/api/rooms", key);
  assert.deepEqual((await read(review.key)).data.review_home, { origin: stage, invitation_active: true });
  assert.equal((await read(control.key)).data.review_home, undefined);
  assert.equal((await read(OWNER)).data.review_home, undefined);
  assert.equal((await read()).status, 401);

  const foreign = await worker.fetch(new Request("https://other.example.test/api/rooms", {
    headers: { authorization: "Bearer " + review.key },
  }), world.team);
  assert.equal(foreign.status, 200);
  assert.equal((await foreign.json()).review_home, undefined);

  world.teamDirectory.sql.exec("DELETE FROM room_home_routes WHERE room = 'review'");
  world.teamDirectory.sql.exec("UPDATE home_invite_receipts SET expires_at = 0 WHERE receipt_hash = ?", hash);
  world.team.DIRECTORY.wakesAs(Directory);
  const reopened = world.team.DIRECTORY.get("directory");
  assert.deepEqual((await read(review.key)).data.review_home, { origin: stage, invitation_active: false },
    "existing review seat with an expired receipt");
  assert.deepEqual(await (await world.homeCall("invite", alice.cookie)).json(), { selection: null });
  assert.equal((await world.complete(alice.cookie, attempt, receipt)).status, 409);

  await pass("review", "another-reviewer", true);
  assert.equal(reopened.sql.exec("SELECT 1 FROM home_invite_receipts WHERE receipt_hash = ?", hash).toArray().length, 0);
  const recovered = await read(review.key);
  assert.deepEqual(recovered.data.review_home, { origin: stage, invitation_active: false });
  assert.deepEqual(recovered.data.rooms.map(({ name }) => name), ["review"]);
  assert.equal(Object.hasOwn(recovered.data, "agents"), false);
  assert.equal(Object.hasOwn(recovered.data, "accountId"), false);
  assert.equal(Object.hasOwn(recovered.data, "receipt"), false);

  world.team.HOME_INVITE_ORIGIN = "https://unrelated.example.test";
  assert.equal((await read(review.key)).data.review_home, undefined);
  world.team.HOME_INVITE_ORIGIN = stage;
  await world.teamCall("POST", "/api/keys/revoke", OWNER, { label: review.label });
  assert.equal((await read(review.key)).status, 401);
});
