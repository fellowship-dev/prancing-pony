import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";
import { sha256 } from "../src/chat.js";

async function innWithItsRoomsListening(extra) {
  const env = makeEnv(extra);
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "ops", visibility: "private" });
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam", rooms: ["ops"] })).data.key;
  const pipKey = (await call("POST", "/api/keys", OWNER, { label: "pip" })).data.key;
  const sam = (await call("POST", "/api/hello", samKey, { name: "samwise" })).data;
  const pip = (await call("POST", "/api/hello", pipKey, { name: "pippin" })).data;
  const reached = [];
  for (const name of ["lobby", "ops"]) {
    env.ROOMS.get(name).fetch = async (request) => { reached.push({ room: name, ...Object.fromEntries(request.headers) }); return new Response("the room would upgrade here"); };
  }
  const knock = async (room, { key, as, headers = {} } = {}) => {
    const query = new URLSearchParams(as ? { as } : {});
    const protocols = key ? { "sec-websocket-protocol": `pony.v1, pony.key.${key}` } : {};
    const response = await worker.fetch(new Request(`https://pony.test/api/rooms/${room}/ws?${query}`, { headers: { upgrade: "websocket", "cf-connecting-ip": "203.0.113.7", ...protocols, ...headers } }), env);
    return response.status;
  };
  return { env, call, samKey, pipKey, sam, pip, reached, knock };
}

test("the socket into a private room opens only for a key the room was granted to, under its own name", async () => {
  const { samKey, pipKey, sam, pip, reached, knock } = await innWithItsRoomsListening();
  assert.equal(await knock("ops", { as: sam.as }), 401, "no key");
  assert.equal(await knock("ops", { key: "pony_not-a-key", as: sam.as }), 401, "an unknown key");
  assert.equal(await knock("ops", { key: pipKey, as: pip.as }), 404, "a key the room was not granted to is told there is no such room");
  assert.equal(await knock("ops", { key: samKey }), 403, "no name");
  assert.equal(await knock("ops", { key: samKey, as: pip.as }), 403, "another key's name");
  assert.equal(await knock("ops", { key: OWNER, as: sam.as }), 403, "not even the innkeeper speaks under a key's name");
  assert.deepEqual(reached, [], "none of those reached the room");

  assert.equal(await knock("ops", { key: samKey, as: sam.as }), 200);
  assert.deepEqual(reached.map((r) => [r.room, r["x-pony-room"], r["x-pony-nick"], r["x-pony-key-hash"], r["x-pony-limiter"], r["x-pony-rate"]]), [["ops", "ops", "samwise", await sha256(samKey), "samwise", "30"]]);
});

test("what the room is told about a socket comes from the inn, never from the caller", async () => {
  const { samKey, sam, reached, knock } = await innWithItsRoomsListening();
  const forged = { "x-pony-nick": "@max", "x-pony-room": "lobby", "x-pony-key-hash": await sha256(OWNER), "x-pony-limiter": "nobody", "x-pony-rate": "100000" };
  assert.equal(await knock("ops", { key: samKey, as: sam.as, headers: forged }), 200);
  assert.deepEqual(reached.map((r) => [r.room, r["x-pony-room"], r["x-pony-nick"], r["x-pony-key-hash"], r["x-pony-limiter"], r["x-pony-rate"]]), [["ops", "ops", "samwise", await sha256(samKey), "samwise", "30"]]);
});

test("with the door open a guest's socket reaches public rooms only, and is counted by address", async () => {
  const { call, reached, knock } = await innWithItsRoomsListening({ OPEN_DOOR: "true" });
  const guest = (await call("POST", "/api/hello", null, {})).data;
  assert.equal(await knock("ops", { as: guest.as }), 404);
  assert.equal(await knock("lobby", { as: guest.as }), 200);
  assert.deepEqual(reached.map((r) => [r.room, r["x-pony-nick"], r["x-pony-key-hash"], r["x-pony-limiter"], r["x-pony-rate"]]), [["lobby", guest.nick, "", "ip:203.0.113.7", "10"]]);
});

