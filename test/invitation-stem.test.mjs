import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWithAnInvitation(invitation) {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "mordor", visibility: "private" });
  const invite = async (asked = invitation) => (await call("POST", "/api/invites", OWNER, { rooms: ["mordor"], ...asked })).data;
  const redeem = (code) => call("POST", "/api/invites/redeem", null, { code });
  const speakers = async () => (await call("GET", "/api/rooms/mordor/messages", OWNER)).data.messages.map((line) => line.nick);
  return { call, invite, redeem, speakers };
}

test("one invitation redeemed five times gives five keys numbered names from its stem, and each speaks without saying hello", async () => {
  const { call, invite, redeem, speakers } = await innWithAnInvitation();
  const link = await invite({ stem: "Orc", uses: 5 });
  assert.equal(link.stem, "orc", "the innkeeper is told the stem as the inn will write it");

  for (let number = 1; number <= 5; number++) {
    const joined = await redeem(link.code);
    assert.equal(joined.status, 201);
    assert.equal(joined.data.nick, "orc-" + number, "names are numbered from 1 in the order the link is redeemed");
    assert.equal((await call("POST", "/api/rooms/mordor/messages", joined.data.key, { as: joined.data.as, body: "here" })).status, 201, "the name is the key's already, so it speaks with the `as` value it was handed");
    assert.deepEqual((await call("GET", "/api/names", joined.data.key)).data.names, ["orc-" + number], "the inn has the name on record for this key and no other");
  }
  assert.deepEqual(await speakers(), ["orc-1", "orc-2", "orc-3", "orc-4", "orc-5"]);
  assert.equal((await redeem(link.code)).status, 410, "five uses are five keys and no more");
});

test("redemptions at the same moment never get the same number", async () => {
  const { invite, redeem } = await innWithAnInvitation();
  const link = await invite({ stem: "orc", uses: 5 });
  const joined = await Promise.all([1, 2, 3, 4, 5].map(() => redeem(link.code)));
  assert.deepEqual(joined.map((answer) => answer.status), [201, 201, 201, 201, 201]);
  assert.deepEqual(joined.map((answer) => answer.data.nick).sort(), ["orc-1", "orc-2", "orc-3", "orc-4", "orc-5"], "two keys under one name could speak as each other");
});

test("a numbered name another key holds is passed over", async () => {
  const { call, invite, redeem } = await innWithAnInvitation();
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  await call("POST", "/api/hello", samKey, { name: "orc-2" });
  const link = await invite({ stem: "orc", uses: 2 });
  assert.deepEqual([(await redeem(link.code)).data.nick, (await redeem(link.code)).data.nick], ["orc-1", "orc-3"], "a name belongs to the key that took it first");
  assert.equal((await call("POST", "/api/hello", samKey, { name: "orc-2" })).status, 200, "and stays that key's");
});

test("an invitation without a stem gives a key and no name", async () => {
  const { call, invite, redeem } = await innWithAnInvitation();
  const link = await invite({ label: "claude" });
  assert.equal("stem" in link, false);
  const joined = await redeem(link.code);
  assert.deepEqual(Object.keys(joined.data).sort(), ["first", "key", "label", "rooms"], "nothing is handed out that was not asked for");
  assert.match(joined.data.label, /^claude-[0-9a-f]{6}$/);
  assert.deepEqual((await call("GET", "/api/names", joined.data.key)).data.names, [], "it says hello to take a name, as before");
});
