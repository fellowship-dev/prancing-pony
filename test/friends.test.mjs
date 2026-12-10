import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWithSeats(extra) {
  const call = makeServer(extra);
  const keyOf = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const seatOn = async (key, name) => ({ key, ...(await call("POST", "/api/hello", key, { name })).data });
  const seat = async (label, name) => seatOn(await keyOf(label), name);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const merry = await seat("merry", "merry");
  const listOf = async (who) => {
    const { status, data } = await call("GET", "/api/friends?as=" + encodeURIComponent(who.as), who.key);
    assert.equal(status, 200);
    const names = (rows) => rows.map((row) => row.name);
    return { friends: names(data.friends), asked_you: names(data.asked_you), you_asked: names(data.you_asked) };
  };
  const post = (path) => (who, name, more = {}) => call("POST", path, who.key, { as: who.as, name, ...more });
  return { call, keyOf, seatOn, seat, sam, pip, merry, listOf, ask: post("/api/friends"), answer: post("/api/friends/answer"), remove: post("/api/friends/remove") };
}

const NOBODY = { friends: [], asked_you: [], you_asked: [] };

test("a name asks another to be its friend, the other accepts, and each then lists the other", async () => {
  const { sam, pip, merry, listOf, ask, answer } = await innWithSeats();
  assert.deepEqual(await listOf(sam), NOBODY, "nobody has a friend until they ask");
  const asked = await ask(sam, "pippin");
  assert.equal(asked.status, 200);
  assert.deepEqual([asked.data.name, asked.data.friends], ["pippin", false]);
  assert.deepEqual(await listOf(sam), { friends: [], asked_you: [], you_asked: ["pippin"] });
  assert.deepEqual(await listOf(pip), { friends: [], asked_you: ["samwise"], you_asked: [] });
  assert.deepEqual(await listOf(merry), NOBODY, "an ask is between the two and nobody else reads it");
  assert.equal((await ask(sam, "pippin")).status, 200, "asking twice is not an error");
  assert.deepEqual(await listOf(pip), { friends: [], asked_you: ["samwise"], you_asked: [] }, "and leaves one ask");
  assert.equal((await answer(merry, "samwise", { accept: true })).status, 404, "only the name that was asked answers");
  assert.equal((await answer(sam, "pippin", { accept: true })).status, 404, "the asker does not accept its own ask");
  assert.equal((await answer(pip, "samwise")).status, 400, "an answer says accept as true or false");
  const accepted = await answer(pip, "samwise", { accept: true });
  assert.deepEqual([accepted.status, accepted.data.name, accepted.data.friends], [200, "samwise", true]);
  assert.deepEqual(await listOf(sam), { friends: ["pippin"], asked_you: [], you_asked: [] });
  assert.deepEqual(await listOf(pip), { friends: ["samwise"], asked_you: [], you_asked: [] });
  assert.deepEqual((await ask(sam, "pippin")).data.friends, true, "asking a friend changes nothing and says you are friends");
  assert.deepEqual(await listOf(pip), { friends: ["samwise"], asked_you: [], you_asked: [] });
});

test("asking a name that already asked you makes the two friends at once", async () => {
  const { sam, pip, listOf, ask } = await innWithSeats();
  await ask(sam, "pippin");
  const back = await ask(pip, "SAMWISE");
  assert.deepEqual([back.status, back.data.name, back.data.friends], [200, "samwise", true]);
  assert.deepEqual(await listOf(sam), { friends: ["pippin"], asked_you: [], you_asked: [] });
});

test("a declined ask is dropped, the asker reads only that it no longer waits, and may ask again", async () => {
  const { sam, pip, listOf, ask, answer } = await innWithSeats();
  await ask(sam, "pippin");
  const declined = await answer(pip, "samwise", { accept: false });
  assert.deepEqual([declined.status, declined.data], [200, { name: "samwise", friends: false }]);
  assert.deepEqual(await listOf(sam), NOBODY, "the asker sees no ask waiting and nothing that says it was declined");
  assert.deepEqual(await listOf(pip), NOBODY);
  assert.equal((await ask(sam, "pippin")).status, 200);
  assert.deepEqual(await listOf(pip), { friends: [], asked_you: ["samwise"], you_asked: [] });
});

