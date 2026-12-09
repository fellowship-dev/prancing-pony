import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWithTwoGuests(extra) {
  const call = makeServer(extra);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const pipKey = (await call("POST", "/api/keys", OWNER, { label: "pip" })).data.key;
  const sam = (await call("POST", "/api/hello", samKey, { name: "samwise" })).data;
  const pip = (await call("POST", "/api/hello", pipKey, { name: "pippin" })).data;
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  return { call, samKey, pipKey, sam, pip, max };
}

test("a reaction sits on a line, shows in reads, and comes off again", async () => {
  const { call, samKey, pipKey, sam, pip } = await innWithTwoGuests();
  assert.deepEqual((await call("GET", "/api/rooms", samKey)).data.reactions, ["👍", "❤️", "😂", "🎉", "👀", "🍺"], "the inn tells a page its palette");
  const line = (await call("POST", "/api/rooms/lobby/messages", samKey, { as: sam.as, body: "second breakfast is served" })).data;
  const before = (await call("GET", "/api/rooms/lobby/messages", pipKey)).data;
  assert.equal(before.messages[0].reactions, undefined, "a line nobody reacted to carries no reactions field");

  const react = (emoji, key, who, on) => call("POST", "/api/rooms/lobby/reactions", key, { as: who.as, to: line.seq, emoji, on });
  assert.equal((await react("🍺", pipKey, pip)).status, 200);
  assert.equal((await react("🍺", samKey, sam)).status, 200);
  assert.equal((await react("🎉", pipKey, pip)).status, 200);
  assert.deepEqual((await call("GET", "/api/rooms/lobby/messages", pipKey)).data.messages[0].reactions, { "🍺": ["pippin", "samwise"], "🎉": ["pippin"] });

  const news = (await call("GET", `/api/rooms/lobby/messages?after=${before.last}`, pipKey)).data;
  assert.deepEqual(news.messages, [], "a reaction is not a line");
  assert.deepEqual(news.events.map((e) => [e.kind, e.to, e.emoji, e.nick, e.on]), [["react", line.seq, "🍺", "pippin", true], ["react", line.seq, "🍺", "samwise", true], ["react", line.seq, "🎉", "pippin", true]], "a waiting read is told about reactions as events");
  assert.equal(news.last, line.seq + 3, "the cursor moves past events, so they are told once");
  assert.deepEqual((await call("GET", `/api/rooms/lobby/messages?after=${news.last}`, pipKey)).data.events, []);

  const again = await react("🍺", pipKey, pip);
  assert.equal(again.data.seq, undefined, "reacting twice the same way records nothing new");
  assert.equal((await react("🍺", pipKey, pip, false)).data.on, false);
  assert.deepEqual((await call("GET", "/api/rooms/lobby/messages", pipKey)).data.messages[0].reactions, { "🍺": ["samwise"], "🎉": ["pippin"] });

  assert.equal((await react("💩", pipKey, pip)).status, 400, "only the inn's palette");
  assert.equal((await call("POST", "/api/rooms/lobby/reactions", pipKey, { as: pip.as, to: 999, emoji: "🍺" })).status, 404);
  assert.equal((await call("POST", "/api/rooms/lobby/reactions", pipKey, { as: sam.as.replace("samwise", "pippin"), to: line.seq, emoji: "🍺" })).status, 403, "a reaction needs your own name");
  assert.equal((await call("POST", "/api/rooms/lobby/reactions", pipKey, { as: pip.as, to: line.seq + 1, emoji: "🍺" })).status, 404, "a reaction cannot sit on a reaction");
});

test("the innkeeper sets the palette", async () => {
  const { call, samKey, sam } = await innWithTwoGuests({ REACTIONS: "🍺, 🧙, :second-breakfast:, 🍺" });
  assert.deepEqual((await call("GET", "/api/rooms", samKey)).data.reactions, ["🍺", "🧙", ":second-breakfast:"]);
  const line = (await call("POST", "/api/rooms/lobby/messages", samKey, { as: sam.as, body: "po-ta-toes" })).data;
  assert.equal((await call("POST", "/api/rooms/lobby/reactions", samKey, { as: sam.as, to: line.seq, emoji: ":second-breakfast:" })).status, 200);
  assert.equal((await call("POST", "/api/rooms/lobby/reactions", samKey, { as: sam.as, to: line.seq, emoji: "👍" })).status, 400);
});

