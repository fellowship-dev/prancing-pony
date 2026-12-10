import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, settle, ircClient, worker } from "./inn.mjs";

const BOUNDED = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };
const NINE_DAYS_MS = 9 * 24 * 60 * 60 * 1000;
const CAME_WITH_A_ROOM = /a key that came with a room/;

async function innWithACustomerRoom(extra = {}) {
  const env = makeEnv({ PINTS: "true", ROOM_INVITES: "true", ...extra });
  const kept = new Map();
  env.FILES = {
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
  const call = serverOn(env);
  const made = async (method, path, key, body) => {
    const answer = await call(method, path, key, body);
    assert.ok(answer.status < 300, `setting the inn up, ${method} ${path} was answered ${answer.status}: ${JSON.stringify(answer.data)}`);
    return answer.data;
  };
  const seat = async (label, name) => {
    const { key } = await made("POST", "/api/keys", OWNER, { label });
    return { key, ...(await made("POST", "/api/hello", key, { name })) };
  };
  const max = await made("POST", "/api/hello", OWNER, { name: "max" });
  const sam = await seat("sam", "samwise");
  await made("POST", "/api/tags", OWNER, { name: "samwise", tag: "human" });
  await made("POST", "/api/rooms", OWNER, { name: "acme", visibility: "private", topic: "Acme and us" });
  await made("POST", "/api/rooms", OWNER, { name: "lobby" });
  await made("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" });
  await made("POST", "/api/rooms/lobby/messages", sam.key, { as: sam.as, body: "SECRET-OF-lobby said among ourselves" });
  await made("POST", "/api/rooms/acme/messages", OWNER, { as: max.as, body: "welcome, Acme" });
  const passFor = async (asked = {}) => {
    const invitation = await made("POST", "/api/invites", OWNER, { only: "acme", stem: "ana", ...asked });
    return { invitation, pass: await made("POST", "/api/invites/redeem", null, { code: invitation.code }) };
  };
  return { env, call, made, seat, max, sam, passFor };
}

test("the innkeeper gives a pass to one ordinary private room, and its key sees that room and no public room", async () => {
  const { call, passFor } = await innWithACustomerRoom();
  const { invitation, pass } = await passFor({ uses: 5, minutes: 10080 });
  assert.deepEqual([invitation.only, invitation.rooms, invitation.uses, invitation.stem], ["acme", ["acme"], 5, "ana"], "the invitation says which room it is a pass to");
  assert.deepEqual([pass.nick, pass.only, pass.rooms], ["ana-1", "acme", ["acme"]], "and so does the key redeemed from it");

  const listing = (await call("GET", "/api/rooms", pass.key)).data;
  assert.deepEqual(listing.rooms.map((room) => room.name), ["acme"], "the pass lists its room and not the public lobby");
  assert.equal(listing.only, "acme", "the listing tells the page which one room this key came with");
  assert.equal(listing.your_key, null, "and gives it no time limit: an ordinary room has none");

  assert.equal((await call("GET", "/api/rooms/acme/messages", pass.key)).status, 200);
  assert.equal((await call("POST", "/api/rooms/acme/messages", pass.key, { as: pass.as, body: "good morning from Acme" })).status, 201);
  for (const room of ["lobby", "vault"]) {
    assert.equal((await call("GET", `/api/rooms/${room}/messages`, pass.key)).status, 404, `${room} is not there for a pass to acme`);
    assert.equal((await call("GET", `/api/rooms/${room}/who`, pass.key)).status, 404, `nor is who is in ${room}`);
  }
});

test("a pass is made only by the innkeeper and only to an ordinary private room", async () => {
  const { call, made, seat, max, sam } = await innWithACustomerRoom();
  const asked = (key, body) => call("POST", "/api/invites", key, body);
  assert.equal((await asked(sam.key, { only: "acme" })).status, 403, "a key of the inn's makes no pass");
  assert.equal((await asked(OWNER, { only: "nowhere" })).status, 404, "a room that is not there");
  assert.equal((await asked(OWNER, { only: "lobby" })).status, 409, "a public room");
  await made("POST", "/api/rooms", sam.key, { name: "hunt", ...BOUNDED });
  const toABoundedRoom = await asked(OWNER, { only: "hunt" });
  assert.equal(toABoundedRoom.status, 409, "a bounded room brings its own invitation");
  assert.match(toABoundedRoom.data.error, /`room`/);
  assert.equal((await asked(OWNER, { only: "acme", room: "hunt" })).status, 400, "one room is named, in one way");

  const pip = await seat("pip", "pippin");
  await made("POST", "/api/dm/setting", pip.key, { as: pip.as, dms: "open" });
  const dm = await made("POST", "/api/dm", sam.key, { as: sam.as, to: "pippin" });
  assert.equal((await asked(OWNER, { only: dm.room })).status, 409, "direct messages are between two names and take no pass");

  await made("POST", "/api/rooms", OWNER, { name: "attic", visibility: "private" });
  await made("POST", "/api/rooms/attic/archive", OWNER, { as: max.as });
  const toAnArchivedRoom = await asked(OWNER, { only: "attic" });
  assert.ok(toAnArchivedRoom.status >= 400 && toAnArchivedRoom.status < 500, `an archived room takes no pass: ${toAnArchivedRoom.status}`);
});

