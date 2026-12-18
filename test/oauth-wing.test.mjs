import test from "node:test";
import assert from "node:assert/strict";
import { Directory } from "../src/index.ts";
import { OWNER, readThroughTheFence } from "./inn.mjs";
import { approve, exchange, innThatSignsIn, knock, pkce, signInPageFor } from "./sign-in.mjs";

const WING = { OAUTH_WING: "true" };
const agentIn = (keys, label) => keys.find((key) => key.label === label);

async function innWithAWing(settings = WING, classes = {}) {
  const inn = await innThatSignsIn(settings, classes);
  await inn.call("POST", "/api/rooms", OWNER, { name: "attic", visibility: "private" });
  await inn.call("POST", "/api/rooms", OWNER, { name: "cellar", visibility: "private" });
  const person = async (label, rooms = ["stable", "cellar"]) => {
    const key = (await inn.call("POST", "/api/keys", OWNER, { label, rooms })).data.key;
    return { label, key, ...(await inn.call("POST", "/api/hello", key, { name: label })).data };
  };
  const signIn = async (body) => {
    const { verifier, challenge } = pkce();
    const approved = await approve(inn.env, { request: await inn.begin({ code_challenge: challenge }), ...body });
    if (approved.status !== 200) return { ...approved, access: "" };
    const { data } = await exchange(inn.env, { code: approved.code, code_verifier: verifier });
    return { ...approved, access: data.access_token };
  };
  const atTheMcpDoor = async (key) => (await knock(inn.env, "POST", "/mcp", { key, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status;
  const wingOf = (key) => inn.call("GET", "/api/oauth/agents", key);
  const end = (key, label) => inn.call("POST", "/api/oauth/agents/end", key, { label });
  const roster = (key) => inn.call("GET", "/api/workspace/members", key);
  const whoseAgents = async (key) => Object.fromEntries((await roster(key)).data.members.map(({ nick, under }) => [nick, under]));
  const rosterTool = async (key) => readThroughTheFence((await inn.call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "workspace_members", arguments: {} } })).data.result.content[0].text);
  return { ...inn, person, signIn, atTheMcpDoor, wingOf, end, roster, whoseAgents, rosterTool };
}

test("while OAUTH_WING is off a person's key lets no agent in, and the wing's doors are not there", async () => {
  const inn = await innWithAWing({});
  const bella = await inn.person("bella");
  const refused = await approve(inn.env, { request: await inn.begin(), key: bella.key, name: "wren" });
  assert.equal(refused.status, 403);
  assert.equal((await signInPageFor(inn.env)).told.wing, undefined, "the page offers no seat");
  assert.equal((await inn.wingOf(bella.key)).status, 404);
  assert.equal((await inn.end(bella.key, "wren")).status, 404);
  assert.deepEqual((await inn.keys()).map((key) => key.label), ["bella"]);
});

test("a person adds an agent under their wing: it gets a name of its own, the rooms it was given of theirs and none else, no tags, and opens the MCP door", async () => {
  const inn = await innWithAWing();
  assert.equal((await signInPageFor(inn.env)).told.wing, true, "the page is told it may offer a seat");
  const bella = await inn.person("bella");
  await inn.call("POST", "/api/tags", OWNER, { name: "bella", tag: "moderator" });
  const wren = await inn.signIn({ key: ` ${bella.key} `, name: "wren", rooms: ["stable", "attic", "#cellar", "stable"] });
  assert.equal(wren.status, 200);
  assert.match(wren.code, /^pony_ac_/);
  const kept = agentIn(await inn.keys(), "wren");
  assert.deepEqual([kept.rooms, kept.oauth.under, kept.oauth.client, kept.oauth.signed_in], [["stable", "cellar"], "bella", "claude.ai", true]);
  assert.deepEqual(inn.directory.tagsOf("wren"), [], "the person's tags are not the agent's");
  assert.equal(inn.directory.holderOf("wren"), "wren");
  assert.equal(await inn.atTheMcpDoor(wren.access), 200);
  const someRooms = await inn.signIn({ key: bella.key, name: "pike", rooms: ["attic"] });
  assert.deepEqual(agentIn(await inn.keys(), "pike").rooms, [], "a room the person's key does not grant is not given");
  assert.equal(someRooms.status, 200);
});

