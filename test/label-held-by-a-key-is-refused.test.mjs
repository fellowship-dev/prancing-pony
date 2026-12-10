import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const ONCE_GIVEN = /a key has or once had that label/;

async function innWhereAKeyWasMadeWhileRolledBack(label) {
  const env = makeEnv();
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const made = await call("POST", "/api/keys", OWNER, { label, rooms: ["lobby"] });
  assert.equal(made.status, 201, `the innkeeper makes a key labelled ${label}: ${JSON.stringify(made.data)}`);
  const ledger = env.DIRECTORY.get("directory").sql;
  assert.equal(ledger.exec("DELETE FROM labels_given WHERE label = ?", label).rowsWritten, 1, "the label is forgotten, as when the key was made by code that kept no such list");
  assert.equal(ledger.exec("SELECT 1 FROM clock WHERE name = 'labels-kept'").toArray().length, 1, "the inn has already gathered its labels once and will not again");
  assert.equal(ledger.exec("SELECT 1 FROM keys WHERE label = ?", label).toArray().length, 1, "the key is still there");
  const askAgain = () => call("POST", "/api/keys", OWNER, { label });
  const revoke = async () => assert.deepEqual((await call("POST", "/api/keys/revoke", OWNER, { label })).data, { revoked: true });
  return { call, key: made.data.key, ledger, askAgain, revoke };
}

const refusedAsOnceGiven = (answered, when) => {
  assert.equal(answered.status, 409, `${when}: ${answered.status} ${JSON.stringify(answered.data)}`);
  assert.match(answered.data.error, ONCE_GIVEN, when);
};

test("a label a key holds, though the inn's list of labels given lacks it, is refused to a second key with 409 and the first key still works", async () => {
  const { call, key, ledger, askAgain, revoke } = await innWhereAKeyWasMadeWhileRolledBack("sam");

  refusedAsOnceGiven(await askAgain(), "the innkeeper asks for a second key labelled sam while the first is held");
  assert.equal(ledger.exec("SELECT 1 FROM labels_given WHERE label = 'sam'").toArray().length, 1, "the label is on the list from then on");
  const hello = await call("POST", "/api/hello", key, { name: "samwise" });
  assert.equal(hello.status, 200, `the key that holds the label still opens the door: ${JSON.stringify(hello.data)}`);
  assert.equal((await call("POST", "/api/rooms/lobby/messages", key, { as: hello.data.as, body: "still here" })).status, 201, "and still speaks");

  await revoke();
  refusedAsOnceGiven(await askAgain(), "the innkeeper asks for a key labelled sam after the first was revoked");
});

test("a label a key holds, though the list lacks it, is still refused after that key is revoked before anyone asked for the label again", async () => {
  const { askAgain, revoke } = await innWhereAKeyWasMadeWhileRolledBack("sam");
  await revoke();
  refusedAsOnceGiven(await askAgain(), "the innkeeper asks for a key labelled sam for the first time since the revoking");
});

test("an invitation's numbered names pass over a label a key holds though the list lacks it", async () => {
  const { call } = await innWhereAKeyWasMadeWhileRolledBack("orc-1");
  const invitation = await call("POST", "/api/invites", OWNER, { rooms: ["lobby"], stem: "orc", uses: 2 });
  assert.equal(invitation.status, 201, JSON.stringify(invitation.data));
  const joined = await call("POST", "/api/invites/redeem", null, { code: invitation.data.code });
  assert.equal(joined.status, 201, `the invitation lets someone in: ${joined.status} ${JSON.stringify(joined.data)}`);
  assert.deepEqual([joined.data.label, joined.data.nick], ["orc-2", "orc-2"], "the first number is a held key's label, so the second is given");
});
