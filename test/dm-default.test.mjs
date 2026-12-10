import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle } from "./inn.mjs";

const FRIENDS_ONLY = "pippin takes direct messages from friends only; ask to be friends first";

function innWith(settings = {}) {
  const call = serverOn(makeEnv(settings));
  const keyOf = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const seatOn = async (key, name) => ({ key, ...(await call("POST", "/api/hello", key, { name })).data });
  const seat = async (label, name) => seatOn(await keyOf(label), name);
  const open = (who, to) => call("POST", "/api/dm", who.key, { as: who.as, to });
  const says = (who, room, body, re) => call("POST", `/api/rooms/${room}/messages`, who.key, { as: who.as, body, ...(re && { re }) });
  const setDms = (who, dms) => call("POST", "/api/dm/setting", who.key, { as: who.as, dms });
  const dmsOf = async (who) => (await call("GET", "/api/dm/setting?as=" + encodeURIComponent(who.as), who.key)).data.dms;
  const befriend = async (one, other) => {
    assert.equal((await call("POST", "/api/friends", one.key, { as: one.as, name: other.nick })).status, 200);
    assert.equal((await call("POST", "/api/friends/answer", other.key, { as: other.as, name: one.nick, accept: true })).status, 200);
  };
  return { call, keyOf, seatOn, seat, open, says, setDms, dmsOf, befriend };
}

test("an inn whose DM_DEFAULT is open lets a name that never chose be written to by anyone with a key of their own", async () => {
  const { seat, open, says, dmsOf } = innWith({ DM_DEFAULT: "open" });
  const [sam, pip] = [await seat("sam", "samwise"), await seat("pip", "pippin")];
  assert.equal(await dmsOf(pip), "open", "a name that never chose is told the inn's default");
  const opened = await open(sam, "pippin");
  assert.deepEqual([opened.status, opened.data.with, opened.data.may_say], [200, "pippin", true], "no friendship is needed");
  assert.equal((await says(sam, opened.data.room, "second breakfast?")).status, 201);
  assert.equal((await says(pip, opened.data.room, "always")).status, 201);
});

test("a name's own choice wins over the inn's default, whichever way it chose", async () => {
  const { seat, open, says, setDms, dmsOf, befriend } = innWith({ DM_DEFAULT: "open" });
  const [sam, pip, merry] = [await seat("sam", "samwise"), await seat("pip", "pippin"), await seat("merry", "merry")];
  const room = (await open(sam, "pippin")).data.room;
  await setDms(pip, "friends");
  assert.equal(await dmsOf(pip), "friends");
  const refused = await open(merry, "pippin");
  assert.deepEqual([refused.status, refused.data.error], [403, FRIENDS_ONLY], "a name that chose friends is kept to friends in an open inn");
  assert.equal((await says(sam, room, "still there?")).status, 403, "and the choice is asked at every line of a room opened before it");
  assert.equal((await says(pip, room, "yes")).status, 201, "the other never chose, so the inn's default still takes lines for them");
  await befriend(merry, pip);
  assert.equal((await open(merry, "pippin")).status, 200);
  await setDms(pip, "closed");
  const closed = await open(sam, "pippin");
  assert.deepEqual([closed.status, closed.data.may_say], [200, false], "closed refuses everyone's lines in an open inn too");
  assert.equal((await open(merry, "samwise")).status, 200, "and changes nothing for a name that did not choose");
});

test("an inn that sets no DM_DEFAULT, or sets anything but open, keeps a name that never chose to friends", async () => {
  for (const settings of [{}, { DM_DEFAULT: "friends" }, { DM_DEFAULT: "closed" }, { DM_DEFAULT: "OPEN" }, { DM_DEFAULT: "true" }, { DM_DEFAULT: "" }]) {
    const { seat, open, setDms, dmsOf } = innWith(settings);
    const [sam, pip] = [await seat("sam", "samwise"), await seat("pip", "pippin")];
    assert.equal(await dmsOf(pip), "friends", JSON.stringify(settings));
    const refused = await open(sam, "pippin");
    assert.deepEqual([refused.status, refused.data.error], [403, FRIENDS_ONLY], JSON.stringify(settings));
    await setDms(pip, "open");
    assert.equal((await open(sam, "pippin")).status, 200, "a name still opens its own in such an inn");
  }
});

