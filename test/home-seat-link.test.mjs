import assert from "node:assert/strict";
import test from "node:test";
import connector, { ConnectorDirectory, ConnectorHomeSeatLinks } from "../connector/src/index.ts";
import { WorkspaceHomeSeatLinks } from "../src/index.ts";
import { Directory } from "../src/directory.ts";
import { HomeAccountDirectory } from "../home/worker.ts";
import { sha256 } from "../src/records.ts";
import { makeEnv, namespace, OWNER, seatsAt, serverOn } from "./inn.mjs";
import { homeServiceFixture, origin } from "./fixtures/home-service.mjs";

const holder = "fixture-agent-key";
const nick = "fixture-agent";
const clientId = "https://codex.example.test/metadata";

async function fixture() {
  const home = homeServiceFixture();
  const { edge, env, request, signIn } = home;
  edge.DIRECTORY = namespace(ConnectorDirectory, edge);
  const store = edge.DIRECTORY.get("directory");
  const alice = await signIn("alice@example.test");
  const bob = await signIn("bob@example.test");
  const sourceEnv = makeEnv({ HOME_SEAT_LINK_HOLDER: holder });
  const source = new WorkspaceHomeSeatLinks({}, sourceEnv);
  const sourceDirectory = sourceEnv.DIRECTORY.get("directory");
  env.HOME_SEAT_LINK_SOURCE = source;
  const ingress = new ConnectorHomeSeatLinks({}, edge);
  const installation = "app-" + "1".repeat(20);
  const competing = "app-" + "2".repeat(20);
  const browser = "3".repeat(64);
  const installCookie = "__Host-pony-connector=" + browser;
  const expires = Date.now() + 600_000;
  const accessHash = "4".repeat(64);
  for (const id of [installation, competing]) {
    store.createKey({ label: id, hash: "0" + id, rooms: [] });
    assert.ok(store.openGrant({ label: id, clientId, resource: origin + "/mcp" }));
    assert.ok(store.issueGrantTokens({ label: id, accessHash: id === installation ? accessHash : "5".repeat(64),
      refreshHash: "0" + id, accessExpiresAt: expires, refreshExpiresAt: expires }));
    store.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", id, await sha256(browser), "synthetic", expires);
  }
  const call = serverOn(sourceEnv);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "fixture-room" })).status, 201);
  const seat = await seatsAt(call)(holder, nick, [], ["fixture-room"]);
  const other = await seatsAt(call)("other-fixture-key", "other-fixture");
  assert.equal(seat.nick, nick);
  const target = { accountId: alice.accountId, installation, clientId, runtime: "codex" };
  const start = (forTarget = target) => source.begin(holder, nick, forTarget);
  const begin = async (forTarget = target) => {
    const link = await start(forTarget);
    assert.ok(link);
    return { ...link, consent: "management", runtime: forTarget.runtime };
  };
  const approve = (link, key = seat.key, forTarget = target) => source.approve(link.attempt, forTarget, key);
  const confirm = (link, owner = alice, id = installation, cookie = installCookie) =>
    ingress.confirm(request("agents/confirm-seat-link", owner.cookie + "; " + cookie, link), id);
  const list = async (owner = alice) => (await home.call("agents", owner.cookie + "; " + installCookie)).json();
  const roomWrite = async (body) => {
    const response = await call("POST", "/api/rooms/fixture-room/messages", seat.key, { as: seat.as, body });
    assert.ok(response.status >= 200 && response.status < 300, JSON.stringify(response.data));
    assert.equal((await call("GET", "/api/rooms/fixture-room/messages", seat.key)).status, 200);
  };
  return { ...home, alice, bob, source, sourceEnv, sourceDirectory, ingress, seat, other, target,
    installation, competing, start, begin, approve, confirm, list, roomWrite, accessHash, store };
}

