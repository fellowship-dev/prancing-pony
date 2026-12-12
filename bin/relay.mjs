#!/usr/bin/env node
const FLAGS_WITH_A_VALUE = ["--every", "--rooms"];
const FLAGS = [...FLAGS_WITH_A_VALUE, "--once"];
const words = process.argv.slice(2).flatMap((word) => {
  const equals = word.indexOf("=");
  return FLAGS_WITH_A_VALUE.includes(word.slice(0, Math.max(equals, 0))) ? [word.slice(0, equals), word.slice(equals + 1)] : [word];
});
const [first, second] = words.filter((word, at) => !word.startsWith("--") && !FLAGS_WITH_A_VALUE.includes(words[at - 1]));
const flag = (name, otherwise) => { const at = words.indexOf("--" + name); return at >= 0 ? words[at + 1] : otherwise; };
const everySeconds = Number(flag("every", "5"));
const once = words.includes("--once");
const DM_ROOM_PREFIX = "dm-";
const onlyRooms = words.includes("--rooms") ? String(flag("rooms") || "").split(",").map((name) => name.trim().replace(/^#/, "")).filter(Boolean) : null;
const namedNoRoom = onlyRooms && (!onlyRooms.length || onlyRooms.some((name) => name.startsWith("--")));
const notFlags = words.filter((word) => word.startsWith("--") && !FLAGS.includes(word));

if (notFlags.length) console.error(`${notFlags.join(", ")}: not a flag the relay knows, so it does not start`);
if (!first || !second || namedNoRoom || notFlags.length || !process.env.RELAY_KEY_A || !process.env.RELAY_KEY_B) {
  console.error("usage: RELAY_KEY_A=<innkeeper token of A> RELAY_KEY_B=<innkeeper token of B> relay <address of A> <address of B> [--every 5] [--once] [--rooms <room>,<room>]");
  process.exit(2);
}

const directMessagesNamed = (onlyRooms || []).filter((name) => name.startsWith(DM_ROOM_PREFIX));
if (directMessagesNamed.length) {
  console.error(`${directMessagesNamed.join(", ")}: direct messages are never carried, named or not; they stay on the host where they were said. Name only rooms in --rooms`);
  process.exit(2);
}

const hosts = [
  { address: first.replace(/\/+$/, ""), key: process.env.RELAY_KEY_A, carriedUpTo: new Map() },
  { address: second.replace(/\/+$/, ""), key: process.env.RELAY_KEY_B, carriedUpTo: new Map() },
];

async function ask(host, method, path, body) {
  const answer = await fetch(host.address + path, {
    method,
    headers: { authorization: "Bearer " + host.key, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await answer.json().catch(() => ({}));
  return { status: answer.status, data };
}

async function sameInn() {
  const ids = await Promise.all(hosts.map(async (host) => JSON.parse((await ask(host, "GET", "/api/info")).data.manifest).inn));
  if (ids[0] !== ids[1]) throw new Error(`these are two different inns (${ids[0]} and ${ids[1]}); a relay only joins hosts started with the same INN_KEY`);
  return ids[0];
}

const signedFields = ({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref });

const MOST_AN_IMPORT_TAKES = 500;
const MOST_EVENTS_A_READ_RETURNS = 500;

async function hand(to, room, records) {
  let added = 0;
  for (let from = 0; from < records.length; from += MOST_AN_IMPORT_TAKES) {
    const taken = await ask(to, "POST", `/api/rooms/${room.name}/import`, { records: records.slice(from, from + MOST_AN_IMPORT_TAKES).map(signedFields) });
    if (taken.status !== 200) throw new Error(`${to.address} would not take ${room.name}: ${taken.status} ${JSON.stringify(taken.data)}`);
    if (taken.data.rejected) console.error(`${to.address} refused ${taken.data.rejected} records of ${room.name}`);
    added += taken.data.added;
  }
  return added;
}

async function asItWasSigned(from, room, line) {
  if (line.deleted) return null;
  if (!line.edited) return line;
  const kept = await ask(from, "GET", `/api/rooms/${room.name}/messages/${line.seq}/history`);
  if (kept.status !== 200) throw new Error(`${from.address} would not give the first words of line ${line.seq} in ${room.name}: ${kept.status} ${JSON.stringify(kept.data)}`);
  const [first] = kept.data.versions;
  return first ? { ...line, body: first.body } : null;
}

async function carryRoom(from, to, room) {
  let carried = 0;
  for (;;) {
    const after = from.carriedUpTo.get(room.name) || 0;
    const page = await ask(from, "GET", `/api/rooms/${room.name}/messages?after=${after}&limit=200`);
    if (page.status !== 200) throw new Error(`${from.address} would not be read in ${room.name}: ${page.status} ${JSON.stringify(page.data)}`);
    const signed = (record) => record.id && record.sig;
    const signedLines = page.data.messages.filter(signed);
    const lines = (await Promise.all(signedLines.map((line) => asItWasSigned(from, room, line)))).filter(Boolean);
    const events = (page.data.events || []).filter(signed);
    if (!signedLines.length && !events.length) return carried;
    carried += await hand(to, room, lines);
    carried += await hand(to, room, events);
    const eventsWereCutShort = (page.data.events || []).length >= MOST_EVENTS_A_READ_RETURNS;
    const reached = eventsWereCutShort ? Math.max(...page.data.events.map((event) => event.seq)) : page.data.last;
    if (!(reached > after)) return carried;
    from.carriedUpTo.set(room.name, reached);
  }
}

async function roomsOf(host) {
  const listed = await ask(host, "GET", "/api/rooms");
  if (listed.status !== 200 || !listed.data.owner) throw new Error(`${host.address} did not take the key as its innkeeper's: ${listed.status}`);
  return listed.data.rooms.filter((room) => !room.goal && !room.dm);
}

const isToBeCarried = (room) => !onlyRooms || onlyRooms.includes(room.name);

async function round() {
  let carried = 0;
  const found = new Set();
  for (const [from, to] of [hosts, [...hosts].reverse()]) {
    const there = new Set((await roomsOf(to)).map((room) => room.name));
    for (const room of (await roomsOf(from)).filter(isToBeCarried)) {
      found.add(room.name);
      if (!there.has(room.name)) {
        const opened = await ask(to, "POST", "/api/rooms", { name: room.name, topic: room.topic, visibility: room.visibility });
        if (opened.status !== 201 && opened.status !== 409) throw new Error(`${to.address} would not open ${room.name}: ${opened.status}`);
      }
      carried += await carryRoom(from, to, room);
    }
  }
  return { carried, onNeitherHost: (onlyRooms || []).filter((name) => !found.has(name)) };
}

const inn = await sameInn();
console.log(`relaying ${onlyRooms ? onlyRooms.join(", ") + " of " : ""}${inn} between ${hosts[0].address} and ${hosts[1].address}`);
let saidToBeOnNeitherHost = [];
for (;;) {
  try {
    const { carried, onNeitherHost } = await round();
    if (carried) console.log(`carried ${carried} records`);
    for (const name of onNeitherHost.filter((missing) => !saidToBeOnNeitherHost.includes(missing))) {
      console.error(`neither host has a room named ${name} that a relay carries, so nothing is carried for it: check the name in --rooms (a bounded room is never carried)`);
    }
    saidToBeOnNeitherHost = onNeitherHost;
    if (once && onNeitherHost.length) process.exit(1);
  } catch (trouble) {
    console.error(String(trouble.message || trouble));
    if (once) process.exit(1);
  }
  if (once) break;
  await new Promise((resume) => setTimeout(resume, everySeconds * 1000));
}
