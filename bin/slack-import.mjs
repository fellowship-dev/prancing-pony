#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { pathToFileURL } from "node:url";

export const USAGE = [
  "usage: PONY_OWNER_TOKEN=<innkeeper token> slack-import <export folder or .zip> <inn address> [--dry-run] [--only general,random] [--since 2024-01-31] [--map map.json] [--invite] [--allow-skips]",
  "  --token-file <path>, or PONY_OWNER_TOKEN_FILE=<path>, reads the token from a file in place of PONY_OWNER_TOKEN; the token itself is never taken from the command line.",
  "  --dry-run reads the export and says what it would bring in; it needs no inn address or token.",
  "  --map names a JSON file: {\"people\": {\"<slack handle or id>\": \"<name>\"}, \"rooms\": {\"<channel>\": \"<room>\"}, \"same_people\": [\"<name>\"]}",
  "  --invite makes one invitation for each person whose name waits for them, and prints the links.",
  "  --allow-skips ends with success even when a room skipped lines older than its newest line.",
  "  --help prints this.",
].join("\n");

export const LINES_IN_A_BATCH = 200;
export const DEFAULT_REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "🍺"];
const MOST_CHARACTERS_IN_A_LINE = 4000;
const INVITATION_MINUTES = 7 * 24 * 60;
const ROOM_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
const FLAGS_WITH_A_VALUE = new Set(["only", "since", "map", "token-file"]);
const FLAGS_WITHOUT = new Set(["dry-run", "invite", "allow-skips"]);
const SKIPS_WERE_NOT_ALLOWED = 1;
const NOT_CARRIED = new Map([
  ["channel_join", "joins and leaves"], ["channel_leave", "joins and leaves"], ["group_join", "joins and leaves"], ["group_leave", "joins and leaves"],
  ["channel_topic", "topic, purpose and name changes"], ["channel_purpose", "topic, purpose and name changes"], ["channel_name", "topic, purpose and name changes"],
  ["group_topic", "topic, purpose and name changes"], ["group_purpose", "topic, purpose and name changes"], ["group_name", "topic, purpose and name changes"],
  ["channel_archive", "archive and unarchive notices"], ["channel_unarchive", "archive and unarchive notices"], ["pinned_item", "pins"], ["unpinned_item", "pins"],
  ["huddle_thread", "huddles"], ["tombstone", "deleted messages"], ["message_deleted", "deleted messages"], ["message_changed", "edits"], ["reminder_add", "reminders"],
]);
const EMOJI = {
  "+1": "👍", thumbsup: "👍", heart: "❤️", joy: "😂", tada: "🎉", eyes: "👀", beer: "🍺", beers: "🍻", "-1": "👎", thumbsdown: "👎",
  smile: "😄", grinning: "😀", laughing: "😆", slightly_smiling_face: "🙂", wink: "😉", pray: "🙏", clap: "👏", fire: "🔥", rocket: "🚀",
  white_check_mark: "✅", heavy_check_mark: "✔️", x: "❌", raised_hands: "🙌", thinking_face: "🤔", ok_hand: "👌", muscle: "💪", wave: "👋",
  sweat_smile: "😅", sob: "😭", "100": "💯", star: "⭐", sparkles: "✨", warning: "⚠️", heart_eyes: "😍", cry: "😢", party_popper: "🎉",
};

export class Refusal extends Error {}

export const counted = (count, one, many = one + "s") => `${count} ${count === 1 ? one : many}`;
const quotedForAShell = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

export function parse(argv, flagsWithAValue = FLAGS_WITH_A_VALUE, flagsWithout = FLAGS_WITHOUT, usage = USAGE) {
  const words = [];
  const flags = {};
  for (let at = 0; at < argv.length; at++) {
    const word = argv[at];
    if (!word.startsWith("--")) { words.push(word); continue; }
    const flag = word.slice(2);
    if (flagsWithout.has(flag)) flags[flag] = true;
    else if (flagsWithAValue.has(flag) && at + 1 < argv.length) flags[flag] = argv[++at];
    else throw new Refusal(`unknown or empty flag ${word}\n${usage}`);
  }
  return { words, flags };
}