test("only the exact seat and intended owner can create one management connection", async () => {
  const { source, sourceEnv, ingress, request, edge, directory, env, alice, bob, other, target, installation, competing,
    start, begin, approve, confirm, list, roomWrite, accessHash, store } = await fixture();
  await roomWrite("Before linking");
  assert.equal(await source.begin(other.label, other.nick, target), null);
  const link = await begin();
  assert.equal(await start({ ...target, accountId: bob.accountId }), null);
  assert.equal((await ingress.fetch()).status, 404);
  assert.equal((await source.fetch()).status, 404);
  assert.equal((await connector.fetch(request("agents/confirm-seat-link", alice.cookie, link), edge)).status, 404);
  assert.equal((await confirm(link)).status, 404);
  assert.equal(await approve(link, other.key), false);
  assert.equal(await approve(link, undefined, { ...target, installation: competing }), false);
  assert.equal(await approve(link), true);
  assert.equal((await confirm(link, alice, competing)).status, 404);
  assert.equal((await confirm(link, alice, installation, "__Host-pony-connector=" + "e".repeat(64))).status, 404);
  assert.equal((await confirm(link, bob)).status, 404);
  assert.equal((await confirm({ ...link, runtime: "other" })).status, 404);
  assert.equal((await confirm({ ...link, inn: "inn_forged" })).status, 404);
  assert.equal((await confirm({ ...link, holder: other.label })).status, 404);
  assert.equal((await confirm({ ...link, attempt: "0".repeat(64) })).status, 404);
  env.HOME_SIGNUP_ONLY = "true";
  assert.equal((await confirm(link)).status, 404);
  delete env.HOME_SIGNUP_ONLY;
  delete sourceEnv.HOME_SEAT_LINK_HOLDER;
  assert.equal((await confirm(link)).status, 404);
  assert.deepEqual(await list(), { agents: [] });
  await roomWrite("During pilot suspension");
  sourceEnv.HOME_SEAT_LINK_HOLDER = holder;
  env.HOME_ACCOUNTS.wakesAs(HomeAccountDirectory);
  assert.deepEqual((await Promise.all([confirm(link), confirm(link)])).map(({ status }) => status), [200, 200]);
  env.DIRECTORY.wakesAs(Directory);
  const { agents: [agent, duplicate] } = await list();
  assert.equal(duplicate, undefined);
  assert.equal(agent.name, nick);
  assert.deepEqual(agent.grants.map(({ id, status, permissions }) => ({ id, status, permissions })),
    [{ id: "home-management", status: "connected", permissions: [] }]);
  assert.equal(agent.canReconnect, false);
  assert.equal(agent.firstCallAt, null);
  assert.equal(await edge.HOME_BROWSER.installedAgent(installation), null);
  assert.equal(await env.DIRECTORY.get("directory").prepareHomeAgent(alice.accountId, installation, "Other", "other", "other"), null);
  assert.deepEqual(await list(bob), { agents: [] });
  assert.equal((await connector.fetch(request("agents/disconnect", bob.cookie, { id: agent.id }), edge)).status, 404);
  await roomWrite("With the management connection");
  assert.equal((await connector.fetch(request("agents/disconnect", alice.cookie, { id: agent.id }), edge)).status, 200);
  assert.equal((await confirm(link)).status, 404);
  const { agents: [reloaded] } = await list();
  assert.equal(reloaded.id, agent.id);
  assert.equal(reloaded.grants[0].status, "disconnected");
  assert.equal(directory.homeAgentFor(installation), null);
  assert.equal(store.appFor(accessHash)?.label, installation);
  await roomWrite("After disconnect");
});

test("expiry, a moved handle and a changed credential generation invalidate the pending proof", async () => {
  const { sourceEnv, sourceDirectory, other, seat, begin, approve, confirm, list } = await fixture();
  let link = await begin();
  assert.equal(await approve(link), true);
  sourceDirectory.sql.exec("UPDATE home_seat_link_attempts SET expires = 0");
  assert.equal((await confirm(link)).status, 404);
  assert.equal(await approve(link), false);
  link = await begin();
  assert.equal(await approve(link), true);
  sourceEnv.DIRECTORY.wakesAs(Directory);
  const restarted = sourceEnv.DIRECTORY.get("directory");
  restarted.moveNick(nick, other.label);
  assert.equal((await confirm(link)).status, 404);
  assert.equal(await approve(link, other.key), false);
  restarted.moveNick(nick, holder);
  restarted.sql.exec("UPDATE keys SET hash = ? WHERE label = ?", await sha256("rotated-fixture-key"), holder);
  assert.equal((await confirm(link)).status, 404);
  assert.equal(await approve(link, seat.key), false);
  assert.equal(await approve(link, "rotated-fixture-key"), false);
  assert.deepEqual(await list(), { agents: [] });
});

test("a second proof cannot transfer an already linked seat after its first attempt expires", async () => {
  const { alice, bob, target, competing, sourceDirectory, begin, approve, confirm, list } = await fixture();
  const first = await begin();
  assert.equal(await approve(first), true);
  assert.equal((await confirm(first)).status, 200);
  sourceDirectory.sql.exec("UPDATE home_seat_link_attempts SET expires = 0");
  const next = { ...target, accountId: bob.accountId, installation: competing };
  const second = await begin(next);
  assert.equal(await approve(second, undefined, next), true);
  assert.equal((await confirm(second, bob, competing)).status, 404);
  assert.equal((await confirm(first)).status, 404);
  assert.equal((await list(alice)).agents.length, 1);
  assert.deepEqual(await list(bob), { agents: [] });
});