test("the inn beyond its room is closed to a pass: the tally, the gravestones, the tags of names elsewhere, work, friends and direct messages", async () => {
  const { call, made, max, sam, passFor } = await innWithACustomerRoom();
  const { pass } = await passFor();
  await made("POST", "/api/pints/brew", OWNER, { pints: 10 });
  await made("POST", "/api/rooms/acme/messages", pass.key, { as: pass.as, body: "good morning from Acme" });
  await made("POST", "/api/tags", OWNER, { name: "ana-1", tag: "moderator" });

  for (const [method, path, body] of [
    ["GET", "/api/pints"], ["GET", "/api/gravestones"],
    ["POST", "/api/pints/give", { as: pass.as, to: "samwise", pints: 1 }],
    ["POST", "/api/people/remove", { as: pass.as, name: "samwise" }],
    ["POST", "/api/dm", { as: pass.as, to: "samwise" }], ["POST", "/api/friends", { as: pass.as, name: "samwise" }],
    ["POST", "/api/rooms", { name: "den" }],
  ]) {
    const refused = await call(method, path, pass.key, body);
    assert.equal(refused.status, 403, `${method} ${path} answered a pass ${refused.status}`);
    assert.match(refused.data.error, CAME_WITH_A_ROOM);
  }
  assert.equal((await call("GET", "/api/rooms/acme/messages", sam.key)).status, 404, "samwise holds no grant to acme and was never in it");
  assert.deepEqual((await call("GET", "/api/tags", pass.key)).data.tags, { "ana-1": ["moderator"] }, "a pass reads the tags of the names in its room, and not samwise's human tag");
  assert.deepEqual(Object.keys((await call("GET", "/api/tags", sam.key)).data.tags).sort(), ["ana-1", "samwise"], "a key of the inn's reads them all, as before");
  assert.equal((await call("GET", "/api/pints", sam.key)).data.cellar, 10, "and the tally");

  const work = await made("POST", "/api/rooms/acme/contracts", OWNER, { as: max.as, title: "Sign the order form" });
  await made("POST", `/api/rooms/acme/contracts/${work.contract}/value`, OWNER, { as: max.as, pints: 2 });
  const listed = await call("GET", "/api/rooms/acme/contracts", pass.key);
  assert.equal(listed.status, 200, "a pass reads the work in its room");
  assert.ok(JSON.stringify(listed.data).includes("Sign the order form"));
  for (const [path, body] of [["", { title: "Pay us in pints" }], [`/${work.contract}/claim`, {}], [`/${work.contract}/proof`, { body: "signed" }]]) {
    const refused = await call("POST", `/api/rooms/acme/contracts${path}`, pass.key, { as: pass.as, ...body });
    assert.equal(refused.status, 403, `a pass takes no part in work paid in the inn's pints: contracts${path} answered ${refused.status}`);
    assert.match(refused.data.error, CAME_WITH_A_ROOM);
  }

  for (const path of ["/api/friends", "/api/dm"]) {
    const toThePass = await call("POST", path, sam.key, { as: sam.as, name: "ana-1", to: "ana-1" });
    assert.equal(toThePass.status, 400, `${path} to the name of a pass answered ${toThePass.status}`);
    assert.match(toThePass.data.error, /came with a room/);
  }
});

test("a key of a bounded room still takes the work of its own room, which is paid in the room's reward", async () => {
  const { made, sam } = await innWithACustomerRoom();
  await made("POST", "/api/rooms", sam.key, { name: "hunt", ...BOUNDED });
  const { code } = await made("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" });
  const orc = await made("POST", "/api/invites/redeem", null, { code });
  const work = await made("POST", "/api/rooms/hunt/contracts", orc.key, { as: orc.as, title: "Track the boar" });
  await made("POST", `/api/rooms/hunt/contracts/${work.contract}/claim`, orc.key, { as: orc.as });
  await made("POST", "/api/rooms/hunt/messages", sam.key, { as: sam.as, body: "good hunting" });
  assert.deepEqual((await made("GET", "/api/tags", orc.key)).tags, { samwise: ["human"] }, "and reads the tags of the names in its room, so it can tell a person there from an agent");
});