function filesInZip(bytes) {
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Refusal("that file is not a zip archive; unzip the export and give the folder");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  if (at === 0xffffffff || count === 0xffff) throw new Refusal("this zip archive is too large to read here; unzip the export and give the folder");
  const files = new Map();
  for (let entry = 0; entry < count; entry++) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Refusal("this zip archive is damaged; unzip the export and give the folder");
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    if (name.endsWith("/")) continue;
    const from = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const packed = bytes.subarray(from, from + size);
    if (method !== 0 && method !== 8) throw new Refusal(`${name} is packed in a way this script does not read; unzip the export and give the folder`);
    files.set(name, () => (method === 8 ? inflateRawSync(packed) : packed).toString("utf8"));
  }
  return files;
}

export function openExport(path) {
  if (!existsSync(path)) throw new Refusal(`there is nothing at ${path}`);
  if (statSync(path).isDirectory()) {
    return {
      has: (name) => existsSync(join(path, name)),
      read: (name) => readFileSync(join(path, name), "utf8"),
      daysOf: (folder) => (existsSync(join(path, folder)) ? readdirSync(join(path, folder)).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort().map((name) => `${folder}/${name}`) : []),
    };
  }
  const files = filesInZip(readFileSync(path));
  const users = [...files.keys()].find((name) => name === "users.json" || name.endsWith("/users.json"));
  const root = users ? users.slice(0, -"users.json".length) : "";
  return {
    has: (name) => files.has(root + name),
    read: (name) => files.get(root + name)(),
    daysOf: (folder) => [...files.keys()].filter((name) => name.startsWith(`${root}${folder}/`) && /\/\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort().map((name) => name.slice(root.length)),
  };
}

const slug = (text, most) => String(text || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, most).replace(/[-_]+$/, "");

function uniqueIn(taken, wanted, most, otherwise) {
  const base = wanted || otherwise;
  for (let number = 1; ; number++) {
    const tail = number === 1 ? "" : `-${number}`;
    const name = base.slice(0, most - tail.length) + tail;
    if (!taken.has(name)) { taken.add(name); return name; }
  }
}

const listIn = (source, file) => (source.has(file) ? JSON.parse(source.read(file)) : []);

export function readExport(source, { map = {}, only = null, since = 0 } = {}) {
  const people = new Map();
  const namesTaken = new Set();
  const nameFor = (person) => {
    const chosen = map.people?.[person.id] || map.people?.[person.name];
    return chosen ? slug(chosen, 24) : uniqueIn(namesTaken, slug(person.name || person.real_name, 24), 24, slug(person.id, 24) || "someone");
  };
  for (const person of listIn(source, "users.json")) {
    const name = nameFor(person);
    namesTaken.add(name);
    people.set(person.id, { id: person.id, name, bot: !!person.is_bot, deactivated: !!person.deleted, real: person.real_name || person.profile?.real_name || "", rooms: new Set() });
  }
  const botNamed = (message) => {
    const said = message.username || message.bot_profile?.name || message.bot_id || "bot";
    const key = "bot:" + said;
    if (!people.has(key)) people.set(key, { id: key, name: map.people?.[said] ? slug(map.people[said], 24) : uniqueIn(namesTaken, slug(said, 24), 24, "bot"), bot: true, deactivated: false, real: said, rooms: new Set() });
    return people.get(key);
  };
  const nameOf = (id) => people.get(id)?.name || slug(id, 24) || "someone";

  const roomsTaken = new Set();
  const roomName = (wanted, otherwise) => uniqueIn(roomsTaken, slug(map.rooms?.[wanted] || wanted, 32).replace(/_/g, "-").replace(/^dm-/, "chat-"), 32, otherwise);
  const conversations = [
    ...listIn(source, "channels.json").map((channel) => ({ id: channel.id, slack: channel.name, folder: channel.name, private: false, topic: channel.purpose?.value || channel.topic?.value || "", members: channel.members || [] })),
    ...listIn(source, "groups.json").map((group) => ({ id: group.id, slack: group.name, folder: group.name, private: true, topic: group.purpose?.value || group.topic?.value || "", members: group.members || [] })),
    ...listIn(source, "mpims.json").map((group) => ({ id: group.id, slack: group.name, folder: group.name, private: true, topic: "", members: group.members || [], many: true })),
    ...listIn(source, "dms.json").map((dm) => ({ id: dm.id, slack: dm.id, folder: dm.id, private: true, topic: "", members: dm.members || [], dm: true })),
  ];
  const channelNames = new Map();
  for (const conversation of conversations) {
    const wanted = conversation.dm || conversation.many ? "chat-" + conversation.members.map(nameOf).sort().join("-") : conversation.slack;
    conversation.room = roomName(conversation.dm || conversation.many ? wanted : conversation.slack, slug(conversation.id, 32) || "room");
    channelNames.set(conversation.id, conversation.room);
  }

  const words = (text) => String(text || "")
    .replace(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g, (whole, id) => "@" + nameOf(id))
    .replace(/<#([A-Z0-9]+)(?:\|([^>]*))?>/g, (whole, id, label) => "#" + (channelNames.get(id) || slug(label, 32) || id))
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, (whole, who) => (who === "channel" ? "@all" : "@" + who))
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (whole, label) => label || "@team")
    .replace(/<!date\^\d+\^[^|>]*\|([^>]*)>/g, (whole, shown) => shown)
    .replace(/<mailto:([^|>]+)(?:\|[^>]*)?>/g, (whole, address) => address)
    .replace(/<((?:https?|ftp):[^|>]+)\|([^>]+)>/g, (whole, link, label) => (label === link ? link : `${label} (${link})`))
    .replace(/<((?:https?|ftp):[^>]+)>/g, (whole, link) => link)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

  const rooms = [];
  const left = new Map();
  const leftOut = (why) => left.set(why, (left.get(why) || 0) + 1);
  const wanted = only ? new Set(only) : null;
  for (const conversation of conversations) {
    if (wanted && !wanted.has(conversation.slack) && !wanted.has(conversation.room)) continue;
    for (const id of conversation.members) people.get(id)?.rooms.add(conversation.room);
    const lines = [];
    for (const day of source.daysOf(conversation.folder)) {
      for (const message of JSON.parse(source.read(day))) {
        if (message.type !== "message") continue;
        const ts = Math.floor(Number(message.ts) * 1000);
        if (!(ts > 0)) continue;
        if (ts < since) { leftOut("said before --since"); continue; }
        if (NOT_CARRIED.has(message.subtype)) { leftOut(NOT_CARRIED.get(message.subtype)); continue; }
        const speaker = message.user && people.has(message.user) && !(message.subtype === "bot_message" && !people.get(message.user).bot) ? people.get(message.user) : message.bot_id || message.subtype === "bot_message" ? botNamed(message) : message.user ? { name: nameOf(message.user), rooms: new Set() } : null;
        if (!speaker) { leftOut("messages with no author"); continue; }
        speaker.rooms?.add(conversation.room);
        const files = (message.files || []).map((file) => `📎 ${file.name || file.title || "a file"} (the file stayed in Slack)`);
        if (files.length) leftOut("file contents");
        let body = [words(message.text).trim(), ...files].filter(Boolean).join("\n");
        if (message.edited) body += " (edited)";
        if (!body) { leftOut("messages with no words"); continue; }
        if (body.length > MOST_CHARACTERS_IN_A_LINE) { body = body.slice(0, MOST_CHARACTERS_IN_A_LINE - 1) + "…"; leftOut("the end of a message over 4,000 characters"); }
        const reactions = {};
        for (const reaction of message.reactions || []) {
          const emoji = EMOJI[String(reaction.name).replace(/::skin-tone-\d$/, "")];
          if (!emoji) { leftOut(`reactions with no match here (:${reaction.name}:)`); continue; }
          reactions[emoji] = [...new Set([...(reactions[emoji] || []), ...(reaction.users || []).map(nameOf)])];
        }
        const answers = message.thread_ts && message.thread_ts !== message.ts ? `${conversation.id}:${message.thread_ts}` : "";
        lines.push({ key: `${conversation.id}:${message.ts}`, ts, nick: speaker.name, body, ...(answers ? { re: answers } : {}), ...(speaker.bot ? { bot: true } : {}), ...(Object.keys(reactions).length ? { reactions } : {}) });
      }
    }
    lines.sort((one, other) => one.ts - other.ts || (one.key < other.key ? -1 : 1));
    if (lines.length) rooms.push({ room: conversation.room, slack: conversation.slack, private: conversation.private, topic: words(conversation.topic).slice(0, 200), lines });
  }
  const speaking = new Set(rooms.flatMap((room) => room.lines.flatMap((line) => [line.nick, ...Object.values(line.reactions || {}).flat()])));
  const everyone = [...people.values()].filter((person) => speaking.has(person.name));
  return { rooms, people: everyone, left };
}