test("an open default opens nothing to or from a guest or a key that came with a room", async () => {
  const { call, seat, open } = innWith({ DM_DEFAULT: "open", OPEN_DOOR: "true", ROOM_INVITES: "true" });
  const [sam, pip] = [await seat("sam", "samwise"), await seat("pip", "pippin")];
  assert.equal((await open(sam, "pippin")).status, 200, "the default is open here, so the refusals below are the wall");
  const guest = { key: null, ...(await call("POST", "/api/hello", null, { name: "passerby" })).data };
  await call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp", minutes: 30, reward: "meat" });
  const orc = (await call("POST", "/api/invites/redeem", null, { code: (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data.code })).data;
  for (const who of [guest, orc]) {
    assert.equal((await open(who, "pippin")).status, 403, `${who.nick} opens none`);
    assert.equal((await open(sam, who.nick)).status, 400, `none is opened to ${who.nick}`);
    assert.equal((await call("GET", "/api/dm/setting?as=" + encodeURIComponent(who.as), who.key)).status, 403, `${who.nick} has no setting to default`);
  }
});

async function phoneOf(call, who) {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
  const endpoint = `https://web.push.apple.com/${who.nick}-phone`;
  const subscription = { endpoint, keys: { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } };
  assert.equal((await call("POST", "/api/push/subscribe", who.key, { as: who.as, subscription })).status, 201);
  return endpoint;
}

test("every line said in a direct message is pushed to the other name, and to no other name, key or later holder", async (t) => {
  const { call, keyOf, seatOn, seat, open, says, befriend } = innWith();
  const [sam, pip, merry] = [await seat("sam", "samwise"), await seat("pip", "pippin"), await seat("merry", "merry")];
  const gaffer = await seatOn(sam.key, "gaffer");
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  await befriend(sam, pip);
  const room = (await open(sam, "pippin")).data.room;
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const phones = {};
  for (const who of [sam, pip, merry, gaffer]) phones[who.nick] = await phoneOf(call, who);
  phones.max = await phoneOf(call, { ...max, nick: "max" });
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { sent.push(String(url)); return new Response(null, { status: 201 }); };
  t.after(() => { globalThis.fetch = realFetch; });
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const pushedBy = async (who, where, body, re) => {
    t.mock.timers.tick(2 * 60 * 1000);
    sent.length = 0;
    const said = await says(who, where, body, re);
    await settle();
    return { status: said.status, seq: said.data.seq, to: [...sent].sort() };
  };

  const first = await pushedBy(sam, room, "are you up?");
  assert.deepEqual([first.status, first.to], [201, [phones.pippin]], "a line that names nobody reaches the other of the two: not the speaker, not another name of the speaker's key, not a third key, not the innkeeper");
  assert.deepEqual((await pushedBy(pip, room, "barely")).to, [phones.samwise], "and the answer reaches the first, not the other name its key holds");
  assert.deepEqual((await pushedBy(pip, room, "and you?", first.seq)).to, [phones.samwise], "a reply in it is pushed once");
  assert.deepEqual((await pushedBy(sam, room, "@pippin come down")).to, [phones.pippin], "and so is a line that also names them");
  assert.deepEqual((await pushedBy(sam, "lobby", "is anyone up?")).to, [], "in any other room a line that names nobody is still pushed to nobody");

  sent.length = 0;
  assert.equal((await says(pip, room, "coming")).status, 201);
  assert.equal((await says(sam, room, "good")).status, 201);
  await settle();
  assert.deepEqual(sent, [phones.samwise], "one who spoke in the room within the last minute has it open and is not pushed");

  assert.equal((await call("POST", "/api/keys/revoke", OWNER, { label: "pip" })).status, 200);
  const next = await seatOn(await keyOf("pip2"), "pippin");
  await phoneOf(call, next);
  const after = await pushedBy(sam, room, "pippin?");
  assert.deepEqual([after.status, after.to], [403, []], "once a name has left its key no line is taken, so whoever holds the name next is pushed nothing from the old room");
});
