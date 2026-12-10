import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { main } from "../bin/slack-import.mjs";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

const EXPORT = fileURLToPath(new URL("./slack-export", import.meta.url));
const INN = "https://pony.test";

function anInn(settings = { IMPORT: "true" }) {
  const env = makeEnv(settings);
  const said = [];
  const world = (more = {}) => ({
    env: { PONY_OWNER_TOKEN: OWNER, ...more },
    fetch: (address, options) => worker.fetch(new Request(address, { ...options, headers: { ...options.headers, "cf-connecting-ip": "203.0.113.7" } }), env),
    print: (text) => said.push(text),
    complain: (text) => said.push("! " + text),
  });
  const call = serverOn(env);
  const bodies = async (room) => (await call("GET", `/api/rooms/${room}/messages`, OWNER)).data.messages;
  return { env, said, world, call, bodies };
}

function zipOf(folder) {
  const locals = [];
  const central = [];
  let offset = 0;
  const walk = (dir, prefix) => readdirSync(dir).sort().flatMap((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name), `${prefix}${name}/`) : [[`${prefix}${name}`, readFileSync(join(dir, name))]]));
  for (const [name, bytes] of walk(folder, "")) {
    const packed = deflateRawSync(bytes);
    const title = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(title.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(bytes.length, 24);
    entry.writeUInt16LE(title.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, title, packed);
    central.push(entry, title);
    offset += 30 + title.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test("a dry run says which rooms, names and lines an export brings, and what it leaves out, and sends nothing", async () => {
  const { said, world, call } = anInn();
  assert.equal(await main([EXPORT, "--dry-run"], world({ PONY_OWNER_TOKEN: "" })), 0);
  const told = said.join("\n");
  for (const expected of ["#general: 7 lines", "#random: 1 line\n", "#dev-ops (from dev_ops): 2 lines", "#council-secret, private: 2 lines", "#chat-ana-ben (from D01), private: 2 lines", "left out: 2 joins and leaves", "left out: 1 topic, purpose and name changes", "left out: 1 reactions with no match here (:shipit-pony:)", "left out: 1 file contents"]) {
    assert.ok(told.includes(expected), `the dry run says "${expected}":\n${told}`);
  }
  assert.match(told, /names: .*ana.*dora \(deactivated in Slack\).*deploybot \(bot\)/);
  assert.deepEqual((await call("GET", "/api/rooms", OWNER)).data.rooms, []);
});

test("an export comes in as rooms of signed lines under each person's name, with threads, reactions and mentions", async () => {
  const { said, world, call, bodies } = anInn();
  assert.equal(await main([EXPORT, INN], world()), 0, said.join("\n"));
  const general = await bodies("general");
  assert.deepEqual(general.map((line) => [line.nick, line.body]), [
    ["ana", "Hello @all, we meet at noon"],
    ["cleo-vale", "Who will take the release, @ana?"],
    ["ana", "I will"],
    ["ben", "Not without me, @ana (edited)"],
    ["dora", "The plan is in the route doc (https://plans.example/route) & nowhere else"],
    ["ben", "the diagram\n📎 diagram.png (the file stayed in Slack)"],
    ["cleo-vale", "See #random for the lunch order"],
  ]);
  assert.equal(general[0].ts, 1709290001000, "a line keeps the time it was said in Slack");
  assert.ok(general.every((line) => line.imported === "slack"));
  assert.deepEqual([general[2].re, general[3].re], [general[1].seq, general[1].seq], "a thread's replies answer its first line");
  assert.deepEqual(general[0].reactions, { "👍": ["ben", "cleo-vale"] });
  assert.deepEqual(general[3].reactions, { "❤️": ["ana"] });
  assert.deepEqual((await bodies("dev-ops")).map((line) => [line.nick, line.kind]), [["deploybot", "hook"], ["release-notes", "hook"]], "a bot's lines keep the bot's name and are marked as a machine's, as a hook's are");
  assert.ok(general.every((line) => line.kind === undefined), "a person's lines are plain lines");

  const rooms = Object.fromEntries((await call("GET", "/api/rooms", OWNER)).data.rooms.map((room) => [room.name, room.visibility]));
  assert.deepEqual(rooms, { general: "public", random: "public", "dev-ops": "public", "council-secret": "private", "chat-ana-ben": "private" });
  const told = said.join("\n");
  assert.match(told, /14 lines brought in\./);
  assert.match(told, /ana \(Ana Ruiz\): curl -X POST https:\/\/pony\.test\/api\/invites .*"name":"ana"/);
  assert.match(told, /Kept for nobody until you invite someone to them: .*dora/);
  assert.ok(!told.includes(OWNER), "the token is never printed");

  said.length = 0;
  assert.equal(await main([EXPORT, INN], world()), 0);
  assert.match(said.join("\n"), /0 lines brought in\./, "running it again adds nothing");
  assert.equal((await bodies("general")).length, 7);
});

test("each person redeems an invitation to their own name and sees the private rooms they were in", async () => {
  const { said, world, call } = anInn();
  const strangerKey = (await call("POST", "/api/keys", OWNER, { label: "eli" })).data.key;
  assert.equal(await main([EXPORT, INN, "--invite"], world()), 0, said.join("\n"));
  assert.equal((await call("POST", "/api/hello", strangerKey, { name: "ana" })).status, 409, "a stranger's key does not take ana's name");
  const link = said.join("\n").match(/ {2}ana \(Ana Ruiz\): (\S+)/)[1];
  const redeemed = await call("POST", "/api/invites/redeem", null, { code: link.split("/join/")[1] });
  assert.equal(redeemed.data.nick, "ana");
  const seen = (await call("GET", "/api/rooms", redeemed.data.key)).data.rooms.map((room) => room.name).sort();
  assert.deepEqual(seen, ["chat-ana-ben", "council-secret", "dev-ops", "general", "random"]);
});

test("--only, --since and a map choose what comes in and under which names", async () => {
  const { said, world, bodies, call } = anInn();
  const map = join(mkdtempSync(join(tmpdir(), "slack-map-")), "map.json");
  writeFileSync(map, JSON.stringify({ people: { ben: "benji" }, rooms: { general: "lobby" } }));
  assert.equal(await main([EXPORT, INN, "--only", "general", "--since", "2024-03-02", "--map", map], world()), 0, said.join("\n"));
  assert.deepEqual((await call("GET", "/api/rooms", OWNER)).data.rooms.map((room) => room.name), ["lobby"]);
  assert.deepEqual((await bodies("lobby")).map((line) => line.nick), ["benji", "cleo-vale"]);
});

test("a zipped export reads as the folder does", async () => {
  const { said, world } = anInn();
  const zip = join(mkdtempSync(join(tmpdir(), "slack-zip-")), "export.zip");
  writeFileSync(zip, zipOf(EXPORT));
  assert.equal(await main([EXPORT, "--dry-run"], world()), 0);
  const fromFolder = said.splice(0);
  assert.equal(await main([zip, "--dry-run"], world()), 0);
  assert.deepEqual(said, fromFolder);
});

test("the token comes from the environment or a file, never the command line", async () => {
  const { said, world } = anInn();
  assert.equal(await main([EXPORT, INN], world({ PONY_OWNER_TOKEN: "" })), 2);
  assert.match(said.join("\n"), /PONY_OWNER_TOKEN/);
  const file = join(mkdtempSync(join(tmpdir(), "slack-token-")), "token");
  writeFileSync(file, OWNER + "\n");
  said.length = 0;
  assert.equal(await main([EXPORT, INN], world({ PONY_OWNER_TOKEN: "", PONY_OWNER_TOKEN_FILE: file })), 0, said.join("\n"));
  assert.equal(await main([EXPORT, INN, "--token", OWNER], world()), 2, "there is no flag for the token");
});

test("an inn that takes no old lines refuses, and the script says so", async () => {
  const { said, world } = anInn({});
  assert.equal(await main([EXPORT, INN], world()), 2);
  assert.match(said.join("\n"), /IMPORT/);
});