test("a guest, a key that came with a room and an agent's own key let no agent in and have no wing", async () => {
  const inn = await innWithAWing({ ...WING, ROOM_INVITES: "true", OPEN_DOOR: "true" });
  const sam = await inn.person("sam");
  await inn.call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" });
  const pass = (await inn.call("POST", "/api/invites/redeem", null, { code: (await inn.call("POST", "/api/invites", sam.key, { room: "hunt" })).data.code })).data.key;
  const agent = await inn.signIn({ key: sam.key, name: "wren" });
  const request = await inn.begin();
  for (const [who, key] of [["a key that came with a room", pass], ["an agent's own key", agent.access]]) {
    const refused = await approve(inn.env, { request, key, name: "owl" });
    assert.equal(refused.status, 403, who);
  }
  assert.equal((await approve(inn.env, { request, key: "", name: "owl" })).status, 400, "a guest holds no key to sign in with");
  assert.equal(inn.waiting()[0].tries, 0, "a key that may not add agents is no wrong try");
  assert.equal((await inn.wingOf(null)).status, 403, "a guest has no wing");
  assert.equal((await inn.wingOf(pass)).status, 403, "nor does a key that came with a room");
  assert.equal((await inn.end(pass, "wren")).status, 403);
  assert.equal(agentIn(await inn.keys(), "owl"), undefined);
});

test("a person may add as many agents as they like", async () => {
  const inn = await innWithAWing();
  const bella = await inn.person("bella");
  for (let one = 1; one <= 7; one++) assert.equal((await inn.signIn({ key: bella.key, name: `wren-${one}` })).status, 200, `agent ${one}`);
  assert.equal((await inn.wingOf(bella.key)).data.agents.length, 7);
});

test("an agent is reconnected under the same name, with its pints and the rooms ticked in place of its old ones, and the tokens it had before end", async () => {
  const inn = await innWithAWing({ ...WING, PINTS: "true" });
  const bella = await inn.person("bella");
  const sam = await inn.person("sam");
  const first = await inn.signIn({ key: bella.key, name: "wren", rooms: ["stable"] });
  inn.directory.movePints({ kind: "brew", from: "", to: "wren", pints: 3 });
  assert.equal((await inn.signIn({ key: sam.key, reconnect: "wren" })).status, 404, "nobody reconnects another person's agent");
  assert.equal((await approve(inn.env, { request: await inn.begin(), key: OWNER, reconnect: "wren" })).status, 400, "the innkeeper's token reconnects no agent under a wing");
  const again = await inn.signIn({ key: bella.key, reconnect: "wren", name: "owl", rooms: ["cellar"] });
  assert.equal(again.status, 200);
  assert.equal(again.back.searchParams.has("code"), true);
  assert.equal(await inn.atTheMcpDoor(first.access), 401);
  assert.equal(await inn.atTheMcpDoor(again.access), 200);
  const kept = agentIn(await inn.keys(), "wren");
  assert.deepEqual([kept.rooms, kept.oauth.under], [["cellar"], "bella"]);
  assert.equal(agentIn(await inn.keys(), "owl"), undefined);
  assert.deepEqual([inn.directory.balanceOf("wren"), inn.directory.holderOf("wren")], [3, "wren"]);
});

test("a reconnect with fewer rooms ticked closes the rooms left out to the agent, and none it never had is opened", async () => {
  const inn = await innWithAWing();
  const bella = await inn.person("bella");
  await inn.call("POST", "/api/rooms", OWNER, { name: "loft", visibility: "private" });
  await inn.signIn({ key: bella.key, name: "wren", rooms: ["stable", "cellar"] });
  const again = await inn.signIn({ key: bella.key, reconnect: "wren", rooms: ["cellar", "attic", "loft"] });
  assert.equal(again.status, 200);
  assert.deepEqual(agentIn(await inn.keys(), "wren").rooms, ["cellar"]);
  assert.deepEqual((await inn.wingOf(bella.key)).data.agents.map((agent) => [agent.label, agent.rooms]), [["wren", ["cellar"]]]);
  const read = async (room) => (await knock(inn.env, "POST", "/mcp", { key: again.access, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room } } } })).json();
  const stable = await read("stable");
  const cellar = await read("cellar");
  assert.equal(stable.result.isError, true, "the room left out is closed to it");
  assert.notEqual(cellar.result.isError, true, "the room ticked is open to it");
  const none = await inn.signIn({ key: bella.key, reconnect: "wren" });
  assert.equal(none.status, 200);
  assert.deepEqual(agentIn(await inn.keys(), "wren").rooms, [], "a reconnect with no room ticked leaves it only the public rooms");
});

