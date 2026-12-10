import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";
import { Directory } from "../src/index.ts";

const KEEPER = ["moderator", "human"];
const BOUNDED = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

class DirectoryFromBeforeInvitationsCarriedTags extends Directory {
  createInvite({ tags, ...asked }) {
    super.createInvite(asked);
  }
  redeemInvite(asked) {
    const { tags, ...answered } = super.redeemInvite(asked);
    return answered;
  }
  createKey({ tags, ...asked }) {
    return super.createKey(asked);
  }
}

function anInn(classes = {}) {
  const call = serverOn(makeEnv({ PINTS: "true", ROOM_INVITES: "true" }, classes));
  const invite = (asked = {}, key = OWNER) => call("POST", "/api/invites", key, asked);
  const redeem = (code, more = {}) => call("POST", "/api/invites/redeem", null, { code, ...more });
  const tagsHeld = async () => (await call("GET", "/api/tags", OWNER)).data.tags;
  return { call, invite, redeem, tagsHeld };
}

test("the innkeeper makes an invitation of one use that carries tags, and the key redeemed holds them and is told it keeps the inn", async () => {
  const { call, invite, redeem, tagsHeld } = anInn();
  const made = await invite({ tags: KEEPER, uses: 1, minutes: 10080 });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  assert.deepEqual([made.data.tags, made.data.uses], [KEEPER, 1], "the invitation says which tags it carries");

  const joined = await redeem(made.data.code, { name: "butterbur" });
  assert.equal(joined.status, 201, JSON.stringify(joined.data));
  assert.deepEqual(joined.data.tags, KEEPER, "the answer names the tags the key holds");
  assert.equal(joined.data.note, "you keep this inn: your key holds the moderator and human tags");
  assert.deepEqual(await tagsHeld(), { butterbur: KEEPER }, "and the inn's own list of tags agrees");

  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const sam = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const samwise = (await call("POST", "/api/hello", sam, { name: "samwise" })).data;
  const said = (await call("POST", "/api/rooms/works/messages", sam, { as: samwise.as, body: "the key is under the mat" })).data;
  const hidden = await call("POST", `/api/rooms/works/messages/${said.seq}/hide`, joined.data.key, { as: joined.data.as });
  assert.equal(hidden.status, 200, `a moderator hides another's line, and this key is one: ${JSON.stringify(hidden.data)}`);

  assert.equal((await redeem(made.data.code, { name: "nob" })).status, 410, "one use is one keeper");
  assert.deepEqual(Object.keys(await tagsHeld()), ["butterbur"]);
});

test("redeemed with no name, the key holds the tags under whatever name it then takes", async () => {
  const { call, invite, redeem, tagsHeld } = anInn();
  const joined = await redeem((await invite({ tags: KEEPER, label: "first" })).data.code);
  assert.equal(joined.status, 201, JSON.stringify(joined.data));
  assert.match(joined.data.label, /^first-[0-9a-f]{6}$/);
  assert.match(joined.data.note, /^you keep this inn/);
  await call("POST", "/api/hello", joined.data.key, { name: "butterbur" });
  assert.deepEqual(await tagsHeld(), { butterbur: KEEPER });
});

test("a name refused at the door leaves the invitation's one use and its tags for the next try", async () => {
  const { call, invite, redeem, tagsHeld } = anInn();
  const sam = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  await call("POST", "/api/hello", sam, { name: "samwise" });
  const { code } = (await invite({ tags: KEEPER })).data;
  assert.equal((await redeem(code, { name: "samwise" })).status, 409);
  assert.deepEqual(await tagsHeld(), {}, "a refused join grants nobody a tag");
  assert.deepEqual((await redeem(code, { name: "butterbur" })).data.tags, KEEPER);
  assert.deepEqual(await tagsHeld(), { butterbur: KEEPER });
});

test("an invitation with no tags is what it was: its answers name none and its key holds none", async () => {
  const { invite, redeem, tagsHeld } = anInn();
  const made = await invite({ uses: 3 });
  assert.equal(made.status, 201);
  assert.equal("tags" in made.data, false);
  const joined = await redeem(made.data.code, { name: "pippin" });
  assert.deepEqual(Object.keys(joined.data).sort(), ["as", "first", "key", "label", "nick", "rooms"]);
  assert.deepEqual(await tagsHeld(), {});
});

test("an invitation that carries a tag and not moderator says which tag the key holds and does not say it keeps the inn", async () => {
  const { invite, redeem, tagsHeld } = anInn();
  const made = await invite({ tags: ["Brewer", "brewer"] });
  assert.deepEqual(made.data.tags, ["brewer"], "capitals are read as small letters and a tag named twice is carried once");
  const joined = await redeem(made.data.code, { name: "nob" });
  assert.equal(joined.data.note, "your key holds the brewer tag");
  assert.deepEqual(await tagsHeld(), { nob: ["brewer"] });
});