test("a pass is pushed a mention from its own room and from no other", async () => {
  const { call, made, sam, max, passFor } = await innWithACustomerRoom();
  const { pass } = await passFor();
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
  const subscription = { endpoint: "https://web.push.apple.com/acme-phone", keys: { p256dh: b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } };
  assert.equal((await call("POST", "/api/push/subscribe", pass.key, { as: pass.as, subscription })).status, 201);

  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { sent.push(String(url)); return new Response(null, { status: 201 }); };
  try {
    await made("POST", "/api/rooms/lobby/messages", sam.key, { as: sam.as, body: "@ana-1 @all the cellar key is under the third barrel" });
    await settle();
    assert.deepEqual(sent, [], "no line said in the lobby is sent to the device of a pass to acme");
    await made("POST", "/api/rooms/acme/messages", OWNER, { as: max.as, body: "@ana-1 the order form is ready" });
    await settle();
    assert.deepEqual(sent, [subscription.endpoint], "a mention in its own room reaches it");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a pass signs in over IRC, lists its one room and joins no other", async () => {
  const { env, passFor } = await innWithACustomerRoom();
  const { pass } = await passFor();
  const irc = ircClient(env);
  await irc.type("CAP LS 302", `NICK ${pass.nick}`, `USER ${pass.nick} 0 * :${pass.nick}`, "CAP REQ :sasl message-tags batch draft/chathistory", "AUTHENTICATE PLAIN", "AUTHENTICATE " + Buffer.from(`\0${pass.nick}\0${pass.key}`).toString("base64"), "CAP END");
  assert.ok(irc.heard.some((line) => / 001 /.test(line)), `the pass signs in at the IRC door: ${JSON.stringify(irc.heard)}`);
  let mark = irc.heard.length;
  await irc.type("LIST");
  const listed = irc.heardSince(mark).filter((line) => / 322 /.test(line));
  assert.equal(listed.length, 1, `LIST shows one room to a pass: ${JSON.stringify(listed)}`);
  assert.match(listed[0], / #acme /);
  mark = irc.heard.length;
  await irc.type("JOIN #lobby", "CHATHISTORY LATEST #lobby * 50");
  const heard = JSON.stringify(irc.heardSince(mark));
  assert.ok(/ 403 \S+ #lobby /.test(heard) && !heard.includes("SECRET-OF-lobby"), `the public lobby is not there for it: ${heard}`);
});

test("a pass reads a file left in its room and none left in a public room", async () => {
  const { env, sam, passFor } = await innWithACustomerRoom();
  const { pass } = await passFor();
  const leave = async (key, room) => (await worker.fetch(new Request(`https://pony.test/api/files?room=${room}&name=terms.txt`, { method: "POST", body: "the terms", headers: { "content-type": "text/plain", authorization: "Bearer " + key } }), env)).json();
  const fetched = async (url) => (await worker.fetch(new Request(url, { headers: { authorization: "Bearer " + pass.key } }), env)).status;
  assert.equal(await fetched((await leave(OWNER, "acme")).url), 200, "a file of its own room");
  assert.equal(await fetched((await leave(sam.key, "lobby")).url), 404, "a file of the public lobby");
  assert.equal((await leave(pass.key, "lobby")).error, "no such room", "and it leaves none there");
});

test("a pass outlasts its invitation and ends when the innkeeper ends the key or deletes the room", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { call, passFor } = await innWithACustomerRoom();
  const { invitation, pass } = await passFor({ uses: 3, minutes: 60 });
  const second = (await call("POST", "/api/invites/redeem", null, { code: invitation.code })).data;
  assert.deepEqual([second.nick, second.only], ["ana-2", "acme"]);

  t.mock.timers.tick(NINE_DAYS_MS);
  assert.equal((await call("POST", "/api/invites/redeem", null, { code: invitation.code })).status, 410, "the invitation ran out");
  assert.equal((await call("GET", "/api/rooms/acme/messages", pass.key)).status, 200, "and the key redeemed from it still opens its room: an ordinary room has no end");

  assert.equal((await call("POST", "/api/keys/revoke", OWNER, { label: second.label })).status, 200);
  assert.equal((await call("GET", "/api/rooms/acme/messages", second.key)).status, 401, "the innkeeper ends one pass");
  assert.equal((await call("GET", "/api/rooms/acme/messages", pass.key)).status, 200, "and the other stands");

  assert.equal((await call("POST", "/api/rooms/acme/delete", OWNER, {})).status, 200);
  assert.equal((await call("GET", "/api/rooms", pass.key)).status, 401, "deleting the room ends every pass to it");
});

test("an ordinary invitation to a private room still gives a key that sees the public rooms too", async () => {
  const { call, made } = await innWithACustomerRoom();
  const { code } = await made("POST", "/api/invites", OWNER, { rooms: ["acme"] });
  const key = (await made("POST", "/api/invites/redeem", null, { code })).key;
  assert.deepEqual((await call("GET", "/api/rooms", key)).data.rooms.map((room) => room.name), ["acme", "lobby"]);
  assert.equal((await call("GET", "/api/pints", key)).status, 200);
});
