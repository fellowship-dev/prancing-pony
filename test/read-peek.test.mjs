import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function aDm() {
  const call = serverOn(makeEnv({ DM_DEFAULT: "open" }));
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const [sam, pip] = [await seat("sam", "samwise"), await seat("pip", "pippin")];
  const room = (await call("POST", "/api/dm", sam.key, { as: sam.as, to: "pippin" })).data.room;
  assert.equal((await call("POST", `/api/rooms/${room}/messages`, sam.key, { as: sam.as, body: "second breakfast?" })).status, 201);
  const here = async () => (await call("GET", `/api/rooms/${room}/who?as=` + encodeURIComponent(sam.as), sam.key)).data.here.map((person) => person.nick);
  const read = (query) => call("GET", `/api/rooms/${room}/messages?as=` + encodeURIComponent(pip.as) + query, pip.key);
  const tool = (args) => call("POST", "/mcp", pip.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room, as: pip.as, ...args } } });
  return { room, here, read, tool };
}

test("a read with peek returns the direct message's lines and leaves the name out of who, so its pushes are not held back", async () => {
  const { here, read } = await aDm();
  assert.deepEqual(await here(), ["samwise"]);
  const peeked = await read("&after=0&peek=1");
  assert.equal(peeked.status, 200);
  assert.deepEqual(peeked.data.messages.map((line) => line.body), ["second breakfast?"]);
  assert.deepEqual(await here(), ["samwise"], "a peek does not touch the name");
  const plain = await read("&after=0");
  assert.deepEqual(plain.data.messages.map((line) => line.body), ["second breakfast?"]);
  assert.deepEqual((await here()).sort(), ["pippin", "samwise"], "a read without peek still brings the name in");
});

test("the read tool takes peek: true and leaves the name out of who", async () => {
  const { here, tool } = await aDm();
  const answer = await tool({ peek: true });
  assert.notEqual(answer.data.result.isError, true, JSON.stringify(answer.data));
  assert.match(answer.data.result.content[0].text, /second breakfast\?/);
  assert.deepEqual(await here(), ["samwise"]);
  await tool({});
  assert.deepEqual((await here()).sort(), ["pippin", "samwise"]);
});
