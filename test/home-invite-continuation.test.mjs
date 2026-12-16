import assert from "node:assert/strict";
import test from "node:test";
import connector from "../connector/src/index.ts";
import { workspaces } from "../connector/src/workspaces.ts";
import { HomeBrowserService, HomeAccountDirectory } from "../home/worker.ts";
import { sha256 } from "../src/records.ts";
import { makeEnv, namespace, OWNER, serverOn } from "./inn.mjs";

const homeOrigin = "https://app.prancingpony.chat";
const teamOrigin = "https://team.example.test";

function fixture() {
  const letters = [];
  const home = makeEnv({
    HOME_ENABLED: "true", HOME_STORAGE: "true", HOME_ORIGIN: homeOrigin, HOME_ACCOUNT_KEY: "29".repeat(32),
    HOME_EMAIL: { async send(letter) { letters.push(letter); return { messageId: "fixture" }; } },
    HOME_MAIL_FROM: "codes@example.test", HOME_MAIL_REPLY_TO: "help@example.test",
  });
  home.HOME_ACCOUNTS = namespace(HomeAccountDirectory, home);
  const team = makeEnv({ ROOM_INVITES: "true" });
  const teamCall = serverOn(team);
  const teamDirectory = team.DIRECTORY.get("directory");
  const edge = {
    HOME_ENABLED: "true", CONNECTOR_ORIGIN: homeOrigin, HOME_BROWSER: new HomeBrowserService({}, home),
    CONNECTOR_WORKSPACES: { team: { name: "Team", origin: teamOrigin, binding: "INN_TEAM" } },
    INN_TEAM: { fetch(request) {
      const url = new URL(request.url);
      assert.equal(url.origin, teamOrigin);
      assert.equal(url.pathname, "/internal/home-invite-proof");
      return takeProof(request);
    } },
  };
  const homeCall = (path, cookie, body) => connector.fetch(new Request(homeOrigin + "/api/home/account/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      origin: homeOrigin, "content-type": "application/json", "cf-connecting-ip": "203.0.113.9",
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }), edge);
  const cookieOf = (response) => response.headers.get("set-cookie").split(";")[0];

  async function signIn(email) {
    const sent = await homeCall("code", null, { email });
    assert.equal(sent.status, 202);
    const { challengeId } = await sent.json();
    const code = /\b\d{6}\b/.exec(letters.findLast(({ to }) => to === email).text)[0];
    const verified = await homeCall("verify", cookieOf(sent), { challengeId, code });
    assert.equal(verified.status, 200);
    return { cookie: cookieOf(verified), accountId: (await verified.json()).accountId };
  }

  const invite = async () => {
    const made = await teamCall("POST", "/api/invites", OWNER, { uses: 1 });
    assert.equal(made.status, 201);
    return made.data.code;
  };

  const attempts = new Map(), proofs = new Map();
  let now = 0;

  async function begin(cookie, selected) {
    const workspace = workspaces(edge).find(({ id }) => id === selected);
    const session = await homeCall("session", cookie);
    if (!workspace || !session.ok) return null;
    const attempt = crypto.randomUUID();
    attempts.set(attempt, {
      accountId: (await session.json()).accountId, workspace: workspace.id, expiresAt: now + 120_000,
    });
    return attempt;
  }

  async function redeem(code, name, attempt) {
    const result = await teamCall("POST", "/api/invites/redeem", null, { code, name, participant: "person" });
    if (result.status !== 201 || !attempt || result.data.only || result.data.agent_first || result.data.rooms.length) {
      return { result };
    }
    const proof = crypto.randomUUID();
    proofs.set(await sha256(proof), {
      attempt, holder: result.data.label, issuance: await sha256(result.data.key), expiresAt: now + 120_000,
    });
    return { result, proof };
  }

  async function takeProof(request) {
    const { attempt, proof } = await request.json();
    const hash = await sha256(proof);
    const record = proofs.get(hash);
    const current = record && teamDirectory.checkKey(record.issuance);
    if (!record || record.expiresAt <= now || record.attempt !== attempt || current?.label !== record.holder
      || current.only || current.oauth) return new Response(null, { status: 404 });
    proofs.delete(hash);
    return Response.json({ holder: record.holder });
  }

  async function complete(cookie, attempt, proof) {
    const session = await homeCall("session", cookie);
    const record = attempts.get(attempt);
    if (!session.ok || !record || record.expiresAt <= now || (await session.json()).accountId !== record.accountId) return null;
    const workspace = workspaces(edge).find(({ id }) => id === record.workspace);
    if (!workspace) return null;
    const verified = await workspace.service.fetch(new Request(workspace.origin + "/internal/home-invite-proof", {
      method: "POST", redirect: "error", body: JSON.stringify({ attempt, proof }),
    }));
    if (!verified.ok) return null;
    attempts.delete(attempt);
    return { workspace: workspace.id, name: workspace.name, href: workspace.origin + "/", holder: (await verified.json()).holder };
  }

  return { edge, teamCall, teamDirectory, signIn, invite, begin, redeem, complete, advance: (ms) => { now += ms; } };
}

