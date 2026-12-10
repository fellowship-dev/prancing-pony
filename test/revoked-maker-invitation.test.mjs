import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";

const NOT_VALID = "this invitation is not valid any more";

async function anInn() {
  const env = makeEnv({ ROOM_INVITES: "true" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name) => {
    const made = await call("POST", "/api/keys", OWNER, { label });
    assert.equal(made.status, 201, `the innkeeper makes a key labelled ${label}: ${JSON.stringify(made.data)}`);
    return { key: made.data.key, label, ...(await call("POST", "/api/hello", made.data.key, { name })).data };
  };
  const sam = await seat("sam", "samwise");
  assert.equal((await call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" })).status, 201);
  const invitation = await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc", uses: 5 });
  assert.equal(invitation.status, 201, `whoever opened a bounded room makes an invitation to it: ${JSON.stringify(invitation.data)}`);
  const redeem = (code = invitation.data.code) => call("POST", "/api/invites/redeem", null, { code });
  const revoke = async (label) => assert.deepEqual((await call("POST", "/api/keys/revoke", OWNER, { label })).data, { revoked: true }, `the innkeeper revokes the key labelled ${label}`);
  const refusedTo = async (who) => {
    const answered = await redeem();
    assert.deepEqual([answered.status, answered.data.error, answered.data.key], [410, NOT_VALID, undefined], `${who}: ${JSON.stringify({ label: answered.data.label, nick: answered.data.nick })}`);
  };
  const orc = await redeem();
  assert.deepEqual([orc.status, orc.data.nick], [201, "orc-1"], "the invitation lets someone in while its maker's key stands");
  const opensTheHunt = async (key) => (await call("GET", "/api/rooms/hunt/messages", key)).status;
  const labelIsRefusedToANewKey = async (label) => assert.equal((await call("POST", "/api/keys", OWNER, { label })).status, 409, `a revoked key's label is given to no other key: ${label}`);
  return { call, max, sam, labelIsRefusedToANewKey, redeem, revoke, refusedTo, orc: orc.data, opensTheHunt };
}

test("an invitation whose maker's key was revoked lets nobody in, and its label is refused to a new key, so none brings it back", async () => {
  const { call, labelIsRefusedToANewKey, redeem, revoke, refusedTo, orc, opensTheHunt } = await anInn();
  const ofTheInnkeeper = (await call("POST", "/api/invites", OWNER, { rooms: ["lobby"], uses: 2 })).data.code;

  await revoke("sam");
  await refusedTo("the invitation of a key that is no more let in");
  await labelIsRefusedToANewKey("sam");
  await refusedTo("the revoked maker's invitation worked again once a new key was asked for under its label, and let in");
  await refusedTo("and asked a second time it let in");

  assert.equal(await opensTheHunt(orc.key), 200, "a key the invitation handed out before stays until the room ends");
  assert.equal((await redeem(ofTheInnkeeper)).status, 201, "and an invitation the innkeeper made is none of the revoked key's: it still lets someone in");
});

test("someone removed and then revoked does not walk back in through an invitation they made when a new key is asked for under their label", async () => {
  const { call, max, sam, labelIsRefusedToANewKey, revoke, refusedTo } = await anInn();
  const removal = await call("POST", "/api/people/remove", OWNER, { as: max.as, name: "samwise" });
  await settle();
  assert.equal(removal.status, 200, JSON.stringify(removal.data));
  await refusedTo("the removed maker's invitation let in");
  await revoke("sam");
  await refusedTo("removed and revoked, their invitation let in");
  await labelIsRefusedToANewKey("sam");
  assert.equal((await call("GET", "/api/rooms", sam.key)).status, 401, "the key that was removed and revoked stays refused");
  await refusedTo("with a new key asked for under the label, the removed maker's invitation let in");
});
