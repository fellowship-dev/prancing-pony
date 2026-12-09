import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, socketInto, settle } from "./inn.mjs";
import { sha256 } from "../src/chat.js";

async function innWithSamListening() {
  const env = makeEnv();
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "ops", visibility: "private" });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam", rooms: ["ops"] })).data.key;
  const sam = (await call("POST", "/api/hello", samKey, { name: "samwise" })).data;
  const heard = [];
  const closed = [];
  socketInto(env, "ops", sam.nick, (text) => heard.push(JSON.parse(text)), await sha256(samKey));
  const room = env.ROOMS.get("ops");
  const socket = room.ctx.sockets.at(-1);
  socket.close = (code, reason) => closed.push(reason);
  const maxSays = async (body) => { await call("POST", "/api/rooms/ops/messages", OWNER, { as: max.as, body }); await settle(); };
  const samTypes = async (body) => { await room.webSocketMessage(socket, JSON.stringify({ body })); await settle(); };
  const said = async () => (await call("GET", "/api/rooms/ops/messages", OWNER)).data.messages.map((line) => `${line.nick}: ${line.body}`);
  return { call, heard, closed, maxSays, samTypes, said };
}

test("a key revoked while its room socket is open hears nothing more", async () => {
  const inn = await innWithSamListening();
  await inn.maxSays("the cellar door code is 4412");
  assert.deepEqual(inn.heard.map((frame) => frame.message.body), ["the cellar door code is 4412"], "a key in good standing hears its private room over the socket");

  await inn.call("POST", "/api/keys/revoke", OWNER, { label: "sam" });
  await inn.maxSays("now that sam is gone: the new code is 9031");
  assert.deepEqual(inn.heard.map((frame) => frame.message.body), ["the cellar door code is 4412"], "a revoked key must not go on hearing a private room through a socket it opened earlier");
  assert.deepEqual(inn.closed, ["your key no longer opens this door"], "the inn closes the socket of a revoked key and says why");
});

test("a key revoked while its room socket is open speaks no more, even once another key holds its name", async () => {
  const inn = await innWithSamListening();
  await inn.samTypes("here before the revoke");
  assert.deepEqual(await inn.said(), ["samwise: here before the revoke"], "a key in good standing speaks over the socket");

  await inn.call("POST", "/api/keys/revoke", OWNER, { label: "sam" });
  await inn.samTypes("still here after it");
  assert.deepEqual(await inn.said(), ["samwise: here before the revoke"], "a revoked key must not go on speaking through a socket it opened earlier");

  const pipKey = (await inn.call("POST", "/api/keys", OWNER, { label: "pip", rooms: ["ops"] })).data.key;
  await inn.call("POST", "/api/hello", pipKey, { name: "samwise" });
  await inn.samTypes("and now under a name that is someone else's");
  assert.deepEqual(await inn.said(), ["samwise: here before the revoke"], "the old socket must not write under a name another key has since taken");
});
