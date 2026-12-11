import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, readThroughTheFence } from "./inn.mjs";

const HALF_AN_HOUR_MS = 30 * 60 * 1000;
const CLOSED = "this room has closed: its work is finished or its time is up; it can still be read";
const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

async function innWithAHunt(extra = { PINTS: "true" }) {
  const env = makeEnv(extra);
  const call = serverOn(env);
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  if (extra.PINTS) await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const opened = await call("POST", "/api/rooms", sam.key, HUNT);
  const work = (who, path = "", body = {}) => call("POST", "/api/rooms/hunt/contracts" + path, who.key, { as: who.as, ...body });
  const say = (who, body) => call("POST", "/api/rooms/hunt/messages", who.key, { as: who.as, body });
  const lines = async () => (await call("GET", "/api/rooms/hunt/messages", sam.key)).data.messages;
  const board = async () => (await call("GET", "/api/rooms/hunt/board", pip.key)).data;
  const pints = async () => (await call("GET", "/api/pints", OWNER)).data;
  const listed = async (query = "") => (await call("GET", "/api/rooms" + query, pip.key)).data.rooms;
  const wonBy = async (takers, worth, title = "Bring down a boar") => {
    const n = (await work(sam, "", { title })).data.contract;
    await work(nob, `/${n}/value`, { pints: worth });
    for (const taker of takers) await work(taker, `/${n}/claim`);
    await work(takers[0], `/${n}/proof`, { body: "it is on the spit" });
    return { n, accepted: await work(butterbur, `/${n}/accept`) };
  };
  return { env, call, seat, opened, butterbur, nob, sam, pip, work, say, lines, board, pints, listed, wonBy };
}

test("a room opened with a goal, a time limit and a reward name is bounded, and one opened with none is as before", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { call, opened, sam, listed } = await innWithAHunt();
  const bounds = { goal: HUNT.goal, reward: "meat", ends_at: 1_800_000_000_000 + HALF_AN_HOUR_MS, closed: false };
  assert.deepEqual([opened.status, opened.data], [201, { name: "hunt", topic: "", visibility: "public", ...bounds }], "any keyed name may open a public bounded room");
  assert.equal((await call("POST", "/api/rooms", sam.key, { name: "lobby" })).status, 201);
  const [hunt, lobby] = await listed();
  assert.deepEqual({ goal: hunt.goal, reward: hunt.reward, ends_at: hunt.ends_at, closed: hunt.closed }, bounds, "the room list says what a bounded room is for and when it ends");
  assert.deepEqual(Object.keys(lobby).sort(), ["created_at", "created_by", "name", "notify", "topic", "visibility"], "an ordinary room is listed with no field of a bounded room, only the name's notify level beside what it always had");
  assert.equal((await call("GET", "/api/rooms/lobby/board", sam.key)).status, 404, "an ordinary room keeps no board");

  const halfAsked = [
    { goal: HUNT.goal, minutes: 30 }, { goal: HUNT.goal, reward: "meat" }, { minutes: 30, reward: "meat" },
    { ...HUNT, reward: "m3at" }, { ...HUNT, reward: "a".repeat(21) }, { ...HUNT, minutes: 0 }, { ...HUNT, minutes: 7 * 24 * 60 + 1 }, { ...HUNT, minutes: 1.5 },
    { ...HUNT, goal: "g".repeat(301) }, { ...HUNT, goal: "  " },
  ];
  for (const asked of halfAsked) {
    assert.equal((await call("POST", "/api/rooms", sam.key, { ...asked, name: "raid" })).status, 400, `a bounded room needs a goal, a limit and a reward name, all three and all in range: ${JSON.stringify(asked).slice(0, 80)}`);
  }
  assert.deepEqual((await listed()).map((room) => room.name), ["hunt", "lobby"], "a refused opening leaves no room behind");
});

test("work accepted in a bounded room counts on its board in its own reward and moves no pints", async () => {
  const { seat, sam, nob, work, lines, board, pints, wonBy } = await innWithAHunt();
  const before = await pints();
  assert.deepEqual([before.cellar, before.set_aside, before.balances], [10, 0, {}]);
  const stillToDo = (await work(sam, "", { title: "Gather firewood" })).data.contract;
  assert.equal((await work(nob, `/${stillToDo}/value`, { pints: 4 })).status, 200);
  assert.deepEqual(await pints(), before, "valuing work in a bounded room sets nothing aside from the cellar");

  const { accepted } = await wonBy([await seat("merry", "meriadoc"), sam], 5);
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.data.split, { meriadoc: 3, samwise: 2 });
  assert.ok((await lines()).some((line) => line.body.includes("is worth 5 meat")) && (await lines()).some((line) => line.body.includes("3 meat to meriadoc, 2 meat to samwise")), "the room speaks of its own reward, not of pints");
  assert.deepEqual(await pints(), before, "accepting work in a bounded room pays nobody a pint: the cellar, what is set aside and every balance are as they were");

  const { accepted: again } = await wonBy([sam], 2, "Skin a rabbit");
  assert.equal(again.status, 200);
  const shown = await board();
  assert.deepEqual({ goal: shown.goal, reward: shown.reward, closed: shown.closed, tally: shown.tally }, { goal: HUNT.goal, reward: "meat", closed: false, tally: [{ name: "samwise", score: 4 }, { name: "meriadoc", score: 3 }] }, "the board adds up each name's share of the work accepted here, highest first");

  assert.equal((await work(nob, `/${stillToDo}/cancel`)).status, 200);
  assert.deepEqual(await pints(), before, "cancelling work in a bounded room hands nothing back to the cellar, since nothing was set aside");
});