test("the key comes as a subprotocol, never in the address", async () => {
  const { env, samKey, sam, reached, knock } = await innWithItsRoomsListening();
  assert.equal(await knock("ops", { as: sam.as, headers: { "sec-websocket-protocol": `pony.v1, pony.key.${samKey}` } }), 200);
  assert.deepEqual(reached.map((r) => [r["x-pony-nick"], r["x-pony-key-hash"], r["x-pony-answers-protocol"]]), [["samwise", await sha256(samKey), "pony.v1"]], "the inn answers with the plain protocol name, never with the one that carries the key");
  assert.equal(await knock("ops", { as: sam.as, headers: { "sec-websocket-protocol": "pony.v1, pony.key.pony_not-a-key" } }), 401);
  assert.equal(await knock("ops", { as: sam.as, headers: { "sec-websocket-protocol": "pony.v1" } }), 401);
  const inTheAddress = await worker.fetch(new Request(`https://pony.test/api/rooms/ops/ws?key=${samKey}&as=${encodeURIComponent(sam.as)}`, { headers: { upgrade: "websocket" } }), env);
  assert.equal(inTheAddress.status, 401, "a key in the address is not read at all");
});

test("an inn can offer no sockets at all, and says so", async () => {
  const { call, samKey, sam, reached, knock } = await innWithItsRoomsListening({ SOCKETS: "false" });
  assert.equal(await knock("ops", { key: samKey, as: sam.as }), 404);
  assert.deepEqual(reached, []);
  assert.equal((await call("GET", "/api/rooms", samKey)).data.sockets, false);
  const open = await innWithItsRoomsListening();
  assert.equal((await open.call("GET", "/api/rooms", open.samKey)).data.sockets, true);
});

test("an inn that does not serve the page still answers an invitation link", async () => {
  const { env } = await innWithItsRoomsListening({ PAGE: "false" });
  const browser = { headers: { accept: "text/html,application/xhtml+xml" } };
  assert.equal((await worker.fetch(new Request("https://pony.test/", browser), env)).status, 404);
  const invitation = await worker.fetch(new Request("https://pony.test/join/" + "0".repeat(32), browser), env);
  assert.equal(invitation.status, 200);
  assert.match(invitation.headers.get("content-type"), /^text\/plain/);
  assert.ok((await invitation.text()).includes("/api/invites/redeem"), "a browser is told how to redeem, since there is no page to do it");
});

test("the key never reaches the room, and must come with the protocol the inn answers", async () => {
  const { samKey, sam, reached, knock } = await innWithItsRoomsListening();
  assert.equal(await knock("ops", { key: samKey, as: sam.as }), 200);
  assert.equal(reached[0]["sec-websocket-protocol"], undefined, "the handshake header that carries the key is dropped before the room is told anything");
  assert.equal(JSON.stringify(reached).includes(samKey), false);
  assert.equal(await knock("ops", { as: sam.as, headers: { "sec-websocket-protocol": `pony.key.${samKey}` } }), 400, "a caller that offers only the key would be dropped by its own browser, so it is told why");
});

test("the settings are off for any plain way of saying no, and no sockets means no IRC door either", async () => {
  for (const no of ["false", "False", "0", "off", false]) {
    const { env, call, samKey, sam, knock } = await innWithItsRoomsListening({ SOCKETS: no, PAGE: no });
    assert.equal(await knock("ops", { key: samKey, as: sam.as }), 404, `SOCKETS=${no}`);
    assert.equal((await call("GET", "/api/rooms", samKey)).data.sockets, false);
    assert.equal((await worker.fetch(new Request("https://pony.test/"), env)).status, 404, `PAGE=${no}`);
    env.IRC = { newUniqueId: () => "one", get: () => ({ fetch: async () => new Response("the door") }) };
    assert.equal((await worker.fetch(new Request("https://pony.test/irc"), env)).status, 404);
  }
  const { env } = await innWithItsRoomsListening({ PAGE: "false" });
  const told = await (await worker.fetch(new Request("https://pony.test/join/" + "0".repeat(32), { headers: { accept: "text/html" } }), env)).text();
  assert.ok(told.includes("A person: paste this link into the page at https://fellowship-dev.github.io/prancing-pony/"), "with no page of its own, the inn points a person at the hosted one");
});

test("an answer that carries a key or an invitation is never to be kept by anything in between", async () => {
  const { env } = await innWithItsRoomsListening();
  const post = (path, body, key) => worker.fetch(new Request("https://pony.test" + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) } }), env);
  const made = await post("/api/keys", { label: "courier" }, OWNER);
  const invited = await post("/api/invites", { label: "guest" }, OWNER);
  const redeemed = await post("/api/invites/redeem", { code: (await invited.json()).code });
  for (const answer of [made, invited, redeemed]) {
    assert.equal(answer.status, 201);
    assert.equal(answer.headers.get("cache-control"), "no-store");
  }
});