const fromAFile = (path) => {
  if (!existsSync(path)) throw new Refusal(`there is no token file at ${path}`);
  return { token: readFileSync(path, "utf8").trim(), inACommand: `$(cat ${quotedForAShell(resolve(path))})` };
};

export function tokenFrom(env, flags) {
  if (flags["token-file"]) return fromAFile(flags["token-file"]);
  if (env.PONY_OWNER_TOKEN) return { token: String(env.PONY_OWNER_TOKEN).trim(), inACommand: "$PONY_OWNER_TOKEN" };
  if (env.PONY_OWNER_TOKEN_FILE) return fromAFile(env.PONY_OWNER_TOKEN_FILE);
  throw new Refusal("give the innkeeper's token in PONY_OWNER_TOKEN, or the path of a file holding it with --token-file or PONY_OWNER_TOKEN_FILE");
}

function describe(world, plan, palette) {
  for (const room of plan.rooms) world.print(`#${room.room}${room.room === room.slack ? "" : ` (from ${room.slack})`}${room.private ? ", private" : ""}: ${counted(room.lines.length, "line")}`);
  world.print(`names: ${plan.people.map((person) => person.name + (person.bot ? " (bot)" : person.deactivated ? " (deactivated in Slack)" : "")).join(", ") || "none"}`);
  const reactions = plan.rooms.flatMap((room) => room.lines.flatMap((line) => Object.entries(line.reactions || {})));
  const outside = reactions.filter(([emoji]) => !palette.includes(emoji)).reduce((sum, [, nicks]) => sum + nicks.length, 0);
  if (outside) world.print(`left out: ${outside} reactions this inn does not offer (it offers ${palette.join(" ")})`);
  for (const [why, count] of plan.left) world.print(`left out: ${count} ${why}`);
}

