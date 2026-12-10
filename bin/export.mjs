#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Refusal, ask, bringOldLines, inviteEachToTheirName, parse, roomsTheInnkeeperSees, theRealWorld, tokenFrom } from "./slack-import.mjs";

export const USAGE = [
  "usage: PONY_OWNER_TOKEN=<innkeeper token> export <inn address> <folder> [--dms] [--no-pints]",
  "       PONY_OWNER_TOKEN=<innkeeper token> export restore <folder> <inn address> [--invite] [--same-people sam,frodo]",
  "  --token-file <path> or PONY_OWNER_TOKEN_FILE=<path> names a file holding the token in place of PONY_OWNER_TOKEN; the token itself is never taken from the command line.",
  "  The first form writes inn.json and one file of signed records for each room into a folder that is empty or not there yet.",
  "  --dms takes the direct messages too. --no-pints leaves the tally of pints out.",
  "  restore puts a folder back: into a host of the same inn as the signed records they were, into another inn as old lines, which that inn takes with IMPORT set to true.",
  "  --invite makes one invitation for each person to their name, and prints the links. --same-people names people a key in that inn already holds under the same name.",
].join("\n");

export const FORMAT = "prancing-pony-export-1";
export const NEVER_IN_A_FOLDER = ["access keys", "invitations", "push subscriptions", "webhook addresses", "the bytes of uploaded files", "the ledger of pints", "friends, statuses and who may send whom direct messages"];
const RECORDS_AN_IMPORT_TAKES = 500;
const SOURCE_OF_LINES_PUT_BACK = "export";
const MOST_CHARACTERS_IN_A_LINE = 4000;
const MOST_NAMES_ON_ONE_REACTION = 50;
const MINUTES_A_BOUNDED_ROOM_RUNS_AT_MOST = 7 * 24 * 60;
const TAGS_AN_INVITATION_CARRIES = ["moderator", "human", "brewer"];
const TITLES_OF_THE_INNKEEPER = ["owner", "innkeeper"];
const REACT = "react";
const UNREACT = "unreact";
const HIDE = "hide";
const SHOW = "show";
const SAY = "say";
const ARCHIVE = "archive";
const UNARCHIVE = "unarchive";
const NOT_LINES = [REACT, UNREACT, HIDE, SHOW, ARCHIVE, UNARCHIVE];
const FLAGS_WITH_A_VALUE = new Set(["same-people", "token-file"]);
const FLAGS_WITHOUT = new Set(["dms", "no-pints", "invite"]);

const refusedWith = (answer) => `${answer.status} ${answer.data.error || ""}`.trim();
const minutesLeftOf = (room) => Math.min(Math.max(Math.ceil((room.ends_at - Date.now()) / 60000), 1), MINUTES_A_BOUNDED_ROOM_RUNS_AT_MOST);

async function innAt(world, inn, token) {
  const info = await ask(world, inn, token, "GET", "/api/info");
  if (info.status !== 200 || !info.data.manifest) throw new Refusal(`${inn} did not answer as an inn: ${info.status}`);
  return JSON.parse(info.data.manifest);
}

async function namesOf(world, inn, token) {
  return ask(world, inn, token, "GET", "/api/export/names");
}

const asKept = (room, records) => ({
  name: room.name, topic: room.topic, visibility: room.visibility,
  ...(room.reward ? { goal: room.goal, reward: room.reward, ends_at: room.ends_at, closed: !!room.closed } : {}),
  ...(room.one_taker ? { one_taker: true, claim_minutes: room.claim_minutes || 0 } : {}),
  ...(room.archived ? { archived: room.archived } : {}),
  ...(room.dm ? { dm: { names: room.dm.names } } : {}),
  file: `rooms/${room.name}.jsonl`, records,
});