test("one standard redemption reaches only its verified Home owner and configured workspace", async () => {
  const world = fixture();
  const alice = await world.signIn("alice@example.test");
  const bob = await world.signIn("bob@example.test");
  assert.equal(await world.begin(null, "team"), null);
  assert.equal(await world.begin(alice.cookie, "https://other.example.test"), null);

  const attempt = await world.begin(alice.cookie, "team");
  const unrelated = await world.begin(alice.cookie, "team");
  const code = await world.invite();
  const { result, proof } = await world.redeem(code, "alice", attempt);
  assert.equal(result.status, 201);
  assert.equal((await world.redeem(code, "second", attempt)).result.status, 410);
  assert.equal(await world.complete(bob.cookie, attempt, proof), null);
  assert.equal(await world.complete(alice.cookie, unrelated, proof), null);
  assert.equal(await world.complete(alice.cookie, attempt, result.data.key), null);

  const expected = { workspace: "team", name: "Team", href: teamOrigin + "/", holder: "alice" };
  const completions = await Promise.all([
    world.complete(alice.cookie, attempt, proof),
    world.complete(alice.cookie, attempt, proof),
  ]);
  assert.equal(completions.filter((entry) => entry === null).length, 1);
  assert.deepEqual(completions.find(Boolean), expected);
  assert.equal((await world.teamCall("GET", "/internal/home-invite-proof", result.data.key)).status, 404);
});

test("ending the membership issuance or Home attempt prevents late continuation without another redemption", async () => {
  const world = fixture();
  const { cookie } = await world.signIn("alice@example.test");
  const attempt = await world.begin(cookie, "team");
  const revoked = await world.redeem(await world.invite(), "former", attempt);
  assert.ok(revoked.proof);
  world.teamDirectory.setGrantAccessHash("former", await sha256("replacement-key"));
  assert.equal(world.teamDirectory.checkKey(await sha256("replacement-key")).label, "former");
  assert.equal(await world.complete(cookie, attempt, revoked.proof), null);

  const fresh = await world.begin(cookie, "team");
  const joined = await world.redeem(await world.invite(), "recent", fresh);
  world.advance(120_000);
  assert.equal(await world.complete(cookie, fresh, joined.proof), null);
  assert.equal((await world.teamCall("GET", "/api/names", joined.result.data.key)).status, 200);

  delete world.edge.HOME_ENABLED;
  assert.equal(await world.begin(cookie, "team"), null);
  const legacy = await world.redeem(await world.invite(), "legacy", null);
  assert.equal(legacy.result.status, 201);
  assert.equal(legacy.proof, undefined);
});

test("a private room pass still grants only its room and has no Home continuation", async () => {
  const world = fixture();
  const { cookie } = await world.signIn("alice@example.test");
  const attempt = await world.begin(cookie, "team");
  for (const name of ["reserved", "other"]) {
    assert.equal((await world.teamCall("POST", "/api/rooms", OWNER, { name, visibility: "private" })).status, 201);
  }
  const pass = await world.teamCall("POST", "/api/invites", OWNER, { only: "reserved" });
  assert.equal(pass.status, 201);
  const { result, proof } = await world.redeem(pass.data.code, "visitor", attempt);
  assert.equal(result.status, 201);
  assert.equal(result.data.only, "reserved");
  assert.equal(proof, undefined);
  assert.equal((await world.teamCall("GET", "/api/rooms/reserved/messages", result.data.key)).status, 200);
  assert.equal((await world.teamCall("GET", "/api/rooms/other/messages", result.data.key)).status, 404);
});