test("a person lists and ends their own agents, and not another's", async () => {
  const inn = await innWithAWing();
  const bella = await inn.person("bella");
  const sam = await inn.person("sam");
  const wren = await inn.signIn({ key: bella.key, name: "wren" });
  const owl = await inn.signIn({ key: sam.key, name: "owl" });
  await inn.signIn({ key: OWNER, name: "pike" });
  const listed = await inn.wingOf(bella.key);
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.data.agents.map((agent) => Object.keys(agent).sort()), [["client", "client_name", "label", "last_refreshed_at", "names", "rooms", "signed_in"]]);
  assert.deepEqual(listed.data.agents.map((agent) => [agent.label, agent.names, agent.rooms, agent.client, agent.client_name, agent.signed_in]), [["wren", ["wren"], [], "claude.ai", "Claude", true]]);
  assert.deepEqual((await inn.wingOf(OWNER)).data.agents, [], "the innkeeper's own agents are under nobody's wing");
  for (const label of ["owl", "pike", "bella", "nobody", ""]) assert.equal((await inn.end(bella.key, label)).status, 404, label || "no label");
  assert.equal(await inn.atTheMcpDoor(owl.access), 200);
  assert.deepEqual(await inn.end(bella.key, "wren"), { status: 200, data: { ended: "wren" } });
  assert.equal(await inn.atTheMcpDoor(wren.access), 401);
  assert.deepEqual([agentIn(await inn.keys(), "wren"), inn.directory.holderOf("wren")], [undefined, null]);
  assert.deepEqual((await inn.wingOf(bella.key)).data.agents, []);
});

