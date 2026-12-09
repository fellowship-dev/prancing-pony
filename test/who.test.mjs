import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, socketInto } from "./inn.mjs";

test("someone who stepped out is not shown as here, though their socket is still open", async () => {
  const env = makeEnv();
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const sam = (await call("POST", "/api/hello", key, { name: "samwise" })).data;
  const here = async () => (await call("GET", "/api/rooms/lobby/who", OWNER)).data.here.filter((person) => person.nick === "samwise");

  await call("GET", "/api/rooms/lobby/messages?as=" + encodeURIComponent(sam.as), key);
  socketInto(env, "lobby", "samwise", () => {}, "");
  assert.deepEqual((await here()).map((person) => person.live), [true], "reading the room with a socket open is being here now");

  await call("POST", "/api/rooms/lobby/leave", key, { as: sam.as });
  assert.deepEqual(await here(), [], "a page in the background says it has left and keeps its socket to go on listening: the people list must not call that being here");

  await call("GET", "/api/rooms/lobby/messages?as=" + encodeURIComponent(sam.as), key);
  assert.deepEqual((await here()).map((person) => person.live), [true], "and reading again is coming back");
});
