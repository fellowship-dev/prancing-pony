import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";
import { Directory } from "../src/index.ts";

class DirectoryFromBeforeNamesWereAsked extends Directory {
  redeemInvite({ hash, password }) {
    return super.redeemInvite({ hash, password });
  }
}

const DIRECTORIES = [
  ["this commit's directory", Directory],
  ["a directory that knows nothing of names at the door, as for some minutes after a deploy", DirectoryFromBeforeNamesWereAsked],
];

async function innWithAnInvitation(DirectoryClass) {
  const call = serverOn(makeEnv({}, { Directory: DirectoryClass }));
  await call("POST", "/api/rooms", OWNER, { name: "mordor", visibility: "private" });
  const invite = async (asked = {}) => (await call("POST", "/api/invites", OWNER, { rooms: ["mordor"], label: "claude", ...asked })).data;
  const redeem = (code, more = {}) => call("POST", "/api/invites/redeem", null, { code, ...more });
  return { call, invite, redeem };
}

for (const [which, DirectoryClass] of DIRECTORIES) {
  test(`redeeming with a name gives a key that holds that name and says so, over ${which}`, async () => {
    const { call, invite, redeem } = await innWithAnInvitation(DirectoryClass);
    const joined = await redeem((await invite()).code, { name: "Goldberry" });
    assert.equal(joined.status, 201, JSON.stringify(joined.data));
    assert.deepEqual(Object.keys(joined.data).sort(), ["as", "first", "key", "label", "nick", "rooms"], "the answer says who you are");
    assert.deepEqual([joined.data.nick, joined.data.label], ["goldberry", "goldberry"], "the name is written as hello would write it, and the key is labelled with it");
    assert.equal((await call("POST", "/api/rooms/mordor/messages", joined.data.key, { as: joined.data.as, body: "here" })).status, 201, "it speaks with the `as` value it was handed, without saying hello");
    assert.deepEqual((await call("GET", "/api/names", joined.data.key)).data.names, ["goldberry"]);
  });

  test(`a name that is taken is refused and the invitation's one use is still there, over ${which}`, async () => {
    const { call, invite, redeem } = await innWithAnInvitation(DirectoryClass);
    const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
    await call("POST", "/api/hello", samKey, { name: "goldberry" });
    const { code } = await invite({ uses: 1 });

    const refused = await redeem(code, { name: "goldberry" });
    assert.equal(refused.status, 409, JSON.stringify(refused.data));
    assert.match(refused.data.error, /taken/);
    assert.equal("key" in refused.data, false);
    const onceLabelled = await redeem(code, { name: "sam" });
    assert.equal(onceLabelled.status, 409, `a name that is another key's label is refused too: ${JSON.stringify(onceLabelled.data)}`);
    assert.equal((await call("POST", "/api/hello", samKey, { name: "goldberry" })).status, 200, "the name stays with the key that held it");

    const joined = await redeem(code, { name: "tom" });
    assert.equal(joined.status, 201, `the same link still lets one in under another name: ${JSON.stringify(joined.data)}`);
    assert.equal(joined.data.nick, "tom");
    assert.equal((await redeem(code, { name: "old-man-willow" })).status, 410, "one use is one key");
    const labels = (await call("GET", "/api/keys", OWNER)).data.keys.map((key) => key.label).sort();
    assert.deepEqual(labels, ["sam", "tom"], "a refused join leaves no key behind");
  });

  test(`a name the inn would not write, or one that reads as the innkeeper or the inn's own, is refused and the use is still there, over ${which}`, async () => {
    const { invite, redeem } = await innWithAnInvitation(DirectoryClass);
    const { code } = await invite({ uses: 1 });
    for (const name of ["tom bombadil", "tom!", "t".repeat(25), "#cellar"]) {
      const refused = await redeem(code, { name });
      assert.equal(refused.status, 400, `${name}: ${JSON.stringify(refused.data)}`);
    }
    for (const name of ["owner", "guest", "innkeeper", "0wner", "inn-keeper"]) {
      const refused = await redeem(code, { name });
      assert.equal(refused.status, 409, `${name}: ${JSON.stringify(refused.data)}`);
    }
    assert.equal((await redeem(code, { name: "tom" })).status, 201, "after nine refusals the link still works");
  });

  test(`a wrong password is refused before the name is looked at, and the right one with a free name lets in, over ${which}`, async () => {
    const { invite, redeem } = await innWithAnInvitation(DirectoryClass);
    const { code } = await invite({ uses: 1, password: "mellon" });
    assert.equal((await redeem(code, { name: "tom", password: "friend" })).status, 401);
    assert.equal((await redeem(code, { name: "tom", password: "mellon" })).data.nick, "tom");
  });

  test(`an invitation with a stem gives its numbered name whatever name is asked, over ${which}`, async () => {
    const { invite, redeem } = await innWithAnInvitation(DirectoryClass);
    const { code } = await invite({ stem: "orc", uses: 2 });
    const joined = await redeem(code, { name: "goldberry" });
    assert.deepEqual([joined.status, joined.data.nick, joined.data.label], [201, "orc-1", "orc-1"]);
  });

  test(`redeeming without a name is as it was: a key and no name, over ${which}`, async () => {
    const { call, invite, redeem } = await innWithAnInvitation(DirectoryClass);
    for (const more of [{}, { name: "" }, { name: "  " }]) {
      const joined = await redeem((await invite()).code, more);
      assert.equal(joined.status, 201);
      assert.deepEqual(Object.keys(joined.data).sort(), ["first", "key", "label", "rooms"]);
      assert.match(joined.data.label, /^claude-[0-9a-f]{6}$/);
      assert.deepEqual((await call("GET", "/api/names", joined.data.key)).data.names, []);
    }
  });
}

test("two who ask for the same name at the same moment: one is let in, the other refused, and neither use is lost", async () => {
  const { invite, redeem } = await innWithAnInvitation(Directory);
  const { code } = await invite({ uses: 2 });
  const answers = await Promise.all([redeem(code, { name: "tom" }), redeem(code, { name: "tom" })]);
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [201, 409]);
  assert.equal((await redeem(code, { name: "goldberry" })).status, 201, "the refused one's use is still there");
  assert.equal((await redeem(code, { name: "merry" })).status, 410);
});