async function takeRoom(world, inn, token, folder, room) {
  const file = join(folder, "rooms", `${room.name}.jsonl`);
  writeFileSync(file, "");
  let after = 0;
  let records = 0;
  for (;;) {
    const page = await ask(world, inn, token, "GET", `/api/rooms/${room.name}/records?after=${after}${room.dm ? "&dms=1" : ""}`);
    if (page.status !== 200) throw new Refusal(`#${room.name} gave its records up to ${after} and then refused: ${refusedWith(page)}`);
    if (page.data.records.length) appendFileSync(file, page.data.records.map((record) => JSON.stringify(record)).join("\n") + "\n");
    records += page.data.records.length;
    if (!(page.data.last > after)) break;
    after = page.data.last;
  }
  world.print(`#${room.name}: ${records} records`);
  return asKept(room, records);
}

async function takeAway(world, inn, token, folder, { dms, pints }) {
  if (existsSync(folder) && readdirSync(folder).length) throw new Refusal(`${folder} already holds something; give a folder that is empty or not there yet`);
  const manifest = await innAt(world, inn, token);
  const listed = [...(await roomsTheInnkeeperSees(world, inn, token, dms ? "&dms=1" : "")).values()].filter((room) => dms || !room.dm);
  const named = await namesOf(world, inn, token);
  if (named.status !== 200) throw new Refusal(`${inn} would not list its names: ${refusedWith(named)}${named.status === 404 ? "; it runs a version from before an inn could be exported" : ""}`);
  const tally = pints ? await ask(world, inn, token, "GET", "/api/pints") : null;
  if (tally && tally.status !== 200 && tally.status !== 404) throw new Refusal(`${inn} would not give its tally of pints: ${refusedWith(tally)}`);
  mkdirSync(join(folder, "rooms"), { recursive: true });
  const rooms = [];
  for (const room of listed) rooms.push(await takeRoom(world, inn, token, folder, room));
  const leftOut = [...NEVER_IN_A_FOLDER, ...(dms ? [] : ["direct messages (add --dms)"]), ...(tally?.status === 200 ? [] : ["the tally of pints"])];
  writeFileSync(join(folder, "inn.json"), JSON.stringify({ format: FORMAT, exported_at: Date.now(), from: inn, inn: manifest.inn, name: manifest.name, rooms, names: named.data.names, pints: tally?.status === 200 ? tally.data : null, not_held: leftOut }, null, 2) + "\n");
  world.print(`${rooms.length} rooms, ${rooms.reduce((sum, room) => sum + room.records, 0)} records and ${named.data.names.length} names are in ${folder}.`);
  world.print(`Not in the folder: ${leftOut.join("; ")}.`);
}

function folderKept(folder) {
  const index = join(folder, "inn.json");
  if (!existsSync(index)) throw new Refusal(`there is no inn.json in ${folder}; give a folder an export wrote`);
  const kept = JSON.parse(readFileSync(index, "utf8"));
  if (kept.format !== FORMAT) throw new Refusal(`${index} is not an export this script reads: its format is ${kept.format}, not ${FORMAT}`);
  return kept;
}

