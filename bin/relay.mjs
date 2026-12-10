#!/usr/bin/env node
const [first, second] = process.argv.slice(2).filter((word) => !word.startsWith("--"));
const flag = (name, otherwise) => { const at = process.argv.indexOf("--" + name); return at > 0 ? process.argv[at + 1] : otherwise; };
const everySeconds = Number(flag("every", "5"));
const once = process.argv.includes("--once");
const roomsFlag = flag("rooms", "");
const wantedRooms = roomsFlag ? new Set(roomsFlag.split(",").map((name) => name.trim()).filter(Boolean)) : null;

if (!first || !second || !process.env.RELAY_KEY_A || !process.env.RELAY_KEY_B) {
  console.error("usage: RELAY_KEY_A=<innkeeper token of A> RELAY_KEY_B=<innkeeper token of B> relay <address of A> <address of B> [--every 5] [--once] [--rooms room1,room2]");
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

async function carryRoom(from, to, room) {
  let carried = 0;
  for (;;) {
    const after = from.carriedUpTo.get(room.name) || 0;
    const page = await ask(from, "GET", `/api/rooms/${room.name}/messages?after=${after}&limit=200`);
    if (page.status !== 200) throw new Error(`${from.address} would not be read in ${room.name}: ${page.status} ${JSON.stringify(page.data)}`);
    const signed = (record) => record.id && record.sig;
    const lines = page.data.messages.filter(signed);
    const events = (page.data.events || []).filter(signed);
    if (!lines.length && !events.length) return carried;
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
  return listed.data.rooms.filter((room) => !room.goal && (!wantedRooms || wantedRooms.has(room.name)));
}

async function round() {
  let carried = 0;
  for (const [from, to] of [hosts, [...hosts].reverse()]) {
    const there = new Set((await roomsOf(to)).map((room) => room.name));
    for (const room of await roomsOf(from)) {
      if (!there.has(room.name)) {
        const opened = await ask(to, "POST", "/api/rooms", { name: room.name, topic: room.topic, visibility: room.visibility });
        if (opened.status !== 201 && opened.status !== 409) throw new Error(`${to.address} would not open ${room.name}: ${opened.status}`);
      }
      carried += await carryRoom(from, to, room);
    }
  }
  return carried;
}

const inn = await sameInn();
console.log(`relaying ${inn} between ${hosts[0].address} and ${hosts[1].address}`);
for (;;) {
  try {
    const carried = await round();
    if (carried) console.log(`carried ${carried} records`);
  } catch (trouble) {
    console.error(String(trouble.message || trouble));
    if (once) process.exit(1);
  }
  if (once) break;
  await new Promise((resume) => setTimeout(resume, everySeconds * 1000));
}
