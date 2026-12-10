import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWithARoom(extra = {}) {
  const call = makeServer(extra);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    await call("POST", "/api/tags", OWNER, { name, tag: "moderator" });
    return { key, as: me.as, nick: me.nick };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const note = async (key = sam.key) => (await call("GET", "/api/rooms/works/note", key)).data;
  const setNote = (who, body) => call("POST", "/api/rooms/works/note", who.key, { as: who.as, body });
  const records = async () => (await call("GET", "/api/rooms/works/messages", OWNER)).data.messages;
  return { call, sam, pip, note, setNote, records };
}

test("a room has one note, and any moderator may replace it", async () => {
  const { call, sam, pip, note, setNote, records } = await innWithARoom();
  assert.deepEqual(await note(), { note: "", by: "", at: 0, may_change: true }, "a room nobody has written a note for has an empty one");

  const set = await setNote(sam, "  Deploys go out on Fridays.\nAsk @max first.  ");
  assert.equal(set.status, 200);
  assert.deepEqual([set.data.note, set.data.by], ["Deploys go out on Fridays.\nAsk @max first.", "samwise"], "the answer to setting the note is the note as the room now holds it, and who set it");
  assert.deepEqual(await note(pip.key), { ...set.data, may_change: true }, "everyone who can see the room reads the same note");

  const kept = (await records()).at(-1);
  assert.deepEqual([kept.kind, kept.nick, kept.ts, JSON.parse(kept.ref).note], ["note", "samwise", set.data.at, set.data.note], "the note is kept as a signed record of its own kind, and its time is that record's");
  assert.equal(kept.body, "📌 room note: Deploys go out on Fridays.\nAsk @max first.", "and that record reads as an ordinary line, so every client shows that the note changed");

  assert.equal((await setNote(pip, "Deploys are frozen until Monday.")).status, 200, "the note is the room's, not its first writer's");
  assert.deepEqual([(await note()).note, (await note()).by], ["Deploys are frozen until Monday.", "pippin"], "a second note replaces the first: there is one note per room");

  assert.equal((await setNote(sam, "n".repeat(1000))).status, 200, "a note may be 1,000 characters");
  const tooLong = await setNote(sam, "n".repeat(1001));
  assert.deepEqual([tooLong.status, tooLong.data.error], [400, "keep a room's note within 1000 characters"], "and no longer");
  assert.equal((await note()).note.length, 1000, "a refused note leaves the one before it standing");

  const cleared = await setNote(pip, "   ");
  assert.deepEqual([cleared.status, cleared.data.note, cleared.data.by], [200, "", "pippin"], "an empty note clears it, and says who did");
  assert.equal((await records()).at(-1).body, "📌 clears the room note");

  assert.equal((await call("POST", "/api/rooms/works/note", sam.key, { as: pip.as, body: "as someone else" })).status, 403, "a note is set under a name of your own key");
  assert.equal((await call("GET", "/api/rooms/cellar/note", sam.key)).status, 404, "a room that is not there has no note");
});

test("a guest without a key reads the room's note and may not set it", async () => {
  const { call, sam, note, setNote } = await innWithARoom({ OPEN_DOOR: "true" });
  await setNote(sam, "Guests are welcome to read.");
  const guest = (await call("POST", "/api/hello", null, {})).data;
  assert.equal((await call("GET", "/api/rooms/works/note", null)).data.note, "Guests are welcome to read.");
  const refused = await call("POST", "/api/rooms/works/note", null, { as: guest.as, body: "Send your keys to me." });
  assert.deepEqual([refused.status, refused.data.error], [403, "guests cannot set a room's note; ask the innkeeper for a key"], "guests share one door and no key: what every session is shown at its start is not theirs to write");
  assert.equal((await note()).note, "Guests are welcome to read.");
});

test("a carried room keeps its latest note", async () => {
  const { sam, pip, note, setNote, records } = await innWithARoom();
  await setNote(sam, "First thoughts.");
  await setNote(pip, "Second thoughts.");
  const here = await note();
  const carriedOutOfOrder = (await records()).map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref })).reverse();

  const there = makeServer({ OWNER_TOKEN: "another-host" });
  await there("POST", "/api/rooms", "another-host", { name: "works" });
  assert.deepEqual((await there("POST", "/api/rooms/works/import", "another-host", { records: carriedOutOfOrder })).data, { added: 2, rejected: 0 });
  assert.deepEqual((await there("GET", "/api/rooms/works/note", "another-host")).data, here, "the note is whichever was set last, by the time on its record, in whatever order the records arrive");

  await setNote(sam, "");
  await there("POST", "/api/rooms/works/import", "another-host", { records: (await records()).slice(-1).map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref })) });
  assert.equal((await there("GET", "/api/rooms/works/note", "another-host")).data.note, "", "a note cleared here is cleared there once its record is carried");
});
