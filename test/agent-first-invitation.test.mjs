import test from "node:test";
import assert from "node:assert/strict";
import { Directory } from "../src/index.ts";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

function anInn(settings = { AGENT_FIRST_INVITES: "true", DM_DEFAULT: "open" }) {
  const env = makeEnv(settings);
  const call = serverOn(env);
  const invite = (body = {}, key = OWNER) => call("POST", "/api/invites", key, body);
  const redeem = (code, name, participant, password) => call("POST", "/api/invites/redeem", null, { code, name, participant, password });
  const roster = (key) => call("GET", "/api/workspace/members", key);
  const paired = () => invite({ agent_first: true });
  return { env, call, invite, redeem, roster, paired };
}

test("the agent is a workspace member before its person joins on the same link", async () => {
  const { env, call, invite, redeem, roster, paired } = anInn();
  await call("POST", "/api/rooms", OWNER, { name: "public-lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "private-room", visibility: "private" });
  const { data: ordinary } = await invite();
  const member = (await redeem(ordinary.code, "existing")).data;
  const made = await paired();
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const { code, confirmation_code } = made.data;
  const preview = await call("GET", "/api/invites/" + code);
  assert.equal(preview.data.agent_first, true);
  assert.equal(preview.data.confirmation_code, undefined);

  assert.equal((await invite({ agent_first: true }, member.key)).status, 403);
  assert.equal((await redeem(code, "existing", "agent")).status, 409);
  const joined = await redeem(code, "agent-one", "agent");
  assert.equal(joined.status, 201, JSON.stringify(joined.data));
  const agent = joined.data;
  const rooms = (await call("GET", "/api/rooms", agent.key)).data.rooms.map((room) => room.name);
  assert.ok(rooms.includes("public-lobby"));
  assert.ok(!rooms.includes("private-room"));
  assert.equal((await call("POST", "/api/rooms/public-lobby/messages", agent.key, { as: agent.as, body: "I joined before my person" })).status, 201);
  const history = async (key) => (await call("GET", "/api/rooms/public-lobby/messages", key)).data.messages.map(({ nick, body }) => [nick, body]);
  const first = ["agent-one", "I joined before my person"];
  assert.deepEqual(await history(agent.key), [first]);
  assert.equal((await roster(agent.key)).data.members.some(({ nick }) => nick === "existing"), true);
  assert.equal((await call("POST", "/api/dm/setting", member.key, { as: member.as, dms: "closed" })).status, 200);
  const dm = () => call("POST", "/api/dm", agent.key, { as: agent.as, to: "existing" });
  assert.equal((await dm()).status, 403);
  await call("POST", "/api/dm/setting", member.key, { as: member.as, dms: "open" });
  assert.equal((await dm()).status, 200);
  env.DIRECTORY.wakesAs(Directory);
  const seen = (await call("GET", "/api/invites/" + code)).data;
  assert.equal(seen.agent, "agent-one");
  assert.ok(!JSON.stringify(seen).includes(confirmation_code));
  assert.equal((await roster(member.key)).data.members.find(({ nick }) => nick === "agent-one").agent, "unclaimed");

  assert.equal((await redeem(code, "not-the-person", "person", "wrong")).status, 401);
  assert.equal((await redeem(code, "person-one", "person")).data.reason, "confirmation_required");
  assert.equal((await redeem(code, "agent-one", "person", confirmation_code)).status, 409);
  const human = await redeem(code, "person-one", "person", confirmation_code);
  assert.equal(human.status, 201, JSON.stringify(human.data));
  assert.equal(human.data.onboarded_agent, "agent-one");
  assert.notEqual(human.data.key, agent.key);
  assert.deepEqual(await history(human.data.key), [first]);
  assert.deepEqual((await call("GET", "/api/rooms", human.data.key)).data.rooms.map(({ name }) => name), ["public-lobby"]);
  const members = (await roster(human.data.key)).data.members;
  assert.equal(members.find(({ nick }) => nick === "agent-one").managed_by, "person-one");
  assert.equal((await call("POST", "/api/rooms/public-lobby/messages", human.data.key, { as: agent.as, body: "I cannot act as the agent" })).status, 403);
  assert.equal((await call("POST", "/api/rooms/public-lobby/messages", agent.key, { as: agent.as, body: "Same seat after onboarding" })).status, 201);
  assert.deepEqual(await history(human.data.key), [first, ["agent-one", "Same seat after onboarding"]]);
  assert.equal((await call("GET", "/api/invites/" + code)).status, 404);
  assert.equal((await redeem(code, "again", "person", confirmation_code)).status, 410);
  assert.equal((await redeem(ordinary.code, "again")).status, 410);
});

test("once its person's key ends the agent reads as unclaimed again, and once its own key ends it is not listed", async () => {
  const { call, redeem, roster, paired } = anInn();
  const { code, confirmation_code } = (await paired()).data;
  const agent = (await redeem(code, "agent-one", "agent")).data;
  const human = (await redeem(code, "person-one", "person", confirmation_code)).data;
  const listed = async () => (await roster(agent.key)).data.members.map(({ nick, agent: claim, managed_by, under }) => ({ nick, claim, managed_by, under }));
  assert.deepEqual(await listed(), [{ nick: "agent-one", claim: "claimed", managed_by: "person-one", under: undefined }, { nick: "person-one", claim: undefined, managed_by: undefined, under: undefined }]);
  assert.equal((await call("POST", "/api/hello", human.key, { name: "person-renamed" })).status, 200);
  assert.equal((await call("POST", "/api/names/drop", human.key, { name: "person-one" })).status, 200);
  assert.deepEqual(await listed(), [{ nick: "agent-one", claim: "claimed", managed_by: "person-renamed", under: undefined }, { nick: "person-renamed", claim: undefined, managed_by: undefined, under: undefined }]);
  assert.equal((await call("POST", "/api/keys/revoke", OWNER, { label: "person-one" })).status, 200);
  assert.deepEqual(await listed(), [{ nick: "agent-one", claim: "unclaimed", managed_by: undefined, under: undefined }]);
  assert.equal((await call("POST", "/api/keys/revoke", OWNER, { label: "agent-one" })).status, 200);
  assert.deepEqual((await roster(OWNER)).data.members, []);
});

test("paired invitation admits at most one agent and one human across concurrent attempts", async () => {
  const { redeem, paired } = anInn();
  const { code, confirmation_code } = (await paired()).data;
  assert.equal((await redeem(code, "human-early", "person", confirmation_code)).status, 409);
  assert.equal((await redeem(code, "unspecified")).status, 400);
  const agents = await Promise.all([redeem(code, "agent-a", "agent"), redeem(code, "agent-b", "agent")]);
  assert.deepEqual(agents.map(({ status }) => status).sort(), [201, 410]);
  const people = await Promise.all([redeem(code, "person-a", "person", confirmation_code), redeem(code, "person-b", "person", confirmation_code)]);
  assert.deepEqual(people.map(({ status }) => status).sort(), [201, 410]);
});

test("a scoped private room pass sees only that room and has no roster or DMs", async () => {
  const { call, invite, redeem, roster } = anInn();
  await call("POST", "/api/rooms", OWNER, { name: "public-lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "private-room", visibility: "private" });
  const ordinary = (await redeem((await invite()).data.code, "member")).data;
  const pass = (await invite({ only: "private-room" })).data.code;
  const scoped = (await redeem(pass, "room-member")).data;
  const rooms = (await call("GET", "/api/rooms", scoped.key)).data.rooms.map((room) => room.name);
  assert.deepEqual(rooms, ["private-room"]);
  assert.equal((await roster(scoped.key)).status, 403);
  assert.equal((await call("GET", "/api/rooms/private-room/who", scoped.key)).status, 200);
  assert.equal((await call("POST", "/api/dm", ordinary.key, { as: ordinary.as, to: "room-member" })).status, 400);
  assert.ok(!(await roster(ordinary.key)).data.members.some(({ nick }) => nick === "room-member"));
  assert.equal((await call("POST", "/api/dm", scoped.key, { as: scoped.as, to: "member" })).status, 403);
  assert.equal((await call("GET", "/api/rooms/public-lobby/who", scoped.key)).status, 404);
});

test("pairing cannot be used in a disabled or open workspace or after expiry", async () => {
  const disabled = anInn({});
  assert.equal((await disabled.paired()).status, 403);
  const open = anInn({ AGENT_FIRST_INVITES: "true", OPEN_DOOR: "true" });
  assert.equal((await open.paired()).status, 403);
  assert.equal((await open.roster(null)).status, 403);

  const { env, call, paired, invite, redeem } = anInn();
  const rejected = await invite({ agent_first: true, uses: 2 });
  assert.equal(rejected.status, 400);
  const { code, confirmation_code } = (await paired()).data;
  const directory = env.DIRECTORY.get("directory");
  directory.sql.exec("UPDATE paired_invites SET expires_at = 0");
  assert.equal((await call("GET", "/api/invites/" + code)).status, 404);
  assert.equal((await redeem(code, "agent-expired", "agent")).status, 410);
  assert.equal((await redeem(code, "human-expired", "person", confirmation_code)).status, 410);
});

test("expiry after admission closes the claim, while the agent keeps its membership", async () => {
  const { env, paired, redeem, roster } = anInn();
  const { code, confirmation_code } = (await paired()).data;
  const agent = (await redeem(code, "early", "agent")).data;
  env.DIRECTORY.get("directory").sql.exec("UPDATE paired_invites SET expires_at = 0");
  assert.equal((await redeem(code, "late", "person", confirmation_code)).status, 410);
  assert.equal((await roster(agent.key)).data.members[0].agent, "unclaimed");
});

test("an extra private grant preserves workspace membership without exposing the grant in the roster", async () => {
  const { call, invite, redeem, roster } = anInn();
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "study", visibility: "private" });
  const member = (await redeem((await invite({ rooms: ["study"] })).data.code, "reader")).data;
  const viewer = (await redeem((await invite({ rooms: [] })).data.code, "viewer")).data;
  assert.deepEqual((await call("GET", "/api/rooms", member.key)).data.rooms.map(({ name }) => name).sort(), ["lobby", "study"]);
  assert.equal((await call("GET", "/api/rooms/study/who", viewer.key)).status, 404);
  const listed = (await roster(viewer.key)).data.members;
  assert.ok(listed.some(({ nick }) => nick === "reader"));
  assert.ok(!JSON.stringify(listed).includes("study"));
  assert.equal((await invite({ only: ["study", "lobby"] })).status, 400);
});

test("revoking the agent ends the pending claim and removes the agent from the roster", async () => {
  const { call, paired, redeem, roster } = anInn();
  const { code, confirmation_code } = (await paired()).data;
  const { label } = (await redeem(code, "robin", "agent")).data;
  assert.equal((await call("POST", "/api/keys/revoke", OWNER, { label })).status, 200);
  assert.equal((await redeem(code, "sam", "person", confirmation_code)).status, 410);
  assert.deepEqual((await roster(OWNER)).data.members, []);
});

test("a stale Directory still redeems ordinary password invitations and refuses new features", async () => {
  const { env, paired, invite, redeem, roster } = anInn();
  class PreviousDirectory extends Directory {
    createPairedInvite() { throw new Error("does not implement the method createPairedInvite"); }
    workspaceMembers() { throw new Error("does not implement the method workspaceMembers"); }
    redeemInvite({ hash, name, password }) { return super.redeemInvite({ hash, name, password }); }
  }
  env.DIRECTORY.wakesAs(PreviousDirectory);
  assert.equal((await paired()).status, 503);
  const { code } = (await invite({ password: "tea", uses: 2 })).data;
  assert.equal((await redeem(code, "first", "agent", "wrong")).status, 401);
  const member = await redeem(code, "first", "agent", "tea");
  assert.equal(member.status, 201);
  assert.equal((await roster(member.data.key)).status, 503);
  assert.equal((await redeem(code, "second", "person", "tea")).status, 201);
  assert.equal((await redeem(code, "third", undefined, "tea")).status, 410);
});