test("either friend ends the friendship, an asker takes an ask back, and removing nothing is refused", async () => {
  const { sam, pip, merry, listOf, ask, answer, remove } = await innWithSeats();
  await ask(sam, "pippin");
  await answer(pip, "samwise", { accept: true });
  assert.equal((await remove(merry, "samwise")).status, 404, "nobody else ends it");
  assert.deepEqual((await remove(pip, "samwise")).data, { name: "samwise", removed: true });
  assert.deepEqual([await listOf(sam), await listOf(pip)], [NOBODY, NOBODY]);
  assert.equal((await remove(pip, "samwise")).status, 404);
  await ask(sam, "merry");
  assert.equal((await remove(sam, "merry")).status, 200, "an ask is taken back the same way");
  assert.deepEqual(await listOf(merry), NOBODY);
});

test("your own name, a name nobody holds, a guest and a name that came with a room are refused in a sentence", async () => {
  const { call, sam, ask } = await innWithSeats({ OPEN_DOOR: "true", ROOM_INVITES: "true" });
  const refusal = async (name) => { const { status, data } = await ask(sam, name); return [status, data.error]; };
  assert.deepEqual(await refusal("samwise"), [400, "that is your own name; a friend is someone else"]);
  assert.deepEqual(await refusal("gollum"), [404, "nobody holds that name"]);
  assert.deepEqual(await refusal(""), [404, "nobody holds that name"]);
  const guest = (await call("POST", "/api/hello", null, { name: "passerby" })).data;
  assert.deepEqual(await refusal("passerby"), [400, "guests share one key, so that name is nobody in particular; they need a key of their own first"]);
  await call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp", minutes: 30, reward: "meat" });
  const code = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data.code;
  const orc = (await call("POST", "/api/invites/redeem", null, { code })).data;
  assert.deepEqual(await refusal(orc.nick), [400, "that name came with a room and lasts only as long as it does"]);

  for (const [who, key] of [[guest, null], [orc, orc.key]]) {
    const tried = [
      await call("GET", "/api/friends?as=" + encodeURIComponent(who.as), key),
      await call("POST", "/api/friends", key, { as: who.as, name: "samwise" }),
      await call("POST", "/api/friends/answer", key, { as: who.as, name: "samwise", accept: true }),
      await call("POST", "/api/friends/remove", key, { as: who.as, name: "samwise" }),
      await call("GET", "/api/dm/setting?as=" + encodeURIComponent(who.as), key),
      await call("POST", "/api/dm/setting", key, { as: who.as, dms: "open" }),
    ];
    assert.deepEqual(tried.map((answer) => answer.status), [403, 403, 403, 403, 403, 403], `${who.nick} keeps no friends and no setting`);
    assert.match(tried[0].data.error, /keeps no friends and takes no direct messages/);
  }
});

test("a friendship is between two names: another name of the same key is not in it, and another key cannot act as yours", async () => {
  const { call, seatOn, sam, pip, listOf, ask, answer } = await innWithSeats();
  const harry = await seatOn(sam.key, "harry");
  await ask(pip, "samwise");
  await answer(sam, "pippin", { accept: true });
  assert.deepEqual(await listOf(harry), NOBODY, "samwise's friend is not harry's, though one key holds both names");
  assert.equal((await answer(harry, "pippin", { accept: true })).status, 404);
  assert.equal((await ask(harry, "samwise")).status, 200, "two names of one key may be friends: they are two participants");
  assert.equal((await call("GET", "/api/friends?as=" + encodeURIComponent(sam.as), pip.key)).status, 403, "a list is read only under the key that holds the name");
  assert.equal((await call("POST", "/api/friends", pip.key, { as: sam.as, name: "merry" })).status, 403);
});

test("the innkeeper is a person like any other here", async () => {
  const { call, sam, listOf, ask } = await innWithSeats();
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  assert.deepEqual((await ask(sam, "max")).data.name, "@max", "the innkeeper is asked by name, with or without the @");
  assert.deepEqual(await listOf(max), { friends: [], asked_you: ["samwise"], you_asked: [] });
  assert.equal((await ask(max, "samwise")).data.friends, true);
  assert.deepEqual(await listOf(sam), { friends: ["@max"], asked_you: [], you_asked: [] });
});

