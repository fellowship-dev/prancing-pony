import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FORMAT, main } from "../bin/export.mjs";
import { OWNER, makeEnv, serverOn, settle, worker } from "./inn.mjs";

const INN = "https://pony.test";
const ELSEWHERE = "https://elsewhere.test";
const ANOTHER_INN_KEY = "22".repeat(32);
const BOUNDED = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };
const SUBSCRIPTION = { endpoint: "https://fcm.googleapis.com/fcm/send/sams-phone", keys: { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"), auth: Buffer.alloc(16, 2).toString("base64url") } };
const SAID_IN_HASTE = "said in haste, and hidden";
const BEHIND_THE_STABLE = "meet me behind the stable";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const aNewFolder = () => join(mkdtempSync(join(tmpdir(), "pony-export-")), "taken");

function worldOf(inns, said, more = {}) {
  return {
    env: { PONY_OWNER_TOKEN: OWNER, ...more },
    fetch: (address, options) => worker.fetch(new Request(address, { ...options, headers: { ...options.headers, "cf-connecting-ip": "203.0.113.7" } }), inns[new URL(address).origin]),
    print: (text) => said.push(text),
    complain: (text) => said.push("! " + text),
  };
}

async function anInnMidEvening() {
  const env = makeEnv({ PINTS: "true", HOOKS: "true", ROOM_INVITES: "true" });
  const call = serverOn(env);
  const made = async (method, path, key, body) => {
    const answer = await call(method, path, key, body);
    await settle();
    assert.ok(answer.status < 300, `setting the inn up, ${method} ${path} was answered ${answer.status}: ${JSON.stringify(answer.data)}`);
    return answer.data;
  };
  const seat = async (label, name) => {
    const { key } = await made("POST", "/api/keys", OWNER, { label, rooms: ["vault"] });
    return { key, ...(await made("POST", "/api/hello", key, { name })) };
  };
  const max = { key: OWNER, ...(await made("POST", "/api/hello", OWNER, { name: "max" })) };
  await made("POST", "/api/rooms", OWNER, { name: "stable", topic: "ponies and hay" });
  await made("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" });
  const sam = await seat("sam", "samwise");
  const nob = await seat("nob", "nob");
  const pip = await seat("pip", "pippin");
  await made("POST", "/api/tags", OWNER, { name: "nob", tag: "moderator" });
  await made("POST", "/api/display", sam.key, { as: sam.as, display: "Sam of the Shire" });
  await made("POST", "/api/rooms", sam.key, { name: "hunt", ...BOUNDED });
  const says = async (who, room, body, more = {}) => made("POST", `/api/rooms/${room}/messages`, who.key, { as: who.as, body, ...more });
  await says(max, "stable", "welcome to the stable");
  const served = await says(sam, "stable", "second breakfast is served");
  await says(nob, "stable", "I will have two", { re: served.seq });
  const haste = await says(sam, "stable", SAID_IN_HASTE);
  await made("POST", `/api/rooms/stable/messages/${haste.seq}/hide`, sam.key, { as: sam.as });
  await made("POST", "/api/rooms/stable/reactions", nob.key, { as: nob.as, to: served.seq, emoji: "👍" });
  await made("POST", "/api/rooms/stable/reactions", pip.key, { as: pip.as, to: served.seq, emoji: "🎉" });
  await made("POST", "/api/rooms/stable/reactions", pip.key, { as: pip.as, to: served.seq, emoji: "🎉", on: false });
  await made("POST", "/api/rooms/stable/note", nob.key, { as: nob.as, body: "Ponies are fed at six" });
  await says(nob, "vault", "the silver is counted");
  await says(sam, "hunt", "two rabbits so far");
  await made("POST", "/api/rooms", OWNER, { name: "race", ...BOUNDED });
  await says(max, "race", "they are off");
  await made("POST", "/api/rooms/race/close", OWNER, {});
  await made("POST", "/api/rooms", OWNER, { name: "attic", topic: "old saddles" });
  await made("POST", "/api/rooms/attic/taking", OWNER, { one_taker: true, claim_minutes: 30 });
  await says(max, "attic", "the saddles are up here");
  await made("POST", "/api/rooms/attic/archive", OWNER, { as: max.as });
  await made("POST", "/api/pints/brew", OWNER, { pints: 20 });
  const { contract } = await made("POST", "/api/rooms/stable/contracts", OWNER, { as: max.as, title: "Mend the stable door" });
  await made("POST", `/api/rooms/stable/contracts/${contract}/value`, OWNER, { as: max.as, pints: 2 });
  await made("POST", `/api/rooms/stable/contracts/${contract}/claim`, sam.key, { as: sam.as });
  await made("POST", `/api/rooms/stable/contracts/${contract}/proof`, sam.key, { as: sam.as, body: "new hinges" });
  await made("POST", `/api/rooms/stable/contracts/${contract}/accept`, OWNER, { as: max.as });
  await made("POST", "/api/dm/setting", nob.key, { as: nob.as, dms: "open" });
  const dm = (await made("POST", "/api/dm", sam.key, { as: sam.as, to: "nob" })).room;
  await says(sam, dm, BEHIND_THE_STABLE);
  const invitation = (await made("POST", "/api/invites", OWNER, { uses: 5 })).code;
  const toTheHunt = (await made("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).code;
  const orc = await made("POST", "/api/invites/redeem", null, { code: toTheHunt });
  await made("POST", "/api/push/subscribe", sam.key, { as: sam.as, subscription: SUBSCRIPTION });
  const hook = new URL((await made("POST", "/api/rooms/stable/hooks", OWNER, { name: "ci" })).url).pathname;
  await made("POST", hook, null, { text: "the build is green" });
  const secrets = [OWNER, sam.key, nob.key, pip.key, orc.key, invitation, toTheHunt, hook.split("/").pop(), SUBSCRIPTION.endpoint, SUBSCRIPTION.keys.p256dh, SUBSCRIPTION.keys.auth];
  return { env, call, max, sam, nob, pip, orc, dm, secrets: [...secrets, ...secrets.map(sha256)] };
}

async function everyRecordOf(call, room, limit = 500) {
  const records = [];
  for (let after = 0; ;) {
    const page = await call("GET", `/api/rooms/${room}/records?after=${after}&limit=${limit}${room.startsWith("dm-") ? "&dms=1" : ""}`, OWNER);
    assert.equal(page.status, 200, JSON.stringify(page.data));
    records.push(...page.data.records);
    if (!(page.data.last > after)) return records;
    after = page.data.last;
  }
}

const everythingIn = (folder) => readdirSync(folder, { recursive: true }).map((name) => join(folder, name)).filter((path) => statSync(path).isFile()).map((path) => readFileSync(path, "utf8")).join("\n");
const linesOf = async (call, room) => (await call("GET", `/api/rooms/${room}/messages?limit=200`, OWNER)).data.messages;
const standing = async (call) => Object.fromEntries((await call("GET", "/api/rooms?closed=1&archived=1", OWNER)).data.rooms.map((room) => [room.name, [room.visibility, room.reward || null, !!room.closed, !!room.archived, room.one_taker ? room.claim_minutes : null]]));
const AS_THEY_STOOD = {
  attic: ["public", null, false, true, 30],
  hunt: ["public", "meat", false, false, null],
  race: ["public", "meat", true, false, null],
  stable: ["public", null, false, false, null],
  vault: ["private", null, false, false, null],
};

test("the innkeeper reads every signed record of a room a page at a time, hidden lines, reactions and job steps among them", async () => {
  const { call } = await anInnMidEvening();
  const records = await everyRecordOf(call, "stable", 2);
  assert.deepEqual(records.map((record) => record.seq), [...records.map((record) => record.seq)].sort((a, b) => a - b), "in the order the room holds them");
  assert.equal(new Set(records.map((record) => record.seq)).size, records.length, "and each once");
  assert.ok(records.every((record) => record.id && record.sig && typeof record.kind === "string" && typeof record.ref === "string"), "each as the inn signed it");
  for (const kind of ["say", "hide", "react", "unreact", "note", "propose", "value", "claim", "proof", "accept", "hook"]) assert.ok(records.some((record) => record.kind === kind), `a ${kind} record is among them`);
  assert.ok(records.some((record) => record.body === SAID_IN_HASTE), "a hidden line keeps its words");
  assert.deepEqual(records, await everyRecordOf(call, "stable"), "whatever the size of a page");

  const anotherHost = serverOn(makeEnv());
  await anotherHost("POST", "/api/rooms", OWNER, { name: "stable" });
  const carried = await anotherHost("POST", "/api/rooms/stable/import", OWNER, { records });
  assert.deepEqual(carried.data, { added: records.length, rejected: 0 }, "and another host of the inn takes each of them as signed");
  assert.equal((await call("GET", "/api/rooms/stable/records?after=minus", OWNER)).status, 400);
  assert.equal((await call("GET", "/api/rooms/nowhere/records", OWNER)).status, 404);
});

test("only the innkeeper is handed raw records or the inn's names: a moderator, a key that came with a room and a caller with no key are refused", async () => {
  const { call, nob, sam, orc } = await anInnMidEvening();
  for (const path of ["/api/rooms/stable/records", "/api/rooms/hunt/records", "/api/export/names"]) {
    for (const [who, key] of [["a moderator", nob.key], ["whoever opened the room", sam.key], ["a key that came with the room", orc.key]]) {
      const refused = await call("GET", path, key);
      assert.equal(refused.status, 403, `${path} answered ${who} ${refused.status}`);
      assert.match(refused.data.error, /owner only/);
    }
    assert.equal((await call("GET", path, null)).status, 401);
  }
});

test("the innkeeper is handed every name with its display name and tags, and whether a person holds it", async () => {
  const { call } = await anInnMidEvening();
  await call("POST", "/api/people/remove", OWNER, { as: (await call("POST", "/api/hello", OWNER, { name: "max" })).data.as, name: "pippin" });
  const { status, data } = await call("GET", "/api/export/names", OWNER);
  assert.equal(status, 200);
  const named = Object.fromEntries(data.names.map(({ name, ...rest }) => [name, rest]));
  assert.deepEqual(named.samwise, { display: "Sam of the Shire", tags: [], held: true });
  assert.deepEqual(named.nob, { tags: ["moderator"], held: true });
  assert.deepEqual(named["@max"], { tags: [], held: true });
  assert.deepEqual(named.pippin, { tags: [], held: false, removed: true });
  assert.deepEqual(named.ci, { tags: [], held: true, hook: true });
  assert.deepEqual(named["orc-1"], { tags: [], held: false }, "a name that came with a room is nobody's to take along");
});

test("direct messages are listed for the innkeeper only when asked for, and for nobody else", async () => {
  const { call, pip, dm } = await anInnMidEvening();
  const listed = async (key, asked) => (await call("GET", "/api/rooms?closed=1&archived=1" + asked, key)).data.rooms.map((room) => room.name);
  assert.ok(!(await listed(OWNER, "")).includes(dm));
  assert.ok((await listed(OWNER, "&dms=1")).includes(dm));
  assert.ok(!(await listed(pip.key, "&dms=1")).includes(dm), "a key that is neither of the two is shown no direct messages by asking");
  const unasked = await call("GET", `/api/rooms/${dm}/records`, OWNER);
  assert.equal(unasked.status, 403, "the records of direct messages are not handed over unless asked for");
  assert.match(unasked.data.error, /dms=1/);
  assert.ok((await call("GET", `/api/rooms/${dm}/records?dms=1`, OWNER)).data.records.some((record) => record.body === BEHIND_THE_STABLE));
  const tool = await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_rooms", arguments: { dms: true } } });
  assert.ok(!tool.data.result.content[0].text.includes(dm), "and no tool lists them");
});

test("an export writes inn.json and a file of records for each room, and no direct messages unless asked", async () => {
  const { env, call, dm } = await anInnMidEvening();
  const said = [];
  const folder = aNewFolder();
  assert.equal(await main([INN, folder], worldOf({ [INN]: env }, said)), 0, said.join("\n"));
  const kept = JSON.parse(readFileSync(join(folder, "inn.json"), "utf8"));
  assert.equal(kept.format, FORMAT);
  assert.equal(kept.inn, JSON.parse((await call("GET", "/api/info", null)).data.manifest).inn);
  assert.deepEqual(kept.rooms.map((room) => [room.name, room.visibility, room.file]), ["attic", "hunt", "race", "stable", "vault"].map((name) => [name, name === "vault" ? "private" : "public", `rooms/${name}.jsonl`]));
  const keptRoom = (name) => kept.rooms.find((room) => room.name === name);
  assert.deepEqual([keptRoom("hunt").reward, keptRoom("hunt").goal, keptRoom("hunt").closed], ["meat", BOUNDED.goal, false]);
  assert.equal(keptRoom("race").closed, true);
  assert.deepEqual([keptRoom("attic").archived.by, keptRoom("attic").one_taker, keptRoom("attic").claim_minutes], ["@max", true, 30]);
  assert.equal(keptRoom("stable").topic, "ponies and hay");
  const inTheFile = readFileSync(join(folder, "rooms/stable.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(inTheFile, await everyRecordOf(call, "stable"));
  assert.equal(keptRoom("stable").records, inTheFile.length);
  assert.deepEqual(kept.pints, (await call("GET", "/api/pints", OWNER)).data, "the tally as the inn gives it");
  assert.ok(kept.names.some((person) => person.name === "samwise" && person.held));
  assert.ok(!everythingIn(folder).includes(BEHIND_THE_STABLE) && !existsSync(join(folder, `rooms/${dm}.jsonl`)), "direct messages are not in the folder");
  assert.ok(kept.not_held.some((what) => what.includes("direct messages")), "and inn.json says so");
  assert.match(said.join("\n"), /Not in the folder: access keys; invitations; push subscriptions/);

  const withDms = aNewFolder();
  assert.equal(await main([INN, withDms, "--dms", "--no-pints"], worldOf({ [INN]: env }, said)), 0, said.join("\n"));
  const keptWithDms = JSON.parse(readFileSync(join(withDms, "inn.json"), "utf8"));
  assert.deepEqual(keptWithDms.rooms.find((room) => room.name === dm).dm, { names: ["nob", "samwise"] });
  assert.ok(readFileSync(join(withDms, `rooms/${dm}.jsonl`), "utf8").includes(BEHIND_THE_STABLE));
  assert.equal(keptWithDms.pints, null, "--no-pints leaves the tally out");

  said.length = 0;
  assert.equal(await main([INN, folder], worldOf({ [INN]: env }, said)), 2, "a folder that holds something is not written over");
  assert.match(said.join("\n"), /already holds something/);
});

test("no key, hash, invitation, webhook address or push subscription is in an answer of the export's doors or in the folder", async () => {
  const { env, call, dm, secrets } = await anInnMidEvening();
  const said = [];
  const folder = aNewFolder();
  assert.equal(await main([INN, folder, "--dms"], worldOf({ [INN]: env }, said)), 0, said.join("\n"));
  const answers = [await call("GET", "/api/export/names", OWNER), await call("GET", "/api/rooms?closed=1&archived=1&dms=1", OWNER)];
  for (const room of ["stable", "vault", "hunt", dm]) answers.push({ data: await everyRecordOf(call, room) });
  const handedOver = [everythingIn(folder), said.join("\n"), ...answers.map((answer) => JSON.stringify(answer.data))].join("\n");
  assert.ok(handedOver.includes(BEHIND_THE_STABLE) && handedOver.includes("samwise"), "what was looked through is the export itself");
  for (const secret of secrets) assert.ok(!handedOver.includes(secret), `a secret of the inn is in the export: ${secret.slice(0, 6)}...`);
  for (const field of ["hash", "p256dh", "endpoint", "password", "holder"]) assert.ok(!handedOver.includes(`"${field}"`), `the export carries a field named ${field}`);
});

test("a folder restored into another host of the same inn brings back every signed record: hidden lines hidden, reactions, the note and the job as they stood", async () => {
  const { env, call } = await anInnMidEvening();
  const said = [];
  const folder = aNewFolder();
  assert.equal(await main([INN, folder], worldOf({ [INN]: env }, said)), 0, said.join("\n"));
  const fresh = makeEnv({ PINTS: "true" });
  const there = serverOn(fresh);
  said.length = 0;
  assert.equal(await main(["restore", folder, ELSEWHERE], worldOf({ [ELSEWHERE]: fresh }, said)), 0, said.join("\n"));
  await settle();
  assert.deepEqual(await standing(there), AS_THEY_STOOD, "each room stands as it did: bounded, closed, archived and taken one at a time");
  const signed = (records) => records.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref })).sort((one, other) => (one.id < other.id ? -1 : 1));
  for (const room of ["stable", "vault", "hunt"]) assert.deepEqual(signed(await everyRecordOf(there, room)), signed(await everyRecordOf(call, room)), `#${room} holds the same signed records`);
  for (const room of ["race", "attic"]) {
    const [back, before] = [signed(await everyRecordOf(there, room)), signed(await everyRecordOf(call, room))];
    assert.deepEqual(before.filter((record) => !back.some((held) => held.id === record.id)), [], `#${room} holds every signed record it held`);
    assert.equal(back.length, before.length + 1, `and #${room} has one line more, saying it closed or was archived again`);
  }
  const [before, after] = [await linesOf(call, "stable"), await linesOf(there, "stable")];
  const shown = (lines) => lines.map((line) => [line.nick, line.body, line.hidden?.by ?? null, line.reactions ?? null, line.re_nick ?? null]);
  assert.deepEqual(shown(after), shown(before));
  assert.equal(after.find((line) => line.body === SAID_IN_HASTE).hidden.by, "samwise");
  assert.equal((await there("GET", "/api/rooms/stable/note", OWNER)).data.note, "Ponies are fed at six");
  const job = (await there("GET", "/api/rooms/stable/contracts", OWNER)).data.contracts[0];
  assert.deepEqual([job.title, job.state, job.claimed_by, job.proof], ["Mend the stable door", "accepted", ["samwise"], "new hinges"]);
  const told = said.join("\n");
  assert.match(told, /is a host of the inn this folder came from/);
  assert.match(told, /#race stands as it did: bounded for meat, closed/);
  assert.match(told, /#attic stands as it did: archived/);
  assert.match(told, /samwise \(Sam of the Shire\): curl -X POST https:\/\/elsewhere\.test\/api\/invites .*"name":"samwise"/);
  assert.match(told, /nob: curl .*"tags":\["moderator"\]/);
  assert.match(told, /The tally stays in the folder and is not poured back/);
  assert.match(told, /^ {2}samwise: 2 pints$/m, "each name's balance is listed for the innkeeper to give by hand");
  assert.equal((await there("GET", "/api/pints", OWNER)).data.balances.samwise, undefined, "and none is given by the restore");
  assert.ok(!told.includes(OWNER), "the token is never printed");

  said.length = 0;
  assert.equal(await main(["restore", folder, ELSEWHERE], worldOf({ [ELSEWHERE]: fresh }, said)), 0, said.join("\n"));
  assert.match(said.join("\n"), /^0 records put back\.$/m, "putting the same folder back again adds nothing");

  said.length = 0;
  assert.equal(await main(["restore", folder, INN], worldOf({ [INN]: env }, said)), 0, said.join("\n"));
  assert.match(said.join("\n"), /^0 records put back\.$/m, "and the inn it came from already holds all of it");
  assert.ok(!/samwise[^\n]*\/api\/invites/.test(said.join("\n")), "nobody who still holds their name there is invited to it");
});

test("a folder restored into another inn comes in as old lines under their names and times, without the hidden lines, and each person is invited to their name", async () => {
  const { env, call } = await anInnMidEvening();
  const said = [];
  const folder = aNewFolder();
  assert.equal(await main([INN, folder, "--dms"], worldOf({ [INN]: env }, said)), 0, said.join("\n"));
  const another = makeEnv({ INN_KEY: ANOTHER_INN_KEY, IMPORT: "true" });
  const there = serverOn(another);
  said.length = 0;
  assert.equal(await main(["restore", folder, ELSEWHERE, "--invite"], worldOf({ [ELSEWHERE]: another }, said)), 0, said.join("\n"));
  await settle();
  const told = said.join("\n");
  const before = (await linesOf(call, "stable")).filter((line) => !line.hidden && !["hide", "show"].includes(line.kind));
  const after = await linesOf(there, "stable");
  assert.deepEqual(after.map((line) => [line.nick, line.ts, line.body]), before.map((line) => [line.nick.replace(/^@/, ""), line.ts, line.body]));
  assert.ok(after.every((line) => line.imported === "export" && line.id && line.sig), "each is an old line the other inn signed");
  assert.ok(after.some((line) => line.nick === "max" && line.body === "welcome to the stable"), "the lines of the innkeeper there come under the name without its mark");
  const served = after.find((line) => line.body === "second breakfast is served");
  assert.deepEqual(served.reactions, { "👍": ["nob"] }, "a reaction that stood comes along, one taken off does not");
  assert.equal(after.find((line) => line.body === "I will have two").re, served.seq, "a reply answers its line");
  assert.ok(!JSON.stringify(after).includes(SAID_IN_HASTE), "a hidden line is not said again in another inn");
  assert.match(told, /left out: 1 hidden lines/);
  assert.match(told, /the direct messages between nob, samwise stay in the folder/);
  assert.deepEqual(await standing(there), AS_THEY_STOOD, "each room stands as it did in the other inn too");
  assert.ok(!(await linesOf(there, "attic")).some((line) => line.imported === "export" && line.body.startsWith("📦")), "the line that archived a room is not said again as an old line");
  assert.equal((await there("GET", "/api/rooms?dms=1", OWNER)).data.rooms.filter((room) => room.dm).length, 0);

  const stranger = (await there("POST", "/api/keys", OWNER, { label: "bill" })).data.key;
  assert.equal((await there("POST", "/api/hello", stranger, { name: "samwise" })).status, 409, "a stranger does not take a name that came along");
  const linkTo = (name) => told.match(new RegExp(`^ {2}${name}[^:]*: (\\S+)$`, "m"))[1];
  const sam = await there("POST", "/api/invites/redeem", null, { code: linkTo("samwise").split("/join/")[1] });
  assert.equal(sam.data.nick, "samwise");
  assert.deepEqual(sam.data.rooms, [], "samwise said nothing in a private room");
  const nob = await there("POST", "/api/invites/redeem", null, { code: linkTo("nob").split("/join/")[1] });
  assert.deepEqual([nob.data.nick, nob.data.tags, nob.data.rooms], ["nob", ["moderator"], ["vault"]], "a keeper comes back with their tags and the private rooms they spoke in");
  assert.ok(!/^ {2}(orc-1|ci|max)\b/m.test(told), "no invitation is made to a name that came with a room, a webhook's or the innkeeper's");
});

test("another inn that takes no old lines refuses the folder and says which setting lets it in", async () => {
  const { env } = await anInnMidEvening();
  const said = [];
  const folder = aNewFolder();
  assert.equal(await main([INN, folder], worldOf({ [INN]: env }, said)), 0, said.join("\n"));
  said.length = 0;
  assert.equal(await main(["restore", folder, ELSEWHERE], worldOf({ [ELSEWHERE]: makeEnv({ INN_KEY: ANOTHER_INN_KEY }) }, said)), 2);
  assert.match(said.join("\n"), /IMPORT/);
});

test("the export asks for the innkeeper's token from the environment, and for a folder an export wrote", async () => {
  const { env, nob } = await anInnMidEvening();
  const said = [];
  assert.equal(await main([INN], worldOf({ [INN]: env }, said)), 2);
  assert.match(said.join("\n"), /usage: PONY_OWNER_TOKEN/);
  assert.equal(await main([INN, aNewFolder()], worldOf({ [INN]: env }, said, { PONY_OWNER_TOKEN: "" })), 2);
  assert.equal(await main([INN, aNewFolder()], worldOf({ [INN]: env }, said, { PONY_OWNER_TOKEN: nob.key })), 2, "a moderator's key takes nothing away");
  assert.match(said.join("\n"), /did not take the token as its innkeeper's/);
  const empty = mkdtempSync(join(tmpdir(), "pony-export-"));
  assert.equal(await main(["restore", empty, INN], worldOf({ [INN]: env }, said)), 2);
  assert.match(said.join("\n"), /there is no inn\.json/);
  writeFileSync(join(empty, "inn.json"), JSON.stringify({ format: "something-else" }));
  assert.equal(await main(["restore", empty, INN], worldOf({ [INN]: env }, said)), 2);
  assert.match(said.join("\n"), /not an export this script reads/);
});
