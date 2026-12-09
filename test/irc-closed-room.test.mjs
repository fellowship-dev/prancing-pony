import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, ircClient } from "./inn.mjs";

const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };
const HALF_AN_HOUR_MS = 30 * 60 * 1000;

async function innWithAHunt() {
  const env = makeEnv();
  const call = serverOn(env);
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  await call("POST", "/api/hello", key, { name: "samwise" });
  await call("POST", "/api/rooms", key, HUNT);
  const sasl = "AUTHENTICATE " + Buffer.from(`\0sam\0${key}`).toString("base64");
  const arrive = async (caps = "sasl server-time message-tags echo-message batch draft/chathistory") => {
    const client = ircClient(env);
    await client.type("CAP LS 302", "NICK samwise", "USER samwise 0 * :samwise", `CAP REQ :${caps}`, "AUTHENTICATE PLAIN", sasl, "CAP END");
    return client;
  };
  return { call, key, arrive };
}

const saysIn = (lines, text) => lines.filter((line) => / PRIVMSG #hunt :/.test(line) && line.includes(text));

test("after a bounded room closes early, an IRC client hears the closing line, is refused with words that say so, and still reads the history", async () => {
  const { call, key, arrive } = await innWithAHunt();
  const sam = await arrive();
  await sam.type("JOIN #hunt", "PRIVMSG #hunt :a boar, by the stream");
  assert.equal(saysIn(sam.heard, "a boar, by the stream").length, 1, "the room works while it is open");

  let mark = sam.heard.length;
  assert.equal((await call("POST", "/api/rooms/hunt/close", key)).status, 200);
  await sam.type("PING after");
  assert.equal(saysIn(sam.heardSince(mark), "this room is closed. Final tally").length, 1, "the closing line arrives where the client is");

  mark = sam.heard.length;
  await sam.type("PRIVMSG #hunt :after the horn");
  const refused = sam.heardSince(mark);
  assert.equal(refused.filter((line) => / NOTICE samwise :/.test(line) && /this room has closed/.test(line)).length, 1, "the refusal says the room has closed");
  assert.equal(saysIn(refused, "after the horn").length, 0, "and the line is not said");

  mark = sam.heard.length;
  await sam.type("CHATHISTORY LATEST #hunt * 50");
  const history = sam.heardSince(mark);
  assert.equal(saysIn(history, "a boar, by the stream").length, 1, "what was said is still there to read");
  assert.equal(saysIn(history, "this room is closed. Final tally").length, 1, "and so is the closing line");
  assert.equal(saysIn(history, "after the horn").length, 0);

  const late = await arrive("sasl");
  await late.type("JOIN #hunt");
  assert.ok(late.heard.some((line) => / 366 samwise #hunt /.test(line)), "a closed room can still be joined to read");
  assert.equal(saysIn(late.heard, "a boar, by the stream").length, 1, "its record is replayed on arrival");
  assert.ok(!late.heard.some((line) => / 403 /.test(line)));
});

test("when a bounded room's time is up, an IRC client is refused the same way and reads what was said", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { arrive } = await innWithAHunt();
  const sam = await arrive();
  await sam.type("JOIN #hunt", "PRIVMSG #hunt :a boar, by the stream");

  t.mock.timers.tick(HALF_AN_HOUR_MS + 1);
  const mark = sam.heard.length;
  await sam.type("PRIVMSG #hunt :too late");
  const refused = sam.heardSince(mark);
  assert.equal(refused.filter((line) => / NOTICE samwise :/.test(line) && /this room has closed/.test(line)).length, 1);
  assert.equal(saysIn(refused, "too late").length, 0);

  await sam.type("CHATHISTORY LATEST #hunt * 50");
  const history = sam.heardSince(mark);
  assert.equal(saysIn(history, "a boar, by the stream").length, 1);
  assert.equal(saysIn(history, "too late").length, 0);
});
