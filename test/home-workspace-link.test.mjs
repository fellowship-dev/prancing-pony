import assert from "node:assert/strict";
import test from "node:test";
import connector from "../connector/src/index.ts";
import { WorkspaceHomeInvites } from "../src/index.ts";
import { HomeBrowserService, HomeAccountDirectory } from "../home/worker.ts";
import { sha256 } from "../src/records.ts";
import { makeEnv, namespace, OWNER, serverOn } from "./inn.mjs";

const homeOrigin = "https://app.prancingpony.chat";
const teamOrigin = "https://pony.test";
const otherOrigin = "https://other.example.test";
const SIGN_IN = { error: "Sign in to your account." };

function fixture({ homeLink = "true", edgeLink = "true" } = {}) {
  const letters = [];
  const home = makeEnv({
    HOME_ENABLED: "false", HOME_SIGNUP_ONLY: "true", HOME_STORAGE: "true", HOME_ORIGIN: homeOrigin,
    HOME_ACCOUNT_KEY: "31".repeat(32), ...(homeLink ? { HOME_WORKSPACE_LINK: homeLink } : {}),
    HOME_EMAIL: { async send(letter) { letters.push(letter); return { messageId: "fixture" }; } },
    HOME_MAIL_FROM: "codes@example.test", HOME_MAIL_REPLY_TO: "help@example.test",
  });
  home.HOME_ACCOUNTS = namespace(HomeAccountDirectory, home);
  const team = makeEnv({ ROOM_INVITES: "true", HOME_INVITE_ORIGIN: homeOrigin });
  const teamCall = serverOn(team);
  const teamDirectory = team.DIRECTORY.get("directory");
  const workspaceInvites = new WorkspaceHomeInvites({}, team);
  const edge = {
    HOME_ENABLED: "false", HOME_SIGNUP_ONLY: "true", ...(edgeLink ? { HOME_WORKSPACE_LINK: edgeLink } : {}),
    CONNECTOR_ORIGIN: homeOrigin, HOME_BROWSER: new HomeBrowserService({}, home),
    CONNECTOR_WORKSPACES: {
      team: { name: "Team", origin: teamOrigin, binding: "INN_TEAM", home_invite_binding: "INN_TEAM_HOME" },
      other: { name: "Other", origin: otherOrigin, binding: "INN_TEAM", home_invite_binding: "INN_TEAM_HOME" },
    },
    INN_TEAM: { fetch() { throw new Error("unexpected workspace HTTP request"); } },
    INN_TEAM_HOME: workspaceInvites,
  };
  const homeCall = (path, cookie, body, headers = {}) => connector.fetch(new Request(homeOrigin + "/api/home/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      origin: homeOrigin, "content-type": "application/json", "cf-connecting-ip": "203.0.113.9",
      ...(cookie ? { cookie } : {}), ...headers,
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

  async function join(name) {
    const made = await teamCall("POST", "/api/invites", OWNER, { uses: 1 });
    assert.equal(made.status, 201);
    const joined = await teamCall("POST", "/api/invites/redeem", null, { code: made.data.code, name, continue_home: true });
    assert.equal(joined.status, 201);
    return { key: joined.data.key, receipt: joined.data.home.receipt };
  }

  const handoff = (receipt, attempt, origin = teamOrigin) => ({ origin, receipt, attempt });
  const review = (cookie, receipt, attempt, origin) => homeCall("account/workspaces/review", cookie, handoff(receipt, attempt, origin));
  const add = (cookie, receipt, attempt, origin) => homeCall("account/workspaces/add", cookie, handoff(receipt, attempt, origin));
  const remove = (cookie, workspace, holder) => homeCall("account/workspaces/remove", cookie, { workspace, holder });
  async function listed(cookie) {
    const response = await homeCall("account/workspaces", cookie);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    return (await response.json()).workspaces;
  }
  const innLinks = () => teamDirectory.sql.exec("SELECT holder, account_hash FROM home_account_links ORDER BY holder").toArray();
  return { edge, home, team, teamCall, teamDirectory, workspaceInvites, signIn, join, review, add, remove, listed, innLinks, homeCall };
}

const A = "a".repeat(64);
const B = "b".repeat(64);
const asAlice = { workspace: "team", name: "Team", href: teamOrigin + "/", holder: "alice", as: "alice" };
const member = { ...asAlice, status: "member" };

test("in sign-up-only mode an invitation's handoff is shown, kept on one confirmation, and stays after signing out and in", async () => {
  const world = fixture();
  const alice = await world.signIn("alice@example.test");
  const { receipt, key } = await world.join("alice");
  assert.deepEqual(await (await world.homeCall("account/session", alice.cookie)).json(),
    { accountId: alice.accountId, signupOnly: true, workspaceLink: true });
  assert.deepEqual(await world.listed(alice.cookie), []);

  const shown = await world.review(alice.cookie, receipt, A);
  assert.equal(shown.status, 200);
  assert.deepEqual(await shown.json(), asAlice);
  assert.deepEqual(await world.listed(alice.cookie), [], "looking keeps nothing on the account");
  assert.deepEqual(world.innLinks(), [], "looking keeps nothing at the workspace");

  const kept = await world.add(alice.cookie, receipt, A);
  assert.equal(kept.status, 200);
  assert.deepEqual(await kept.json(), asAlice);
  assert.deepEqual(await world.listed(alice.cookie), [member]);
  const [atTheInn] = world.innLinks();
  assert.equal(atTheInn.holder, "alice");
  assert.match(atTheInn.account_hash, /^[0-9a-f]{64}$/);
  assert.notEqual(atTheInn.account_hash, await sha256(alice.accountId));
  assert.equal(JSON.stringify(world.teamDirectory.sql.exec("SELECT * FROM home_account_links").toArray()).includes(alice.accountId), false,
    "the workspace never holds the account's ID");

  assert.equal((await world.homeCall("account/logout", alice.cookie, {})).status, 204);
  assert.equal((await world.homeCall("account/workspaces", alice.cookie)).status, 401);
  world.home.HOME_ACCOUNTS.wakesAs(HomeAccountDirectory);
  const again = await world.signIn("alice@example.test");
  assert.equal(again.accountId, alice.accountId);
  assert.notEqual(again.cookie, alice.cookie);
  assert.deepEqual(await world.listed(again.cookie), [member], "the membership outlasts the browser session");

  assert.equal((await world.homeCall("conversations/hello", again.cookie, {})).status, 404, "private chat stays closed");
  assert.equal((await world.homeCall("invite", again.cookie)).status, 404);
  assert.equal((await world.homeCall("agents", again.cookie)).status, 404);
  assert.equal((await world.teamCall("GET", "/api/names", key)).status, 200);
});

test("a handoff value is bound to the first account that confirms it, answers that account's retry and no one else", async () => {
  const world = fixture();
  const alice = await world.signIn("alice@example.test");
  const bob = await world.signIn("bob@example.test");
  const { receipt } = await world.join("alice");

  assert.equal((await world.review(bob.cookie, receipt, A)).status, 200, "looking binds nothing");
  assert.equal((await world.add(alice.cookie, receipt, A)).status, 200);
  assert.equal((await world.review(bob.cookie, receipt, A)).status, 409);
  assert.equal((await world.add(bob.cookie, receipt, A)).status, 409);
  assert.equal((await world.add(alice.cookie, receipt, B)).status, 409);
  const retried = await Promise.all([world.add(alice.cookie, receipt, A), world.add(alice.cookie, receipt, A)]);
  for (const response of retried) assert.deepEqual([response.status, await response.json()], [200, asAlice]);
  assert.deepEqual(await world.listed(bob.cookie), []);
  assert.equal(world.innLinks().length, 1);

  const racing = (await world.join("racing")).receipt;
  const finish = await Promise.all([world.add(alice.cookie, racing, B), world.add(bob.cookie, racing, B)]);
  assert.deepEqual(finish.map(({ status }) => status).sort(), [200, 409]);
  assert.equal((await world.listed(alice.cookie)).length + (await world.listed(bob.cookie)).length, 2);

  const late = (await world.join("late")).receipt;
  world.teamDirectory.sql.exec("UPDATE home_invite_receipts SET expires_at = 0");
  assert.equal((await world.review(alice.cookie, late, A)).status, 409);
  assert.equal((await world.add(alice.cookie, late, A)).status, 409);
  assert.equal((await world.add(alice.cookie, receipt, A)).status, 409, "a kept handoff stops answering when it runs out");

  const rotated = (await world.join("rotated")).receipt;
  world.teamDirectory.setGrantAccessHash("rotated", await sha256("replacement-key"));
  assert.equal((await world.add(bob.cookie, rotated, A)).status, 409);
  assert.equal((await world.listed(alice.cookie)).some(({ holder }) => holder === "late" || holder === "rotated"), false);
});

test("without a session, from another page or for another workspace nothing is kept and nothing is told", async () => {
  const world = fixture();
  const alice = await world.signIn("alice@example.test");
  const { receipt, key } = await world.join("alice");

  for (const origin of [teamOrigin, otherOrigin, "https://elsewhere.example"]) {
    for (const call of [world.review, world.add]) {
      const response = await call(null, receipt, A, origin);
      assert.deepEqual([response.status, await response.json()], [401, SIGN_IN]);
    }
  }
  assert.deepEqual([(await world.remove(null, "team", "alice")).status, (await world.homeCall("account/workspaces", null)).status], [401, 401]);

  const body = { origin: teamOrigin, receipt, attempt: A };
  assert.equal((await world.homeCall("account/workspaces/add", alice.cookie, body, { origin: teamOrigin })).status, 403);
  assert.equal((await world.homeCall("account/workspaces/add", alice.cookie, body, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await world.homeCall("account/workspaces/add", alice.cookie, body, { "sec-fetch-site": "same-site" })).status, 403);
  assert.equal((await world.homeCall("account/workspaces/add", alice.cookie, body, { "content-type": "text/plain" })).status, 415);
  assert.equal((await world.homeCall("account/workspaces/add?x=1", alice.cookie, body)).status, 404);
  assert.equal((await world.homeCall("account/workspaces/review", alice.cookie)).status, 404);
  assert.equal((await world.homeCall("account/workspaces/steal", alice.cookie, body)).status, 404);

  assert.equal((await world.add(alice.cookie, receipt, A, "https://elsewhere.example")).status, 404);
  assert.equal((await world.add(alice.cookie, receipt, A, otherOrigin)).status, 409);
  assert.equal((await world.add(alice.cookie, key, A)).status, 400);
  assert.equal((await world.add(alice.cookie, receipt, "nonce")).status, 400);

  assert.equal(await world.workspaceInvites.linkAccount(receipt, A, B, "https://elsewhere.example", teamOrigin), null);
  assert.equal(await world.workspaceInvites.reviewAccountLink(receipt, A, "https://elsewhere.example", teamOrigin), null);
  assert.equal(await world.workspaceInvites.linkAccount(receipt, A, alice.accountId, homeOrigin, teamOrigin), null);
  delete world.team.HOME_INVITE_ORIGIN;
  assert.equal((await world.add(alice.cookie, receipt, A)).status, 409);
  world.team.HOME_INVITE_ORIGIN = homeOrigin;

  for (const name of ["a\u0000b", "y".repeat(81), ""]) {
    world.edge.INN_TEAM_HOME = {
      consume() {},
      async reviewAccountLink() { return { holder: "alice", name }; },
      async linkAccount() { return { holder: "alice", name }; },
    };
    assert.equal((await world.review(alice.cookie, receipt, A)).status, 503);
    assert.equal((await world.add(alice.cookie, receipt, A)).status, 503);
  }
  world.edge.INN_TEAM_HOME = { consume() {} };
  assert.equal((await world.add(alice.cookie, receipt, A)).status, 503, "a workspace on older code is unavailable, not trusted");
  world.edge.INN_TEAM_HOME = world.workspaceInvites;

  assert.deepEqual(await world.listed(alice.cookie), []);
  assert.deepEqual(world.innLinks(), []);
  assert.equal((await world.add(alice.cookie, receipt, A)).status, 200, "the refusals spent nothing");
});

test("with the setting off the account answers as it did before", async () => {
  for (const world of [fixture({ edgeLink: "" }), fixture({ edgeLink: "false" }), fixture({ edgeLink: "TRUE" })]) {
    const alice = await world.signIn("alice@example.test");
    const { receipt } = await world.join("alice");
    assert.deepEqual(await (await world.homeCall("account/session", alice.cookie)).json(), { accountId: alice.accountId, signupOnly: true });
    const answers = async (path, body) => {
      const response = await world.homeCall(path, alice.cookie, body);
      return [response.status, await response.text(), JSON.stringify([...response.headers].sort())];
    };
    const handoff = { origin: teamOrigin, receipt, attempt: A };
    assert.deepEqual(await answers("account/workspaces"), await answers("account/never-a-path"));
    for (const action of ["review", "add", "remove"]) {
      assert.deepEqual(await answers("account/workspaces/" + action, handoff), await answers("account/never-a-path/" + action, handoff));
    }
    assert.equal((await world.homeCall("account/workspaces", alice.cookie)).status, 404);
    assert.deepEqual(world.innLinks(), []);
  }

  const half = fixture({ homeLink: "" });
  const alice = await half.signIn("alice@example.test");
  const { receipt } = await half.join("alice");
  assert.equal((await half.add(alice.cookie, receipt, A)).status, 401, "the account service refuses while its own setting is off");
  assert.equal((await half.homeCall("account/workspaces", alice.cookie)).status, 401);
  assert.deepEqual(half.innLinks(), []);
});

test("the account says when a membership has ended, and removing a workspace leaves the seat whole", async () => {
  const world = fixture();
  const alice = await world.signIn("alice@example.test");
  const bob = await world.signIn("bob@example.test");
  const { receipt, key } = await world.join("alice");
  assert.equal((await world.add(alice.cookie, receipt, A)).status, 200);

  world.edge.INN_TEAM_HOME = { consume() {}, async accountLink() { throw new Error("the workspace did not answer"); }, async unlinkAccount() { throw new Error("the workspace did not answer"); } };
  assert.deepEqual(await world.listed(alice.cookie), [{ ...member, status: "unavailable" }]);
  world.edge.INN_TEAM_HOME = world.workspaceInvites;
  const binding = world.edge.CONNECTOR_WORKSPACES.team;
  delete world.edge.CONNECTOR_WORKSPACES.team;
  assert.deepEqual(await world.listed(alice.cookie), [{ ...member, href: null, status: "unavailable" }]);
  world.edge.CONNECTOR_WORKSPACES.team = binding;

  assert.equal((await world.remove(bob.cookie, "team", "alice")).status, 404, "one account cannot remove another's workspace");
  assert.equal((await world.remove(alice.cookie, "team", "someone-else")).status, 404);
  assert.deepEqual(await world.listed(alice.cookie), [member]);

  const removed = await world.remove(alice.cookie, "team", "alice");
  assert.deepEqual([removed.status, await removed.json()], [200, { removed: true }]);
  assert.deepEqual(await world.listed(alice.cookie), []);
  assert.deepEqual(world.innLinks(), []);
  assert.equal((await world.teamCall("GET", "/api/names", key)).status, 200, "the seat is untouched");
  assert.equal((await world.add(alice.cookie, receipt, A)).status, 409, "a removed workspace does not come back from the spent handoff");
  assert.equal((await world.remove(alice.cookie, "team", "alice")).status, 404);

  const second = await world.join("second");
  assert.equal((await world.add(alice.cookie, second.receipt, B)).status, 200);
  assert.equal((await world.teamCall("POST", "/api/keys/revoke", OWNER, { label: "second" })).status, 200);
  const [ended] = await world.listed(alice.cookie);
  assert.deepEqual([ended.holder, ended.as, ended.status], ["second", "second", "left"]);
  assert.deepEqual(world.innLinks(), [], "a revoked key leaves no link behind for a later holder of the label");

  const third = await world.join("third");
  assert.equal((await world.add(alice.cookie, third.receipt, "c".repeat(64))).status, 200);
  world.edge.INN_TEAM_HOME = { consume() {}, async unlinkAccount() { throw new Error("the workspace did not answer"); } };
  assert.equal((await world.remove(alice.cookie, "team", "third")).status, 200, "the account's own row goes even while the workspace is away");
  world.edge.INN_TEAM_HOME = world.workspaceInvites;
  assert.deepEqual((await world.listed(alice.cookie)).map(({ holder }) => holder), ["second"]);
});