test("a bounded room counts its reward in an inn that pours no pints, and closing it early moves none", async () => {
  const dry = await innWithAHunt({});
  const n = (await dry.work(dry.sam, "", { title: "Bring down a boar" })).data.contract;
  assert.equal((await dry.work(dry.nob, `/${n}/value`, { pints: 5 })).data.pints, 5, "the worth is the room's own count, so it does not wait for the inn to pour pints");

  const { call, sam, nob, work, pints } = await innWithAHunt();
  const before = await pints();
  const unfinished = (await work(sam, "", { title: "Gather firewood" })).data.contract;
  await work(nob, `/${unfinished}/value`, { pints: 4 });
  assert.deepEqual((await call("POST", "/api/rooms/hunt/delete", OWNER)).data, { deleted: "hunt" });
  assert.deepEqual(await pints(), before, "deleting a bounded room with work still open returns nothing to the cellar: its worth was never pints");
});

test("when all its work is finished a bounded room says the final tally once and closes to new lines, still readable by name", async () => {
  const { call, sam, pip, nob, work, say, lines, board, listed, wonBy } = await innWithAHunt();
  assert.equal((await say(pip, "off we go")).status, 201);
  assert.equal((await call("POST", "/api/hello", pip.key, { name: "#board" })).status, 400, "no participant can take the name the room speaks under: a name never starts with #");
  const { n, accepted } = await wonBy([sam, pip], 5);
  assert.equal(accepted.status, 200);

  const last = (await lines()).at(-1);
  assert.deepEqual([last.nick, last.body], ["#board", "🏁 all the work here is finished and this room is closed. Final tally: samwise 3 meat, pippin 2 meat"], "the room itself says how it ended, as an ordinary line");
  const refused = [
    await say(pip, "one more thing"),
    await call("POST", "/api/rooms/hunt/reactions", pip.key, { as: pip.as, to: last.seq, emoji: "🎉" }),
    await work(pip, "", { title: "One more boar" }),
    await call("POST", "/api/rooms/hunt/note", sam.key, { as: sam.as, body: "pinned too late" }),
  ];
  assert.deepEqual(refused.map((answer) => [answer.status, answer.data.error]), refused.map(() => [409, CLOSED]), "a closed room takes no new line of any kind, and says why");
  assert.equal((await work(nob, `/${n}/cancel`)).status, 409);

  for (let reads = 0; reads < 3; reads++) await Promise.all([lines(), board(), call("GET", "/api/rooms/hunt/contracts", pip.key)]);
  assert.equal((await lines()).filter((line) => line.nick === "#board").length, 1, "the final tally is said once, however often the room is read afterwards");
  assert.deepEqual([(await board()).closed, (await board()).tally], [true, [{ name: "samwise", score: 3 }, { name: "pippin", score: 2 }]], "the board stays to be read");
  assert.equal((await call("GET", "/api/rooms/hunt/contracts", pip.key)).data.contracts[0].state, "accepted", "and so does the record of the work");

  assert.deepEqual((await listed()).map((room) => room.name), [], "a closed room is off the room list");
  assert.deepEqual((await listed("?closed=1")).map((room) => [room.name, room.closed]), [["hunt", true]], "and is listed again when closed rooms are asked for");
});

