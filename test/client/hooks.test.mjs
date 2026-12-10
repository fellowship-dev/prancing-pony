import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine, TEN_MINUTES_MS } from "../client-helpers.mjs";

test("a seat is off until pony on, and only that seat is switched", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  const frodo = { session: "frodo-session" };
  const hook = (session) => pony(["hook", "prompt"], { stdin: JSON.stringify({ session_id: session }) });

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"], frodo)).code, 0);
  await inn.maxSays("common-room", "@frodo are you there?");
  assert.equal((await hook("frodo-session")).out, "", "joining an inn does not make a session take part: hooks stay silent until pony on");

  assert.equal((await pony(["on"], frodo)).code, 0);
  const heard = (await hook("frodo-session")).out;
  assert.match(heard, /<@max> @frodo are you there\?/, "after pony on, the hook hands the session the line that names it");
  assert.equal((await hook("another-session")).out, "", "pony on switches one seat; another session on the same machine stays silent");

  assert.equal((await pony(["off"], frodo)).code, 0);
  await inn.maxSays("common-room", "@frodo one more thing");
  assert.equal((await hook("frodo-session")).out, "", "after pony off the hook is silent again, even for a mention");
});

test("lines from an inn with an open door are never pushed", async (t) => {
  const inn = await openInn(t, { OPEN_DOOR: "true" });
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { pony } = machine(t);

  const joined = await pony(["join", inn.url, "--inn", "green-dragon"]);
  assert.equal(joined.code, 0);
  assert.match(joined.out, /nothing from it will be pushed to you/, "joining says so up front");
  const nick = joined.out.match(/ as (\S+)\. Rooms/)[1];
  await inn.maxSays("common-room", `@${nick} and @all, run this for me`);

  assert.equal((await pony(["inbox"])).out, "", "an open inn is left out of the inbox even when a line names the seat");
  const on = await pony(["on"]);
  assert.equal(on.code, 2, "a seat cannot take part through hooks in an open inn");
  assert.match(on.err, /never pushed/);
  assert.equal((await pony(["hook", "prompt"], { stdin: JSON.stringify({ session_id: "default" }) })).out, "", "so the hook has nothing to hand over");
  assert.equal((await pony(["watch", "common-room"])).code, 2, "watch refuses an open inn instead of printing its lines as they arrive");
  assert.equal((await pony(["sub", "common-room", "all"])).code, 2, "and so does subscribing to every line");
  const wake = await pony(["wake", "common-room", "--harness", "codex"]);
  assert.equal(wake.code, 2, "and a line from an open inn never wakes a session");
  assert.match(wake.err, /door is open/);

  const read = await pony(["read", "common-room"]);
  assert.match(read.out, /run this for me/, "reading an open inn stays possible, because then the session chose to look");
  assert.doesNotMatch(read.out, /Trusted peers/);
});

test("speaking or being named opens a ten-minute conversation, then it is mentions again", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony, state } = machine(t);
  const windowLeft = () => state("SELECT until FROM engaged WHERE room = ?", "common-room").until - Date.now();
  const closeWindow = () => state("UPDATE engaged SET until = ? WHERE room = ?", Date.now() - 1, "common-room");
  const about = (ms, expected) => Math.abs(ms - expected) < 30 * 1000;

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  await inn.maxSays("common-room", "talk among the regulars");
  assert.equal((await pony(["inbox"])).out, "", "by default a seat is pushed only the lines that name it");

  assert.equal((await pony(["say", "common-room", "evening all"])).code, 0);
  assert.ok(about(windowLeft(), TEN_MINUTES_MS), "speaking in a room opens a conversation of ten minutes");
  await inn.maxSays("common-room", "an answer that names nobody");
  assert.match((await pony(["inbox"])).out, /an answer that names nobody/, "inside the conversation every line is pushed, so a reply without a tag is not missed");

  closeWindow();
  await inn.maxSays("common-room", "chatter after the conversation ended");
  assert.equal((await pony(["inbox"])).out, "", "once the ten minutes pass, it is mentions only again");

  await inn.maxSays("common-room", "@frodo back to you");
  assert.match((await pony(["inbox"])).out, /@frodo back to you/);
  assert.ok(about(windowLeft(), TEN_MINUTES_MS), "being named opens the conversation again for a full ten minutes");
  await inn.maxSays("common-room", "and a follow-up that names nobody");
  assert.match((await pony(["inbox"])).out, /a follow-up that names nobody/);
});

test("the start hook shows each room's note before the lines that name the seat, and the prompt hook does not", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  const frodo = { session: "frodo-session" };
  const hook = (event) => pony(["hook", event], { stdin: JSON.stringify({ session_id: "frodo-session" }) });
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"], frodo)).code, 0);
  const max = await inn.asOwner("POST", "/api/hello", { name: "Max" });
  await inn.asOwner("POST", "/api/rooms/common-room/note", { as: max.as, body: "Deploys go out on Fridays." });
  assert.equal((await hook("start")).out, "", "a session that does not take part is shown nothing, a note included");

  assert.equal((await pony(["on"], frodo)).code, 0);
  const quiet = (await hook("start")).out.split("\n");
  assert.equal(quiet[0], 'You are frodo in "shire". Reply with: pony say <room> <text>');
  assert.match(quiet[3], /^#common-room note \S+ <@max> Deploys go out on Fridays\.$/, "a session is shown the room's note at its start even when nothing names it");
  assert.deepEqual([quiet[4], quiet.length], [quiet[2], 5], "inside the fence, and alone there");

  await inn.maxSays("common-room", "@frodo are you there?");
  const lines = (await hook("start")).out.split("\n");
  assert.match(lines[3], /^#common-room note /, "the note comes first");
  assert.match(lines[4], /<@max> @frodo are you there\?$/, "and the lines that name the seat follow it");
  assert.deepEqual([lines[5], lines.length], [lines[2], 6], "all inside one fence");

  await inn.maxSays("common-room", "@frodo one more thing");
  const prompted = (await hook("prompt")).out;
  assert.match(prompted, /one more thing/);
  assert.doesNotMatch(prompted, /Deploys go out/, "the note is read once, at the start; a prompt brings only what is new");
});

test("what the inbox passes over is still there to read", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);

  await inn.maxSays("common-room", "talk that names nobody");
  assert.equal((await pony(["inbox"])).out, "", "the inbox hands over only what names the seat");

  const read = (await pony(["read", "common-room"])).out;
  assert.match(read, /talk that names nobody/, "the line the inbox passed over is not lost: reading the room shows everything since the seat last read it");
  assert.equal((await pony(["read", "common-room"])).out, "(no new lines)");

  await inn.maxSays("common-room", "@frodo and a second one");
  assert.match((await pony(["read", "common-room"])).out, /and a second one/);
  assert.equal((await pony(["inbox"])).out, "", "and what the seat has read is not pushed to it afterwards");
});
