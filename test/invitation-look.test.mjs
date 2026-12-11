import test from "node:test";
import assert from "node:assert/strict";
import { Directory, Room } from "../src/index.ts";
import { OWNER, makeEnv, worker } from "./inn.mjs";

const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };
const NO_SUCH_INVITATION = "no such invitation: it is wrong, used up or over";
const HOSTILE_ABOUT = "<img src=x onerror=alert(1)> **come in** [here](javascript:alert(2))";

function innOn(env) {
  const call = async (method, path, key, body, ip = "203.0.113.1") => {
    const response = await worker.fetch(new Request("https://pony.test" + path, {
      method,
      headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...(key ? { authorization: "Bearer " + key } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }), env);
    return { status: response.status, cache: response.headers.get("cache-control"), retry: response.headers.get("retry-after"), data: await response.json().catch(() => null) };
  };
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const look = (code, ip) => call("GET", `/api/invites/${code}`, null, undefined, ip);
  return { env, call, seat, look };
}

const anInn = (settings = {}, classes = {}) => innOn(makeEnv({ ROOM_INVITES: "true", ...settings }, classes));

test("a look at an invitation, with no key at a closed inn, tells what it hands over and never spends it", async () => {
  const { call, seat, look } = anInn();
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  await call("POST", "/api/rooms", OWNER, { name: "stable" });
  await call("POST", "/api/rooms", OWNER, { name: "den", visibility: "private", topic: "the quiet room" });
  await call("POST", "/api/rooms/den/messages", OWNER, { as: max.as, body: "the fire is lit" });
  await call("POST", "/api/rooms/den/messages", OWNER, { as: max.as, body: "and the kettle is on" });
  const made = (await call("POST", "/api/invites", OWNER, { rooms: ["den", "nowhere"], name: "ana", password: "mellon", minutes: 90, about: "Ana, this is  the\nback room\tof the inn." })).data;
  assert.equal(made.about, "Ana, this is the back room of the inn.", "the maker is told the one line it keeps");

  const seen = await look(made.code);
  assert.equal(seen.status, 200, JSON.stringify(seen.data));
  assert.equal(seen.cache, "no-store", "a look is never kept by a cache");
  const here = (await call("GET", "/api/rooms/den/who", OWNER)).data.here.length;
  assert.deepEqual(seen.data, {
    valid: true,
    expires_at: made.expires_at,
    uses_left: 1,
    password: true,
    name: "ana",
    by: { name: "@max", display: null },
    about: "Ana, this is the back room of the inn.",
    rooms: [{ name: "den", here, lines: 2 }],
  }, "the rooms are those the invitation grants that stand, with counts and no names of people; the public room it does not grant is not among them");
  assert.deepEqual((await look(made.code)).data, seen.data, "a second look sees the same: looking spends nothing");

  const refusedAsPassword = await call("POST", "/api/invites/redeem", null, { code: made.code });
  assert.equal(refusedAsPassword.status, 401, "the password is still asked for, and the look told it would be");
  const redeemed = await call("POST", "/api/invites/redeem", null, { code: made.code, password: "mellon" });
  assert.equal(redeemed.status, 201, "the invitation still opens after being looked at");
  assert.equal(redeemed.data.nick, "ana");

  const spent = await look(made.code);
  assert.deepEqual([spent.status, spent.data.error], [404, NO_SUCH_INVITATION], "a spent invitation is not found");
  for (const wrong of ["0".repeat(32), "nope", "redeem", "%3Cscript%3E"]) {
    const answered = await look(wrong);
    assert.deepEqual([answered.status, answered.data.error], [404, NO_SUCH_INVITATION], `a wrong code, ${wrong}, answers just as a spent one does`);
  }
  assert.ok(!JSON.stringify(spent.data).includes(made.code), "a refusal does not repeat the code");
});

test("an expired invitation, one whose maker was ended and one whose room closed answer the same 404", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { call, seat, look } = anInn();
  const sam = await seat("sam", "samwise");
  await call("POST", "/api/rooms", sam.key, HUNT);
  const lasting = (await call("POST", "/api/invites", OWNER, { minutes: 60 })).data.code;
  const toTheHunt = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc", uses: 5 })).data.code;
  assert.equal((await look(lasting)).status, 200);
  assert.equal((await look(toTheHunt)).status, 200);

  t.mock.timers.tick(31 * 60 * 1000);
  assert.deepEqual([(await look(toTheHunt)).status, (await look(toTheHunt)).data.error], [404, NO_SUCH_INVITATION], "once its room has closed");
  t.mock.timers.tick(30 * 60 * 1000);
  assert.deepEqual([(await look(lasting)).status, (await look(lasting)).data.error], [404, NO_SUCH_INVITATION], "once it is past its time");

  const pip = await seat("pip", "pippin");
  await call("POST", "/api/rooms", pip.key, { ...HUNT, name: "ford" });
  const fromPip = (await call("POST", "/api/invites", pip.key, { room: "ford" })).data.code;
  assert.equal((await look(fromPip)).status, 200);
  await call("POST", "/api/keys/revoke", OWNER, { label: "pip" });
  assert.deepEqual([(await look(fromPip)).status, (await look(fromPip)).data.error], [404, NO_SUCH_INVITATION], "once the key that made it has ended");
});