test("tags on an invitation of more than one use are refused", async () => {
  const { invite } = anInn();
  for (const uses of [2, 100]) {
    const refused = await invite({ tags: KEEPER, uses });
    assert.equal(refused.status, 400, `${uses}: ${JSON.stringify(refused.data)}`);
    assert.match(refused.data.error, /of one use/);
    assert.equal("code" in refused.data, false);
  }
});

test("tags that are not a list of tags the inn knows are refused", async () => {
  const { invite } = anInn();
  for (const tags of [[], "moderator", ["moderator", "wizard"], ["innkeeper"], [""], {}, 7, true]) {
    const refused = await invite({ tags });
    assert.equal(refused.status, 400, `${JSON.stringify(tags)}: ${JSON.stringify(refused.data)}`);
    assert.match(refused.data.error, /moderator, human, brewer/);
    assert.equal("code" in refused.data, false);
  }
});

test("tags on an invitation to one room, a bounded room or a pass, are refused", async () => {
  const { call, invite } = anInn();
  await call("POST", "/api/rooms", OWNER, { name: "hunt", ...BOUNDED });
  await call("POST", "/api/rooms", OWNER, { name: "acme", visibility: "private" });
  for (const toOneRoom of [{ room: "hunt" }, { only: "acme" }]) {
    assert.equal((await invite(toOneRoom)).status, 201, "without tags the same invitation is made");
    const refused = await invite({ ...toOneRoom, tags: KEEPER });
    assert.equal(refused.status, 400, JSON.stringify(refused.data));
    assert.match(refused.data.error, /carries no tags/);
  }
});

test("anyone but the innkeeper who sends tags is refused, a moderator and whoever opened a bounded room included", async () => {
  const { call, invite, redeem, tagsHeld } = anInn();
  const keeper = (await redeem((await invite({ tags: KEEPER })).data.code, { name: "butterbur" })).data;
  const sam = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  await call("POST", "/api/hello", sam, { name: "samwise" });
  assert.equal((await call("POST", "/api/rooms", sam, { name: "hunt", ...BOUNDED })).status, 201);
  assert.equal((await invite({ room: "hunt" }, sam)).status, 201, "it invites to the room it opened");

  for (const [who, key, asked] of [["a moderator", keeper.key, { tags: ["human"] }], ["a key", sam, { tags: KEEPER }], ["whoever opened the room", sam, { room: "hunt", tags: KEEPER }], ["a key sending an empty list", sam, { room: "hunt", tags: [] }]]) {
    const refused = await invite(asked, key);
    assert.equal(refused.status, 403, `${who}: ${JSON.stringify(refused.data)}`);
    assert.match(refused.data.error, /only the innkeeper makes an invitation that carries tags/, who);
  }
  assert.deepEqual(await tagsHeld(), { butterbur: KEEPER });
});

test("over a directory from before invitations carried tags, as for some minutes after a deploy, a tagged invitation is refused with 503 and no key is ever given tags by it", async () => {
  const { call, invite, redeem, tagsHeld } = anInn({ Directory: DirectoryFromBeforeInvitationsCarriedTags });
  const refused = await invite({ tags: KEEPER });
  assert.equal(refused.status, 503, JSON.stringify(refused.data));
  assert.match(refused.data.error, /between two versions/);
  assert.equal("code" in refused.data, false, "no code is handed out for an invitation that kept no tags");
  assert.equal("link" in refused.data, false);

  const ordinary = await invite({ label: "claude" });
  assert.equal(ordinary.status, 201, "an invitation with no tags is made as before");
  const joined = await redeem(ordinary.data.code, { name: "pippin" });
  assert.equal(joined.status, 201, JSON.stringify(joined.data));
  assert.equal("tags" in joined.data, false);
  assert.equal("note" in joined.data, false);
  assert.equal((await call("POST", "/api/hello", joined.data.key, { name: "pippin" })).status, 200);
  assert.deepEqual(await tagsHeld(), {});
});

test("tags stand beside a name the invitation hands over: the one key redeemed holds that name and the tags", async () => {
  const { invite, redeem, tagsHeld } = anInn();
  const made = await invite({ tags: KEEPER, name: "frodo", uses: 5 });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  assert.deepEqual([made.data.name, made.data.tags, made.data.uses], ["frodo", KEEPER, 1], "an invitation that hands over a name is of one use, so its tags are given once");
  const joined = await redeem(made.data.code);
  assert.equal(joined.status, 201, JSON.stringify(joined.data));
  assert.deepEqual([joined.data.nick, joined.data.tags, joined.data.note], ["frodo", KEEPER, "you keep this inn: your key holds the moderator and human tags"]);
  assert.deepEqual(await tagsHeld(), { frodo: KEEPER });
  assert.equal((await redeem(made.data.code)).status, 410);
});
