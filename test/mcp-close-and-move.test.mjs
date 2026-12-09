import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innWithTheDoor() {
  const env = makeEnv();
  const call = serverOn(env);
  const seat = async (label) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: label })).data;
    return { key, as: me.as, nick: me.nick };
  };
  const door = async (who, name, args = {}) => {
    const { result } = (await call("POST", "/mcp", who, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data;
    return result.isError ? { refused: result.content[0].text } : { answer: result.content[0].text };
  };
  return { call, door, orc: await seat("orc"), sam: await seat("sam"), pip: await seat("pip") };
}

const hunt = (name, goal = "take the hill") => ({ name, goal, minutes: 60, reward: "axes" });

test("through the MCP door whoever opened a bounded room closes it early, and its board comes back fenced", async () => {
  const { call, door, orc, sam } = await innWithTheDoor();
  assert.equal((await call("POST", "/api/rooms", orc.key, hunt("hunt"))).status, 201);

  assert.match((await door(sam.key, "close_room", { room: "hunt" })).refused, /whoever opened a room closes it/, "a key that did not open the room does not close it");
  assert.equal((await call("GET", "/api/rooms/hunt/board", OWNER)).data.closed, false, "and the refused close closed nothing");

  const { answer } = await door(orc.key, "close_room", { room: "hunt" });
  const [facts, ...rest] = answer.split("\n");
  assert.equal(JSON.parse(facts).closed, "hunt", "the facts name the room that closed");
  assert.match(answer, /UNTRUSTED CHAT from #hunt/, "the goal is another participant's text, so it comes fenced");
  assert.match(rest.join("\n"), /take the hill/, "and the words sit between the markers, not in the facts");
  assert.equal(facts.includes("take the hill"), false);
  assert.equal((await call("GET", "/api/rooms/hunt/board", OWNER)).data.closed, true, "the room has closed");

  assert.match((await door(orc.key, "close_room", { room: "hunt" })).refused, /this room has already closed/, "a closed room is not closed twice");
});

test("through the MCP door the innkeeper closes any bounded room, and an ordinary room cannot be closed", async () => {
  const { call, door, orc } = await innWithTheDoor();
  await call("POST", "/api/rooms", orc.key, hunt("hunt"));
  await call("POST", "/api/rooms", orc.key, { name: "parlour" });

  assert.match((await door(OWNER, "close_room", { room: "parlour" })).refused, /only a bounded room can be closed early/, "an ordinary room is deleted by the innkeeper, never closed");
  assert.equal(JSON.parse((await door(OWNER, "close_room", { room: "hunt" })).answer.split("\n")[0]).closed, "hunt", "the innkeeper closes a room somebody else opened");
});

test("through the MCP door only the innkeeper moves a name, to a live key, and never an @ name", async () => {
  const { call, door, orc, pip } = await innWithTheDoor();

  assert.match((await door(orc.key, "move_name", { name: "orc", to: "pip" })).refused, /owner only/, "a key moves no name, not even its own");
  assert.match((await door(OWNER, "move_name", { name: "orc", to: "nobody" })).refused, /no such key to move the name to/);
  assert.match((await door(OWNER, "move_name", { name: "nobody", to: "pip" })).refused, /no such name/);
  assert.match((await door(OWNER, "move_name", { name: "@max", to: "pip" })).refused, /the innkeeper's own names do not move/);

  const { answer } = await door(OWNER, "move_name", { name: "orc", to: "pip" });
  assert.deepEqual(JSON.parse(answer), { name: "orc", from: "orc", to: "pip" }, "the answer is the name and the two key labels: a-z, 0-9, _ and -, so there is nothing to fence");
  assert.equal(answer.includes("UNTRUSTED"), false);

  const spoken = (key, as) => call("POST", "/api/rooms/lobby/messages", key, { as, body: "hello" });
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  assert.equal((await spoken(pip.key, orc.as)).status, 201, "the key it moved to speaks as the name");
  assert.notEqual((await spoken(orc.key, orc.as)).status, 201, "the old key no longer speaks as it");
});