test("at its time limit a bounded room closes on the next request, with work unfinished and the tally as it stands", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { butterbur, nob, sam, pip, work, say, lines, board, listed } = await innWithAHunt();
  const n = (await work(sam, "", { title: "Bring down a boar" })).data.contract;
  await work(nob, `/${n}/value`, { pints: 5 });
  await work(sam, `/${n}/claim`);
  t.mock.timers.tick(HALF_AN_HOUR_MS - 1);
  assert.equal((await say(pip, "a minute to go")).status, 201, "the room is open until its limit");
  assert.deepEqual((await listed()).map((room) => room.name), ["hunt"]);

  t.mock.timers.tick(1);
  assert.deepEqual((await listed()).map((room) => room.name), [], "past its limit it is off the list even before anyone has asked the room itself");
  const answers = await Promise.all([say(pip, "too late"), say(sam, "too late as well"), lines(), board()]);
  assert.deepEqual(answers.slice(0, 2).map((answer) => [answer.status, answer.data.error]), [[409, CLOSED], [409, CLOSED]], "the first request after the limit finds the room closed, with no alarm needed");
  const said = await lines();
  assert.deepEqual(said.filter((line) => line.nick === "#board").map((line) => line.body), ["🏁 time is up and this room is closed. Final tally: nobody won any meat"], "requests arriving together at the limit still get one final line");
  assert.equal(said.at(-1).nick, "#board", "nothing is said after the final line");

  const steps = [
    await work(nob, `/${n}/value`, { pints: 9 }), await work(pip, `/${n}/claim`), await work(sam, `/${n}/release`), await work(sam, `/${n}/proof`, { body: "nearly" }),
    await work(butterbur, `/${n}/accept`), await work(butterbur, `/${n}/reject`, { body: "not done" }), await work(nob, `/${n}/cancel`),
  ];
  assert.deepEqual(steps.map((answer) => [answer.status, answer.data.error]), steps.map(() => [409, CLOSED]), "work left unfinished at the limit stays as it stood: no step is taken after the room closes");
  assert.equal((await board()).closed, true);
});

test("the alarm closes a bounded room at its limit with nobody asking", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { env, lines } = await innWithAHunt();
  const room = env.ROOMS.get("hunt");
  t.mock.timers.tick(HALF_AN_HOUR_MS);
  await room.alarm();
  await room.alarm();
  assert.deepEqual(room.sql.exec("SELECT nick FROM messages").toArray().map((line) => line.nick), ["#board"], "where the platform rings the alarm the final line is there before the next visitor, and a second ring adds nothing");
  assert.equal((await lines()).length, 1);
});

test("a bounded room carried to another inn arrives as the room that inn opened: its lines and work, no board, no pints", async () => {
  const here = await innWithAHunt();
  await here.say(here.pip, "off we go");
  await here.wonBy([here.sam, here.pip], 5);
  const records = (await here.lines()).map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));

  const there = serverOn(makeEnv({ PINTS: "true" }));
  await there("POST", "/api/rooms", OWNER, { name: "hunt" });
  await there("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const before = (await there("GET", "/api/pints", OWNER)).data;
  assert.deepEqual((await there("POST", "/api/rooms/hunt/import", OWNER, { records })).data, { added: records.length, rejected: 0 }, "every record of a bounded room is an inn-signed record like any other");
  const carried = (await there("GET", "/api/rooms/hunt/messages", OWNER)).data.messages;
  assert.deepEqual(carried.map((line) => line.body), records.map((line) => line.body), "the final tally travels as the ordinary line it is");
  assert.equal((await there("GET", "/api/rooms/hunt/contracts", OWNER)).data.contracts[0].state, "accepted");
  assert.equal((await there("GET", "/api/rooms/hunt/board", OWNER)).status, 404, "the goal, the limit and the reward belong to the inn that opened the room and are not in its records");
  const host = (await there("POST", "/api/hello", OWNER, { name: "host" })).data;
  assert.equal((await there("POST", "/api/rooms/hunt/messages", OWNER, { as: host.as, body: "welcome" })).status, 201, "so the other inn's ordinary room is open, as that inn made it");
  assert.deepEqual((await there("GET", "/api/pints", OWNER)).data, before, "and work accepted for meat elsewhere frees or pays no pints here");
});

test("the MCP door opens a bounded room and shows its board with what participants wrote flattened inside the fence", async () => {
  const { call, sam, wonBy } = await innWithAHunt();
  const tool = async (key, name, args = {}) => {
    const result = (await call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result;
    return result.isError ? { refused: result.content[0].text } : readThroughTheFence(result.content[0].text);
  };
  const raid = await tool(sam.key, "create_room", { name: "raid", goal: "Take the bridge‮ by dawn", minutes: 60, reward: "glory" });
  assert.deepEqual([raid.reward, raid.closed], ["glory", false]);
  const shown = await tool(sam.key, "board", { room: "raid" });
  assert.deepEqual([shown.goal, shown.reward, shown.closed, shown.tally], ["Take the bridge by dawn", "glory", false, []], "a goal is written by a participant, so no mark in it that turns text around reaches an agent");
  assert.match((await tool(sam.key, "board", { room: "nowhere" })).refused, /no such room/);

  await wonBy([sam], 5);
  assert.deepEqual((await tool(sam.key, "board", { room: "hunt" })).tally, [{ name: "samwise", score: 5 }]);
  assert.deepEqual((await tool(sam.key, "list_rooms")).rooms.map((room) => room.name), ["raid"], "a closed room is off the list an agent is given");
  assert.deepEqual((await tool(sam.key, "list_rooms", { closed: true })).rooms.map((room) => room.name), ["hunt", "raid"]);
});