test("a bounded room's invitation names its maker with their display name, and the maker's own line is kept as it was written, as text", async () => {
  const { call, seat, look } = anInn();
  const sam = await seat("sam", "samwise");
  await call("POST", "/api/display", sam.key, { as: sam.as, display: "Sam Gamgee" });
  await call("POST", "/api/rooms", sam.key, HUNT);
  await call("POST", "/api/rooms/hunt/messages", sam.key, { as: sam.as, body: "a boar, by the stream" });
  const made = await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc", uses: 3, about: HOSTILE_ABOUT });
  assert.equal(made.status, 201, JSON.stringify(made.data));

  const seen = (await look(made.data.code)).data;
  assert.deepEqual(seen.by, { name: "samwise", display: "Sam Gamgee" });
  assert.equal(seen.about, HOSTILE_ABOUT, "the line is handed back exactly, for the page to show as text and never as markup");
  assert.deepEqual(seen.rooms, [{ name: "hunt", here: (await call("GET", "/api/rooms/hunt/who", sam.key)).data.here.length, lines: 1 }]);
  assert.equal(seen.name, null, "an invitation with a stem hands over no one name");
  assert.equal(seen.password, false);
  assert.equal(seen.uses_left, 3);
});

test("the line about an invitation is one line of up to 200 characters, and an invitation without one says so with null", async () => {
  const { call, look } = anInn();
  const tooLong = await call("POST", "/api/invites", OWNER, { about: "a".repeat(201) });
  assert.equal(tooLong.status, 400, "a longer line is refused");
  assert.equal("code" in tooLong.data, false, "and no invitation is made");
  assert.equal((await call("POST", "/api/invites", OWNER, { about: "a".repeat(200) })).status, 201);
  const plain = (await call("POST", "/api/invites", OWNER, {})).data;
  assert.equal("about" in plain, false);
  assert.equal((await look(plain.code)).data.about, null);
  assert.equal((await look(plain.code)).data.by, null, "an innkeeper who never said hello has no name to show");
});

test("the inn's own line is in its signed statement when INN_ABOUT is set, and absent when it is not", async () => {
  const about = (inn) => inn.call("GET", "/api/info").then((answered) => JSON.parse(answered.data.manifest).about);
  assert.equal(await about(anInn({ INN_ABOUT: "  An inn for the\nhobbits of the Shire  " })), "An inn for the hobbits of the Shire");
  assert.equal(await about(anInn()), undefined);
  assert.equal((await about(anInn({ INN_ABOUT: "b".repeat(300) }))).length, 200, "a longer setting is cut to 200 characters");
});

test("looks are limited by address: the 31st in a minute from one address is answered 429, and another address still looks", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { call, look } = anInn();
  const { code } = (await call("POST", "/api/invites", OWNER, {})).data;
  for (let tried = 0; tried < 30; tried++) assert.equal((await look(tried % 2 ? code : "0".repeat(32), "198.51.100.7")).status, tried % 2 ? 200 : 404);
  const slowed = await look(code, "198.51.100.7");
  assert.equal(slowed.status, 429, "wrong codes count as much as right ones");
  assert.ok(Number(slowed.retry) > 0, "it says when to look again");
  assert.equal((await look(code, "198.51.100.8")).status, 200);
  t.mock.timers.tick(60 * 1000);
  assert.equal((await look(code, "198.51.100.7")).status, 200, "a minute later the address looks again");
});

test("a paused inn still answers a look", async () => {
  const inn = anInn();
  const { code } = (await inn.call("POST", "/api/invites", OWNER, {})).data;
  inn.env.PAUSED = "true";
  assert.equal((await inn.look(code)).status, 200);
});

class DirectoryFromBeforeLooks extends Directory {
  createInvite({ about, ...asked }) {
    return { tags: super.createInvite(asked).tags };
  }
}
DirectoryFromBeforeLooks.prototype.lookAtInvitation = undefined;

class RoomFromBeforeLooks extends Room {}
RoomFromBeforeLooks.prototype.headcount = undefined;

test("over a directory or a room from before looks, as for some minutes after a deploy, the door answers 503 and no line about an invitation is lost", async () => {
  const before = anInn({}, { Directory: DirectoryFromBeforeLooks });
  const refused = await before.call("POST", "/api/invites", OWNER, { about: "the back room" });
  assert.deepEqual([refused.status, "code" in refused.data], [503, false], "an invitation whose line could not be kept is not made");
  const { code } = (await before.call("POST", "/api/invites", OWNER, {})).data;
  const notYet = await before.look(code);
  assert.deepEqual([notYet.status, notYet.retry], [503, "30"], JSON.stringify(notYet.data));

  const oldRoom = anInn({}, { Room: RoomFromBeforeLooks });
  await oldRoom.call("POST", "/api/rooms", OWNER, { name: "den", visibility: "private" });
  const toTheDen = (await oldRoom.call("POST", "/api/invites", OWNER, { rooms: ["den"] })).data.code;
  assert.equal((await oldRoom.look(toTheDen)).status, 503, "a room that cannot count yet makes the look wait, rather than answer without it");
  const toNoRoom = (await oldRoom.call("POST", "/api/invites", OWNER, {})).data.code;
  assert.equal((await oldRoom.look(toNoRoom)).status, 200, "an invitation that grants no room needs no room to count");
});