const recordsKept = (folder, room) => readFileSync(join(folder, room.file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const asSigned = ({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref });
const inTheOrderSigned = (one, other) => one.ts - other.ts || (one.id < other.id ? -1 : 1);

export const nameInAnotherInn = (nick) => {
  const bare = nick.replace(/^[@#]/, "");
  return nick.startsWith("@") && TITLES_OF_THE_INNKEEPER.includes(bare) ? "former-" + bare : bare;
};

export function oldLinesOf(records) {
  const hidden = new Set();
  const reactions = new Map();
  for (const record of [...records].sort(inTheOrderSigned)) {
    if (record.kind === HIDE) hidden.add(record.ref);
    if (record.kind === SHOW) hidden.delete(record.ref);
    if (record.kind !== REACT && record.kind !== UNREACT) continue;
    const onTheLine = reactions.get(record.ref) || reactions.set(record.ref, new Map()).get(record.ref);
    const names = onTheLine.get(record.body) || onTheLine.set(record.body, new Set()).get(record.body);
    if (record.kind === REACT) names.add(nameInAnotherInn(record.nick));
    else names.delete(nameInAnotherInn(record.nick));
  }
  const said = records.filter((record) => !NOT_LINES.includes(record.kind) && record.body.trim());
  const lines = said.filter((record) => !hidden.has(record.id)).sort((one, other) => one.ts - other.ts || one.seq - other.seq).map((record) => {
    const standing = Object.fromEntries([...(reactions.get(record.id) || [])].filter(([, names]) => names.size).map(([emoji, names]) => [emoji, [...names].slice(0, MOST_NAMES_ON_ONE_REACTION)]));
    return { key: record.id, ts: record.ts, nick: nameInAnotherInn(record.nick), body: record.body.slice(0, MOST_CHARACTERS_IN_A_LINE), ...(record.kind === SAY && record.ref ? { re: record.ref } : {}), ...(Object.keys(standing).length ? { reactions: standing } : {}) };
  });
  return { lines, hidden: said.length - lines.length };
}

async function handRecordsBack(world, inn, token, room, records) {
  let added = 0;
  let refused = 0;
  for (let from = 0; from < records.length; from += RECORDS_AN_IMPORT_TAKES) {
    const taken = await ask(world, inn, token, "POST", `/api/rooms/${room.name}/import`, { records: records.slice(from, from + RECORDS_AN_IMPORT_TAKES).map(asSigned) });
    if (taken.status !== 200) throw new Refusal(`#${room.name} took records up to ${from} and then refused: ${refusedWith(taken)}`);
    added += taken.data.added;
    refused += taken.data.rejected;
  }
  const already = records.length - added - refused;
  world.print(`#${room.name}: ${added} records put back${already ? `, ${already} were here already` : ""}${refused ? `, ${refused} refused: not signed by this inn for this room, or older than the day the room was last deleted here` : ""}`);
  return added;
}

async function openAsItWas(world, inn, token, there, room) {
  if (there.has(room.name)) {
    if (there.get(room.name).visibility !== room.visibility) world.complain(`#${room.name} is already here and is ${there.get(room.name).visibility}; its records go into it as it is`);
    return false;
  }
  const bounds = room.reward ? { goal: room.goal, reward: room.reward, minutes: minutesLeftOf(room) } : {};
  const opened = await ask(world, inn, token, "POST", "/api/rooms", { name: room.name, topic: room.topic, visibility: room.visibility, ...bounds });
  if (opened.status !== 201) throw new Refusal(`${inn} would not open #${room.name}: ${refusedWith(opened)}`);
  if (!room.one_taker) return true;
  const taking = await ask(world, inn, token, "POST", `/api/rooms/${room.name}/taking`, { one_taker: true, claim_minutes: room.claim_minutes || 0 });
  if (taking.status !== 200) throw new Refusal(`#${room.name} would not take one taker at a time: ${refusedWith(taking)}`);
  return true;
}

async function standAsItStood(world, inn, token, room, actingAs) {
  if (room.reward && room.closed) {
    const closed = await ask(world, inn, token, "POST", `/api/rooms/${room.name}/close`, {});
    if (closed.status !== 200 && closed.status !== 409) throw new Refusal(`#${room.name} would not close as it had: ${refusedWith(closed)}`);
  }
  if (room.archived) {
    const archived = await ask(world, inn, token, "POST", `/api/rooms/${room.name}/archive`, { as: await actingAs() });
    if (archived.status !== 200) throw new Refusal(`#${room.name} would not be archived as it was: ${refusedWith(archived)}`);
  }
  if (room.reward || room.archived) world.print(`#${room.name} stands as it did: ${[room.reward ? `bounded for ${room.reward}${room.closed ? ", closed" : ""}` : "", room.archived ? "archived" : ""].filter(Boolean).join(", ")}`);
}

async function putBack(world, folder, inn, owner, { invite, samePeople }) {
  const { token } = owner;
  const kept = folderKept(folder);
  const sameInn = (await innAt(world, inn, token)).inn === kept.inn;
  const there = await roomsTheInnkeeperSees(world, inn, token);
  world.print(sameInn ? `${inn} is a host of the inn this folder came from: every record goes back as the inn signed it.` : `${inn} is another inn: lines go in as old lines under their names and times. Job steps and notes come in as plain lines, and hidden lines stay in the folder.`);
  let innkeeperAs = null;
  const actingAs = async () => (innkeeperAs ??= (await ask(world, inn, token, "POST", "/api/hello", {})).data.as);
  const waiting = new Set();
  const privateRoomsSpokenIn = new Map();
  let putBackInAll = 0;
  let hiddenInAll = 0;
  for (const room of kept.rooms) {
    if (room.dm) {
      world.print(`#${room.name}: the direct messages between ${room.dm.names.join(", ")} stay in the folder; the innkeeper reads them and puts nothing into them`);
      continue;
    }
    const records = recordsKept(folder, room);
    const isPrivate = room.visibility === "private";
    for (const record of isPrivate ? records : []) privateRoomsSpokenIn.set(nameInAnotherInn(record.nick), (privateRoomsSpokenIn.get(nameInAnotherInn(record.nick)) || new Set()).add(room.name));
    const openedHere = await openAsItWas(world, inn, token, there, room);
    if (sameInn) putBackInAll += await handRecordsBack(world, inn, token, room, records);
    else {
      const { lines, hidden } = oldLinesOf(records);
      hiddenInAll += hidden;
      putBackInAll += (await bringOldLines(world, inn, token, { room: room.name, lines }, SOURCE_OF_LINES_PUT_BACK, samePeople, waiting)).added;
    }
    if (openedHere) await standAsItStood(world, inn, token, room, actingAs);
  }
  world.print(`${putBackInAll} ${sameInn ? "records" : "lines"} put back.`);
  if (hiddenInAll) world.print(`left out: ${hiddenInAll} hidden lines`);
  const namedThere = await namesOf(world, inn, token);
  const heldThere = new Set((namedThere.status === 200 ? namedThere.data.names : []).filter((person) => person.held).map((person) => person.name));
  const people = kept.names.filter((person) => person.held && !person.removed && !person.hook && !person.name.startsWith("@") && !heldThere.has(person.name))
    .map((person) => ({ name: person.name, real: person.display || "", rooms: privateRoomsSpokenIn.get(person.name) || new Set(), tags: person.tags.filter((tag) => TAGS_AN_INVITATION_CARRIES.includes(tag)) }));
  await inviteEachToTheirName(world, inn, owner, people, () => true, invite);
  if (kept.pints) {
    world.print(`The tally stays in the folder and is not poured back, so no pint is counted twice: ${kept.pints.cellar} ${kept.pints.unit} were in the cellar and ${kept.pints.set_aside} set aside. Give each name its balance by hand:`);
    for (const [name, balance] of Object.entries(kept.pints.balances)) world.print(`  ${name}: ${balance} ${kept.pints.unit}`);
  }
  world.print("Not put back: access keys, invitations, push subscriptions, webhooks, the bytes of files and display names. Each person comes back through an invitation to their name.");
}

export async function main(argv, world) {
  try {
    const { words, flags } = parse(argv, FLAGS_WITH_A_VALUE, FLAGS_WITHOUT, USAGE);
    const restoring = words[0] === "restore";
    const [first, second] = restoring ? words.slice(1) : words;
    if (!first || !second) throw new Refusal(USAGE);
    const token = tokenFrom(world.env, flags);
    const address = (restoring ? second : first).replace(/\/+$/, "");
    if (restoring) await putBack(world, first, address, token, { invite: !!flags.invite, samePeople: flags["same-people"] ? flags["same-people"].split(",").map((name) => name.trim()).filter(Boolean) : [] });
    else await takeAway(world, address, token.token, second, { dms: !!flags.dms, pints: !flags["no-pints"] });
    return 0;
  } catch (trouble) {
    if (!(trouble instanceof Refusal)) throw trouble;
    world.complain(trouble.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exit(await main(process.argv.slice(2), theRealWorld()));
}
