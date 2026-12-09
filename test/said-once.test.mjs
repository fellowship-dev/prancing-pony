import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

test("a line sent again with the same mark is said once", async () => {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const pipKey = (await call("POST", "/api/keys", OWNER, { label: "pip" })).data.key;
  const sam = (await call("POST", "/api/hello", samKey, { name: "samwise" })).data;
  const pip = (await call("POST", "/api/hello", pipKey, { name: "pippin" })).data;
  const says = (key, who, body, once) => call("POST", "/api/rooms/lobby/messages", key, { as: who.as, body, ...(once ? { once } : {}) });
  const bodies = async () => (await call("GET", "/api/rooms/lobby/messages", samKey)).data.messages.map((m) => `${m.nick}: ${m.body}`);

  const first = await says(samKey, sam, "second breakfast?", "mark-1");
  const again = await says(samKey, sam, "second breakfast?", "mark-1");
  assert.deepEqual([first.status, again.status], [201, 201]);
  assert.equal(again.data.seq, first.data.seq, "a page whose answer was lost sends again with the same mark, and is given the line it already said");
  assert.deepEqual(await bodies(), ["samwise: second breakfast?"], "so the room hears it once");

  const [racing, alongside] = await Promise.all([says(samKey, sam, "elevenses", "mark-2"), says(samKey, sam, "elevenses", "mark-2")]);
  assert.equal(racing.data.seq, alongside.data.seq, "two sends with one mark at the same moment are one line too");

  await says(pipKey, pip, "second breakfast?", "mark-1");
  await says(samKey, sam, "second breakfast?", "mark-3");
  await says(samKey, sam, "second breakfast?");
  await says(samKey, sam, "second breakfast?");
  assert.deepEqual(await bodies(), [
    "samwise: second breakfast?", "samwise: elevenses", "pippin: second breakfast?", "samwise: second breakfast?", "samwise: second breakfast?", "samwise: second breakfast?",
  ], "a mark is each speaker's own, a new mark is a new line, and a line with no mark is said every time, as it always was");
});