export async function ask(world, inn, token, method, path, body) {
  const answer = await world.fetch(inn + path, { method, headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: answer.status, data: await answer.json().catch(() => ({})) };
}

export async function roomsTheInnkeeperSees(world, inn, token, alsoAsked = "") {
  const listed = await ask(world, inn, token, "GET", "/api/rooms?closed=1&archived=1" + alsoAsked);
  if (listed.status !== 200 || !listed.data.owner) throw new Refusal(`${inn} did not take the token as its innkeeper's: ${listed.status}`);
  return new Map(listed.data.rooms.map((room) => [room.name, room]));
}

export async function bringOldLines(world, inn, token, room, source, samePeople, waiting) {
  const counts = { added: 0, already: 0, older: 0 };
  for (let from = 0; from < room.lines.length; from += LINES_IN_A_BATCH) {
    const taken = await ask(world, inn, token, "POST", `/api/rooms/${room.room}/old-lines`, { source, lines: room.lines.slice(from, from + LINES_IN_A_BATCH), same_people: samePeople });
    if (taken.status !== 200) throw new Refusal(`#${room.room} took lines up to ${from} and then refused: ${taken.status} ${taken.data.error || ""}`);
    counts.added += taken.data.added;
    counts.already += taken.data.skipped.already;
    counts.older += taken.data.skipped.older_than_the_room;
    for (const name of taken.data.names_waiting) waiting.add(name);
  }
  world.print(`#${room.room}: ${counted(counts.added, "line")} brought in${counts.already ? `, ${counted(counts.already, "was", "were")} here already` : ""}${counts.older ? `, ${counts.older} skipped as older than the room's newest line` : ""}`);
  return counts;
}

async function bringIn(world, inn, { token, inACommand }, plan, map, invite) {
  const there = await roomsTheInnkeeperSees(world, inn, token);
  const waiting = new Set();
  const skippedIn = [];
  let added = 0;
  for (const room of plan.rooms) {
    if (!there.has(room.room)) {
      const opened = await ask(world, inn, token, "POST", "/api/rooms", { name: room.room, topic: room.topic, visibility: room.private ? "private" : "public" });
      if (opened.status !== 201) throw new Refusal(`${inn} would not open #${room.room}: ${opened.status} ${opened.data.error || ""}`);
    } else if ((there.get(room.room).visibility === "private") !== room.private) {
      world.complain(`#${room.room} is already here and is ${there.get(room.room).visibility}; its lines go into it as it is`);
    }
    const counts = await bringOldLines(world, inn, token, room, "slack", map.same_people || [], waiting);
    added += counts.added;
    if (counts.older) skippedIn.push(`#${room.room} (${counted(counts.older, "line")})`);
  }
  world.print(`${counted(added, "line")} brought in.`);
  const toInvite = plan.people.filter((person) => waiting.has(person.name) && !person.bot && !person.deactivated);
  const keptOnly = plan.people.filter((person) => waiting.has(person.name) && (person.bot || person.deactivated)).map((person) => person.name);
  if (keptOnly.length) world.print(`Kept for nobody until you invite someone to them: ${keptOnly.join(", ")} (bots and people deactivated in Slack).`);
  await inviteEachToTheirName(world, inn, { token, inACommand }, toInvite, (name) => plan.rooms.some((room) => room.room === name && room.private), invite);
  return skippedIn;
}

export async function inviteEachToTheirName(world, inn, { token, inACommand }, toInvite, isPrivate, invite) {
  if (!toInvite.length) return;
  world.print(invite ? "Invitations, one for each person, each good for one use within a week:" : "Each of these names waits for its person. Invite each one to their name (add --invite to make these now):");
  for (const person of toInvite) {
    const body = { name: person.name, label: person.name, rooms: [...person.rooms].filter(isPrivate), minutes: INVITATION_MINUTES, ...(person.tags?.length ? { tags: person.tags } : {}) };
    if (!invite) { world.print(`  ${person.name}${person.real ? ` (${person.real})` : ""}: curl -X POST ${inn}/api/invites -H "authorization: Bearer ${inACommand}" -H "content-type: application/json" -d '${JSON.stringify(body)}'`); continue; }
    const made = await ask(world, inn, token, "POST", "/api/invites", body);
    world.print(made.status === 201 ? `  ${person.name}${person.real ? ` (${person.real})` : ""}: ${made.data.link}` : `  ${person.name}: not invited: ${made.status} ${made.data.error || ""}`);
  }
}

function skipsAreRefused(world, skippedIn) {
  world.complain([
    `Skipped old lines in ${counted(skippedIn.length, "room")}: ${skippedIn.join(", ")}.`,
    "A room takes an old line only if it is no older than the newest line the room already holds, so that its lines stay in the order they were said.",
    "Those rooms already have newer lines, said in the inn or brought in before, so these lines were not brought in.",
    "Import before people start talking (see docs/slack.md), or run again with --allow-skips to accept the gap.",
  ].join("\n"));
  return SKIPS_WERE_NOT_ALLOWED;
}

export async function main(argv, world) {
  if (argv.includes("--help") || argv.includes("-h")) {
    world.print(USAGE);
    return 0;
  }
  try {
    const { words: [path, address], flags } = parse(argv);
    if (!path || (!address && !flags["dry-run"])) throw new Refusal(USAGE);
    const since = flags.since ? Date.parse(flags.since + (/^\d{4}-\d{2}-\d{2}$/.test(flags.since) ? "T00:00:00Z" : "")) : 0;
    if (Number.isNaN(since)) throw new Refusal("--since takes a date such as 2024-01-31");
    const map = flags.map ? JSON.parse(readFileSync(flags.map, "utf8")) : {};
    const plan = readExport(openExport(path), { map, only: flags.only ? flags.only.split(",").map((name) => name.trim().replace(/^#/, "")) : null, since });
    for (const room of plan.rooms) if (!ROOM_NAME.test(room.room)) throw new Refusal(`#${room.slack} has no usable room name here; name it in --map under rooms`);
    const inn = address ? address.replace(/\/+$/, "") : "";
    if (flags["dry-run"]) {
      const palette = inn && (flags["token-file"] || world.env.PONY_OWNER_TOKEN || world.env.PONY_OWNER_TOKEN_FILE) ? (await ask(world, inn, tokenFrom(world.env, flags).token, "GET", "/api/rooms")).data.reactions || DEFAULT_REACTIONS : DEFAULT_REACTIONS;
      world.print("Dry run: nothing is sent to an inn.");
      describe(world, plan, palette);
      return 0;
    }
    const token = tokenFrom(world.env, flags);
    const palette = (await ask(world, inn, token.token, "GET", "/api/rooms")).data.reactions || DEFAULT_REACTIONS;
    describe(world, plan, palette);
    const skippedIn = await bringIn(world, inn, token, plan, map, !!flags.invite);
    return skippedIn.length && !flags["allow-skips"] ? skipsAreRefused(world, skippedIn) : 0;
  } catch (trouble) {
    if (!(trouble instanceof Refusal)) throw trouble;
    world.complain(trouble.message);
    return 2;
  }
}

export const theRealWorld = () => ({
  env: process.env,
  fetch: (address, options) => fetch(address, options),
  print: (text) => console.log(text),
  complain: (text) => console.error(text),
});

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exit(await main(process.argv.slice(2), theRealWorld()));
}