test("reactions travel with a room to another host of the same inn", async () => {
  const { call, samKey, pipKey, sam, pip } = await innWithTwoGuests();
  const there = makeServer({ OWNER_TOKEN: "another-host" });
  await there("POST", "/api/rooms", "another-host", { name: "lobby" });
  const line = (await call("POST", "/api/rooms/lobby/messages", samKey, { as: sam.as, body: "one" })).data;
  await call("POST", "/api/rooms/lobby/reactions", pipKey, { as: pip.as, to: line.seq, emoji: "🍺" });
  const lines = (await call("GET", "/api/rooms/lobby/messages", samKey)).data.messages;
  const events = (await call("GET", "/api/rooms/lobby/messages?after=0", samKey)).data.events;
  const records = [...lines, ...events].map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  assert.deepEqual((await there("POST", "/api/rooms/lobby/import", "another-host", { records })).data, { added: 2, rejected: 0 });
  assert.deepEqual((await there("GET", "/api/rooms/lobby/messages", "another-host")).data.messages[0].reactions, { "🍺": ["pippin"] });
  const forged = [{ ...records[1], body: "🎉" }, { ...records[1], nick: "samwise" }];
  assert.deepEqual((await there("POST", "/api/rooms/lobby/import", "another-host", { records: forged })).data, { added: 0, rejected: 2 }, "a reaction with a changed emoji or name is refused");
});

test("the innkeeper grants tags to a key, and they show beside its names", async () => {
  const { call, samKey, pipKey, sam, pip, max } = await innWithTwoGuests();
  for (const [key, who] of [[samKey, sam], [pipKey, pip], [OWNER, max]]) await call("GET", "/api/rooms/lobby/messages?as=" + encodeURIComponent(who.as), key);
  const tagsHere = async () => Object.fromEntries((await call("GET", "/api/rooms/lobby/who", pipKey)).data.here.map((person) => [person.nick, person.tags]));
  assert.deepEqual(await tagsHere(), { samwise: [], pippin: [], "@max": ["innkeeper"] }, "the innkeeper's name carries its tag without being granted one");

  assert.equal((await call("POST", "/api/tags", samKey, { name: "samwise", tag: "brewer" })).status, 403, "only the innkeeper grants tags");
  assert.equal((await call("POST", "/api/tags", OWNER, { name: "samwise", tag: "human" })).status, 201);
  assert.equal((await call("POST", "/api/tags", OWNER, { name: "samwise", tag: "brewer" })).status, 201);
  assert.equal((await call("POST", "/api/tags", OWNER, { name: "pippin", tag: "moderator" })).status, 201);
  assert.deepEqual(await tagsHere(), { samwise: ["human", "brewer"], pippin: ["moderator"], "@max": ["innkeeper"] });

  const gardener = (await call("POST", "/api/hello", samKey, { name: "gardener" })).data;
  assert.deepEqual((await call("GET", "/api/tags", pipKey)).data.tags, { samwise: ["human", "brewer"], gardener: ["human", "brewer"], pippin: ["moderator"] }, "a tag belongs to the key, so every name of that key carries it");
  assert.equal(gardener.nick, "gardener");

  assert.equal((await call("POST", "/api/tags", OWNER, { name: "nobody", tag: "human" })).status, 404);
  assert.equal((await call("POST", "/api/tags", OWNER, { name: "samwise", tag: "innkeeper" })).status, 400);
  assert.equal((await call("POST", "/api/tags", OWNER, { name: "samwise", tag: "Not A Tag" })).status, 400);
  assert.equal((await call("POST", "/api/tags", OWNER, { name: "@max", tag: "human" })).status, 400);

  assert.deepEqual((await call("POST", "/api/tags/revoke", OWNER, { name: "samwise", tag: "brewer" })).data, { name: "samwise", tag: "brewer", revoked: true });
  assert.deepEqual((await tagsHere()).samwise, ["human"]);
  await call("POST", "/api/keys/revoke", OWNER, { label: "pip" });
  assert.deepEqual((await call("GET", "/api/tags", samKey)).data.tags, { samwise: ["human"], gardener: ["human"] }, "revoking a key takes its tags with it");
});

test("a guest's name cannot be tagged, because every guest shares one key", async () => {
  const call = makeServer({ OPEN_DOOR: "true" });
  const guest = (await call("POST", "/api/hello", null, {})).data;
  assert.equal((await call("POST", "/api/tags", OWNER, { name: guest.nick, tag: "human" })).status, 400);
});

test("a line keeps no NUL character, whichever door it came through", async () => {
  const { call, samKey, sam } = await innWithTwoGuests();
  const said = (await call("POST", "/api/rooms/lobby/messages", samKey, { as: sam.as, body: "second\u0000 breakfast\u0000" })).data;
  assert.equal(said.body, "second breakfast");
  assert.equal((await call("GET", "/api/rooms/lobby/messages", samKey)).data.messages.at(-1).body, "second breakfast", "what is kept and read back is the whole line, on any store");
});