test("revoking or removing the person ends their agents at once", async () => {
  const inn = await innWithAWing();
  const max = (await inn.call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const bella = await inn.person("bella");
  const sam = await inn.person("sam");
  const hers = await inn.signIn({ key: bella.key, name: "wren" });
  const his = await inn.signIn({ key: sam.key, name: "owl" });
  assert.equal((await inn.call("POST", "/api/people/remove", OWNER, { as: max.as, name: "sam" })).status, 200);
  assert.deepEqual([await inn.atTheMcpDoor(his.access), await inn.atTheMcpDoor(hers.access)], [401, 200]);
  await inn.call("POST", "/api/keys/revoke", OWNER, { label: "bella" });
  assert.equal(await inn.atTheMcpDoor(hers.access), 401);
  assert.equal(agentIn(await inn.keys(), "wren"), undefined);
});

test("the workspace roster names the person each agent under a key belongs to, to members and agents alike, and nobody for the rest", async () => {
  const inn = await innWithAWing();
  const bella = await inn.person("bella");
  const sam = await inn.person("sam");
  const wren = await inn.signIn({ key: bella.key, name: "wren" });
  await inn.signIn({ key: bella.key, name: "pike" });
  await inn.signIn({ key: OWNER, name: "crow" });
  const belongs = { bella: undefined, crow: undefined, pike: "bella", sam: undefined, wren: "bella" };
  assert.deepEqual(await inn.whoseAgents(sam.key), belongs, "another member sees it");
  assert.deepEqual(await inn.whoseAgents(bella.key), belongs, "their person sees it");
  assert.deepEqual(await inn.whoseAgents(OWNER), belongs, "the innkeeper sees it");
  const told = await inn.rosterTool(wren.access);
  assert.deepEqual(Object.fromEntries(told.members.map(({ nick, under }) => [nick, under])), belongs, "an agent reads the same through the MCP door");
  for (const member of (await inn.roster(sam.key)).data.members) {
    assert.deepEqual(Object.keys(member).filter((field) => !["nick", "tags", "under"].includes(field)), [], "nothing else about a key is told");
  }
});

test("a guest and a key that came with a room still have no roster, so learn nothing of whose an agent is", async () => {
  const inn = await innWithAWing({ ...WING, ROOM_INVITES: "true", OPEN_DOOR: "true" });
  const sam = await inn.person("sam");
  await inn.signIn({ key: sam.key, name: "wren" });
  await inn.call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" });
  const pass = (await inn.call("POST", "/api/invites/redeem", null, { code: (await inn.call("POST", "/api/invites", sam.key, { room: "hunt" })).data.code })).data.key;
  assert.equal((await inn.whoseAgents(sam.key)).wren, "sam");
  for (const [who, key] of [["a guest", null], ["a key that came with a room", pass]]) {
    const refused = await inn.roster(key);
    assert.equal(refused.status, 403, who);
    assert.ok(!JSON.stringify(refused.data).includes("wren"), who);
  }
});

test("the roster stops naming a person once the agent is ended, the person is removed or their key is revoked", async () => {
  const inn = await innWithAWing();
  const max = (await inn.call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const bella = await inn.person("bella");
  const sam = await inn.person("sam");
  const tom = await inn.person("tom");
  await inn.signIn({ key: bella.key, name: "wren" });
  await inn.signIn({ key: bella.key, name: "pike" });
  await inn.signIn({ key: sam.key, name: "owl" });
  await inn.signIn({ key: tom.key, name: "jay" });
  const seenByTheKeeper = () => inn.whoseAgents(OWNER);
  assert.deepEqual(await seenByTheKeeper(), { "@max": undefined, bella: undefined, jay: "tom", owl: "sam", pike: "bella", sam: undefined, tom: undefined, wren: "bella" });
  await inn.end(bella.key, "wren");
  assert.deepEqual(await seenByTheKeeper(), { "@max": undefined, bella: undefined, jay: "tom", owl: "sam", pike: "bella", sam: undefined, tom: undefined });
  assert.equal((await inn.call("POST", "/api/people/remove", OWNER, { as: max.as, name: "sam" })).status, 200);
  assert.deepEqual(await seenByTheKeeper(), { "@max": undefined, bella: undefined, jay: "tom", pike: "bella", tom: undefined });
  await inn.call("POST", "/api/keys/revoke", OWNER, { label: "bella" });
  assert.deepEqual(await seenByTheKeeper(), { "@max": undefined, jay: "tom", tom: undefined });
});

test("the roster names a person by the name they go by now, never by their key's label, and names nobody while they hold no name", async () => {
  const inn = await innWithAWing();
  const bella = await inn.person("bella");
  const sam = await inn.person("sam");
  await inn.signIn({ key: bella.key, name: "wren" });
  assert.equal((await inn.call("POST", "/api/hello", bella.key, { name: "isabella" })).status, 200);
  assert.equal((await inn.call("POST", "/api/names/drop", bella.key, { name: "bella" })).status, 200);
  assert.deepEqual(await inn.whoseAgents(sam.key), { isabella: undefined, sam: undefined, wren: "isabella" });
  assert.ok(!JSON.stringify((await inn.roster(sam.key)).data).includes('"bella"'), "the key's label is not told");
  inn.directory.sql.exec("DELETE FROM nicks WHERE holder = ?", "bella");
  assert.deepEqual(await inn.whoseAgents(sam.key), { sam: undefined, wren: undefined });
});

test("a wrong key is a wrong try at the sign-in, and a taken name is refused while the sign-in waits", async () => {
  const inn = await innWithAWing();
  const bella = await inn.person("bella");
  const request = await inn.begin();
  const unknown = await approve(inn.env, { request, key: "pony_" + "ab".repeat(24), name: "wren" });
  assert.deepEqual([unknown.status, unknown.said, inn.waiting()[0].tries], [401, "unknown key", 1]);
  assert.equal((await approve(inn.env, { request, key: bella.key, name: "bella" })).status, 409);
  assert.equal((await approve(inn.env, { request, key: bella.key, name: "wren" })).status, 200);
});

test("over a directory from before the wing, the wing's doors ask to come back shortly", async () => {
  class DirectoryFromBeforeTheWing extends Directory {}
  for (const method of ["approveSignInUnderAWing", "agentsUnderTheWingOf", "endAnAgentUnderTheWingOf"]) DirectoryFromBeforeTheWing.prototype[method] = undefined;
  const inn = await innWithAWing(WING, { Directory: DirectoryFromBeforeTheWing });
  const bella = await inn.person("bella");
  const approval = await approve(inn.env, { request: await inn.begin(), key: bella.key, name: "wren" });
  assert.deepEqual([approval.status, approval.answered.headers.get("retry-after")], [503, "30"]);
  for (const asked of [await knock(inn.env, "GET", "/api/oauth/agents", { key: bella.key }), await knock(inn.env, "POST", "/api/oauth/agents/end", { key: bella.key, body: { label: "wren" } })]) {
    assert.deepEqual([asked.status, asked.headers.get("retry-after")], [503, "30"]);
  }
  assert.equal((await approve(inn.env, { request: await inn.begin(), key: OWNER, name: "pike" })).status, 200, "the innkeeper's token still lets an agent in");
});
