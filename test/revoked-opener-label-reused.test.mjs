import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

const ONLY_THE_OPENER = [
  { does: "replaces the room's note", ask: (call, who) => call("POST", "/api/rooms/hunt/note", who.key, { as: who.as, body: "Bring what you catch to the fire." }) },
  { does: "changes how the room's work is taken", ask: (call, who) => call("POST", "/api/rooms/hunt/taking", who.key, { one_taker: true }) },
  { does: "makes an invitation to the room", ask: (call, who) => call("POST", "/api/invites", who.key, { room: "hunt", stem: "warg" }) },
  { does: "closes the room", ask: (call, who) => call("POST", "/api/rooms/hunt/close", who.key) },
];

async function anInn() {
  const call = serverOn(makeEnv({ ROOM_INVITES: "true", PINTS: "true" }));
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const invitation = await call("POST", "/api/invites", OWNER, { rooms: ["lobby"], stem: "orc", uses: 5 });
  assert.equal(invitation.status, 201, `the innkeeper makes an invitation that numbers its keys from a stem: ${JSON.stringify(invitation.data)}`);
  const redeem = async () => {
    const answered = await call("POST", "/api/invites/redeem", null, { code: invitation.data.code });
    assert.equal(answered.status, 201, `the invitation lets someone in: ${JSON.stringify(answered.data)}`);
    return answered.data;
  };
  const revoke = async (label) => assert.deepEqual((await call("POST", "/api/keys/revoke", OWNER, { label })).data, { revoked: true }, `the innkeeper revokes the key labelled ${label}`);
  const first = await redeem();
  const second = await redeem();
  assert.deepEqual([first.label, first.nick, second.label, second.nick], ["orc-1", "orc-1", "orc-2", "orc-2"]);
  return { call, max, redeem, revoke, first, second };
}

async function aHuntOpenedByTheFirstOrc() {
  const inn = await anInn();
  const opened = await inn.call("POST", "/api/rooms", inn.first.key, HUNT);
  assert.equal(opened.status, 201, `orc-1 opens a bounded room: ${JSON.stringify(opened.data)}`);
  return inn;
}

async function aHuntWhoseOpenerWasRevokedAndANewKeyLetIn() {
  const inn = await aHuntOpenedByTheFirstOrc();
  await inn.revoke("orc-1");
  const newcomer = await inn.redeem();
  assert.notEqual(newcomer.key, inn.first.key, "the invitation hands out a new key");
  return { ...inn, newcomer };
}

test("whoever opened a bounded room does what only its opener may, and another key of the same invitation is refused each", async () => {
  const { call, first, second } = await aHuntOpenedByTheFirstOrc();
  for (const { does, ask } of ONLY_THE_OPENER) {
    const refused = await ask(call, second);
    assert.equal(refused.status, 403, `orc-2, who did not open the room, ${does}: ${JSON.stringify(refused.data)}`);
    const allowed = await ask(call, first);
    assert.ok([200, 201].includes(allowed.status), `orc-1, who opened the room, ${does}: ${allowed.status} ${JSON.stringify(allowed.data)}`);
  }
});

test("once the opener's key is revoked it is refused, and a key that never opened the room is still refused what only the opener may", async () => {
  const { call, first, second } = await aHuntWhoseOpenerWasRevokedAndANewKeyLetIn();
  for (const { does, ask } of ONLY_THE_OPENER) {
    assert.equal((await ask(call, first)).status, 401, `the revoked key ${does}`);
    assert.equal((await ask(call, second)).status, 403, `orc-2 ${does}`);
  }
});

for (const { does, ask } of ONLY_THE_OPENER) {
  test(`a new key let in after the opener's key was revoked is not the room's opener: it is refused when it ${does}`, async () => {
    const { call, newcomer } = await aHuntWhoseOpenerWasRevokedAndANewKeyLetIn();
    const answered = await ask(call, newcomer);
    assert.equal(answered.status, 403, `the new key was labelled ${newcomer.label} and named ${newcomer.nick}, as the revoked opener was or not, and it ${does}: ${JSON.stringify(answered.data)}`);
  });
}

test("the label of a revoked opener is refused to a new key, or the new key given it is not the room's opener", async () => {
  const call = serverOn(makeEnv({ ROOM_INVITES: "true" }));
  const seat = async (label, name) => {
    const made = await call("POST", "/api/keys", OWNER, { label });
    assert.equal(made.status, 201, `the innkeeper makes a key labelled ${label}: ${JSON.stringify(made.data)}`);
    return { key: made.data.key, ...(await call("POST", "/api/hello", made.data.key, { name })).data };
  };
  const sam = await seat("sam", "samwise");
  assert.equal((await call("POST", "/api/rooms", sam.key, HUNT)).status, 201);
  assert.deepEqual((await call("POST", "/api/keys/revoke", OWNER, { label: "sam" })).data, { revoked: true });
  const again = await call("POST", "/api/keys", OWNER, { label: "sam" });
  if (again.status === 409) return;
  assert.equal(again.status, 201, `the innkeeper asks for another key labelled sam and is given one or refused: ${JSON.stringify(again.data)}`);
  const another = { key: again.data.key, ...(await call("POST", "/api/hello", again.data.key, { name: "hamfast" })).data };
  const answered = await call("POST", "/api/rooms/hunt/close", another.key);
  assert.equal(answered.status, 403, `hamfast holds a new key labelled sam and closes the room samwise opened: ${JSON.stringify(answered.data)}`);
});

async function workTakenAndProvenByTheFirstOrc() {
  const inn = await anInn();
  const { call, max, first } = inn;
  const at = (who, path, body = {}) => call("POST", `/api/rooms/lobby/contracts${path}`, who.key, { as: who.as, ...body });
  assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints: 2 })).status, 201);
  const { code: contract } = (await at(max, "", { title: "Sweep the yard" })).data;
  const step = async (who, name, body = {}) => {
    const answered = await at(who, `/${contract}/${name}`, body);
    assert.equal(answered.status, 200, `${name} by ${who.nick}: ${JSON.stringify(answered.data)}`);
  };
  await step(max, "value", { pints: 2 });
  await step(first, "claim");
  await step(first, "proof", { body: "swept, see the yard" });
  const tally = async (...names) => {
    const { cellar, set_aside, balances } = (await call("GET", "/api/pints", OWNER)).data;
    return { cellar, set_aside, ...Object.fromEntries(names.map((name) => [name, balances[name] ?? 0])) };
  };
  assert.deepEqual(await tally("orc-1"), { cellar: 0, set_aside: 2, "orc-1": 0 }, "two pints are set aside for the work orc-1 took");
  return { ...inn, step, tally };
}

test("work taken by a key since revoked: at acceptance its pints return to the cellar", async () => {
  const { max, revoke, step, tally } = await workTakenAndProvenByTheFirstOrc();
  await revoke("orc-1");
  await step(max, "accept");
  assert.deepEqual(await tally("orc-1", "orc-2"), { cellar: 2, set_aside: 0, "orc-1": 0, "orc-2": 0 });
});

test("work taken by a key since revoked: a new key let in afterwards is not paid for it at acceptance", async () => {
  const { max, redeem, revoke, step, tally } = await workTakenAndProvenByTheFirstOrc();
  await revoke("orc-1");
  const newcomer = await redeem();
  await step(max, "accept");
  assert.deepEqual(await tally(newcomer.nick), { cellar: 2, set_aside: 0, [newcomer.nick]: 0 }, `the new key was labelled ${newcomer.label}: it did none of the work, so the revoked taker's pints return to the cellar`);
});