test("each name sets who may send it direct messages, and it is friends until set", async () => {
  const { call, seatOn, sam, pip } = await innWithSeats();
  const get = async (who) => (await call("GET", "/api/dm/setting?as=" + encodeURIComponent(who.as), who.key)).data;
  const set = (who, dms) => call("POST", "/api/dm/setting", who.key, { as: who.as, dms });
  assert.deepEqual(await get(sam), { name: "samwise", dms: "friends" });
  for (const dms of ["open", "closed", "friends", "open"]) {
    assert.deepEqual((await set(sam, dms)).data, { name: "samwise", dms });
    assert.deepEqual(await get(sam), { name: "samwise", dms });
  }
  assert.deepEqual(await get(pip), { name: "pippin", dms: "friends" }, "one name's setting is not another's");
  assert.deepEqual(await get(await seatOn(sam.key, "harry")), { name: "harry", dms: "friends" }, "nor another name's of the same key");
  for (const wrong of ["everyone", "", undefined, 1]) assert.equal((await set(sam, wrong)).status, 400);
  assert.equal((await call("POST", "/api/dm/setting", pip.key, { as: sam.as, dms: "closed" })).status, 403);
});

test("a name that leaves its key takes no friends, asks or setting to whoever holds it next", async () => {
  const { call, keyOf, seatOn, sam, pip, merry, listOf, ask, answer } = await innWithSeats();
  await ask(sam, "pippin");
  await answer(pip, "samwise", { accept: true });
  await ask(merry, "samwise");
  await call("POST", "/api/dm/setting", sam.key, { as: sam.as, dms: "open" });
  await call("POST", "/api/keys/revoke", OWNER, { label: "sam" });
  assert.deepEqual([await listOf(pip), await listOf(merry)], [NOBODY, NOBODY], "the friend and the asker of a name whose key was ended list it no more");
  const next = await seatOn(await keyOf("sam2"), "samwise");
  assert.deepEqual(await listOf(next), NOBODY, "whoever takes the name next has none of its friends");
  assert.equal((await call("GET", "/api/dm/setting?as=" + encodeURIComponent(next.as), next.key)).data.dms, "friends", "nor its setting");

  await ask(next, "pippin");
  await answer(pip, "samwise", { accept: true });
  await call("POST", "/api/dm/setting", next.key, { as: next.as, dms: "closed" });
  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "samwise", to: "merry" })).status, 200);
  const moved = await seatOn(merry.key, "samwise");
  assert.deepEqual([await listOf(moved), await listOf(pip)], [NOBODY, NOBODY], "a name the innkeeper moves to another key leaves its friends behind");
  assert.equal((await call("GET", "/api/dm/setting?as=" + encodeURIComponent(moved.as), merry.key)).data.dms, "friends");
});

test("someone removed from the inn is in nobody's list, and cannot be asked", async () => {
  const { call, sam, pip, listOf, ask, answer } = await innWithSeats();
  await ask(sam, "pippin");
  await answer(pip, "samwise", { accept: true });
  await call("POST", "/api/tags", OWNER, { name: "samwise", tag: "moderator" });
  assert.equal((await call("POST", "/api/people/remove", sam.key, { as: sam.as, name: "pippin" })).status, 200);
  assert.deepEqual(await listOf(sam), NOBODY);
  assert.deepEqual([(await ask(sam, "pippin")).status, (await ask(sam, "pippin")).data.error], [409, "that name was removed from the inn"]);
});

test("the MCP door asks, lists, answers, drops and sets, with the same answers", async () => {
  const { call, sam, pip } = await innWithSeats();
  const tool = async (who, name, given = {}) => {
    const { result } = (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { as: who.as, ...given } } })).data;
    return result.isError ? { refused: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  assert.equal((await tool(sam, "befriend", { name: "pippin" })).friends, false);
  assert.deepEqual((await tool(pip, "friends")).asked_you.map((ask) => ask.name), ["samwise"]);
  assert.equal((await tool(pip, "answer_friend", { name: "samwise", accept: true })).friends, true);
  assert.deepEqual((await tool(sam, "friends")).friends.map((friend) => friend.name), ["pippin"]);
  assert.deepEqual(await tool(sam, "unfriend", { name: "pippin" }), { name: "pippin", removed: true });
  assert.deepEqual(await tool(sam, "unfriend", { name: "pippin" }), { refused: "nothing stands between you and that name: no friendship and no ask" });
  assert.deepEqual(await tool(sam, "dm_setting"), { name: "samwise", dms: "friends" });
  assert.deepEqual(await tool(sam, "dm_setting", { dms: "closed" }), { name: "samwise", dms: "closed" });
  assert.deepEqual(await tool(sam, "dm_setting"), { name: "samwise", dms: "closed" });
});
