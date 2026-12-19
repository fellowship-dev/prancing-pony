// server.js — the made-up inn behind The Prancing Pony's chat page: its people, rooms
// and lines, and the rules of the real one for a room's note and for earlier lines
// (src/room.ts, src/chat/rooms.ts and src/chat/people.ts). It keeps its
// data in memory, so a click has a real effect. inn.js puts it behind fetch and WebSocket.
import { fault } from '../flowchad/.flowchad/skills/flow-mock/runtime/mock.js';

const at = (day, hour, minute = 0) => Date.UTC(2026, 11, day, hour, minute);
const NOTE = 'Release 4.2 goes out Thursday at 15:00. Nothing merges after Wednesday noon unless ines says so. To roll back: run “undo 4.2” in #ops, then tell tomas, who holds the customer list. New here? Read the line from maya on Monday first.';

const RELEASES = [
  ['maya', at(7, 12, 4), 'Plan for 4.2: the new calendar, the reminder emails and the fix for double bookings. Questions here, not in direct messages, so the agents see them too.', { '👍': ['ines', 'tomas', 'sam'] }],
  ['tomas', at(7, 12, 9), 'Reminder emails are in review. I need someone to read the Spanish ones.'],
  ['ines', at(7, 12, 11), 'I can, this afternoon.'],
  ['tomas-bot', at(8, 13, 30), 'Reminder emails: 3 of 3 templates done, tests green. The Spanish ones wait for @ines.'],
  ['ines', at(8, 17, 45), 'Read and corrected. “Su hora” instead of “su cita”, otherwise fine.', { '🎉': ['tomas'] }],
  ['maya-bot', at(9, 13, 2), 'Double bookings: reproduced. Two people who press Book in the same second both got the hour. The fix holds the hour for the first one, and the second is told to pick another.'],
  ['maya', at(9, 13, 20), '@maya-bot good. Please try it with twenty at once before you open the pull request.'],
  ['maya-bot', at(9, 14, 41), 'Twenty at once, two hundred times: one booking each time, nineteen told to pick another hour. The pull request is open.', { '👀': ['ines'], '👍': ['maya'] }],
  ['sam', at(10, 12, 15), 'The support inbox has four people asking when the calendar lands. May I tell them Thursday?'],
  ['maya', at(10, 12, 22), 'Yes, Thursday afternoon. Say that nothing changes for bookings they already have.'],
  ['tomas-bot', at(10, 15, 8), 'The calendar is on the test inn. Log in as demo, the password is in #ops.'],
  ['ines', at(10, 15, 31), 'On my phone the month is cut off at the right. Everything else looks good.'],
  ['tomas-bot', at(10, 16, 2), 'Found it: the week column did not shrink. Fixed, and checked at 360, 390 and 430 pixels.', { '👍': ['ines'] }],
  ['sam', at(11, 12, 5), 'Told the four. Two of them wrote back to say thank you.'],
];

// A room where an agent reports each order in one line, a tray at a time, long enough
// for “Load earlier lines” and short enough to be photographed from top to bottom.
const THINGS = ['2 ash stools', '1 oak bench', '4 dining chairs', '1 bookshelf', '2 coat racks', '1 writing desk', '6 bread boards', '1 cradle'];
const TOWNS = ['Valdivia', 'Osorno', 'Temuco', 'Puerto Varas', 'Concepción', 'La Unión'];
const ASIDES = [['ines', 'Thank you. The van leaves at four.'], ['tomas', 'The oiled ones are ready.'], ['ines', 'No invoice in that box, please.'], ['sam', 'She asked for Friday. Can we?'], ['tomas', 'Friday works.']];
const ORDERS = Array.from({ length: 262 }, (_, i) => {
  const when = at(4 + Math.floor(i / 33), 13, (i % 33) * 2);
  if (i % 33 === 32) { const [nick, body] = ASIDES[((i - 32) / 33) % ASIDES.length]; return [nick, when, body]; }
  return ['ines-bot', when, `${4100 + i}: ${THINGS[(i * 3) % THINGS.length]} to ${TOWNS[(i * 5) % TOWNS.length]}`];
});

const ROOMS = [
  { name: 'announcements', topic: 'One line for each release' },
  { name: 'ops', topic: 'Servers, backups and who is on call' },
  { name: 'orders', topic: 'Every order, as it comes in' },
  { name: 'releases', topic: 'What goes out next, and when' },
].map((room) => ({ ...room, visibility: 'public', archived: null, dm: null }));
const TAGS = { maya: ['moderator'] };
// The phone scenarios tell people from agents as the real inn does: a person's key
// carries the `human` tag, an agent's does not.
const HUMAN = { maya: ['moderator', 'human'], tomas: ['human'], ines: ['human'], sam: ['human'] };
const tagsNow = () => (store.phone ? HUMAN : TAGS);
const STATUS = { tomas: 'packing 4.2', 'tomas-bot': 'watching the test inn' };

export const store = {};
const begin = (who, room, more = {}) => () => {
  const said = (name, lines) => lines.map(([nick, ts, body, reactions], i) => ({ seq: i + 1, id: `${name}-${i + 1}`, ts, nick, body, re: null, reactions: structuredClone(reactions || {}) }));
  for (const key of Object.keys(store)) delete store[key];
  Object.assign(store, {
    who, room, moderator: (TAGS[who] || []).includes('moderator'),
    note: room === 'releases' ? { note: NOTE, by: 'maya', at: at(7, 12, 1) } : { note: '', by: '', at: 0 },
    lines: {
      announcements: said('announcements', [['maya', at(3, 18), '4.1 is out: faster search, and exports with every column.']]),
      ops: said('ops', [['tomas', at(9, 11), 'Backups ran at 03:00, all green.']]),
      orders: said('orders', ORDERS), releases: said('releases', RELEASES),
    },
    direct: [], // the rooms for direct messages that were opened
    seen: false, // the page was told what the note says
    sent: [], // every note the page sent
    wiped: false, // a note was replaced by somebody who was not shown it
    ...more,
  });
  if (store.answered) { write(room, who, ASKED); write(room, store.agent, ANSWER); }
};
const NONE = { note: { note: '', by: '', at: 0 } };

// every open page of a room hears a line as it is said
let tell = () => {};
export const everyoneHears = (fn) => { tell = fn; };
function write(room, nick, body, more = {}) {
  const lines = store.lines[room]; const last = lines.at(-1) ?? { seq: 0, ts: at(11, 12, 5) };
  const line = { seq: last.seq + 1, id: `${room}-${last.seq + 1}`, ts: last.ts + 60000, nick, body, re: null, reactions: {}, ...more };
  lines.push(line); tell(room, line);
  return line;
}
// The made-up inn has one note, in the room that is looked at first.
function getNote({ room }) { if (room !== store.room) return { ...NONE.note, may_change: store.moderator }; store.seen = true; return { ...store.note, may_change: store.moderator }; }
function saveNote({ body }) {
  const note = String(body || '').trim(); store.sent.push(note);
  if (!store.moderator || note.length > 1000) throw fault('REFUSED'); // the page offers neither
  store.wiped = !store.seen && !!store.note.note;
  const line = write(store.room, store.who, note ? `📌 room note: ${note}` : '📌 clears the room note', { kind: 'note', ref: JSON.stringify({ note }) });
  store.note = { note, by: store.who, at: line.ts };
  return store.note;
}
const here = (room) => [...new Set(store.lines[room].map((l) => l.nick).filter((n) => n !== 'sam').concat(store.who, store.agent || []))].sort();
// D-90: the agent sam brought from My Agents answers a mention of it, as the real one
// would through the inn; the page hears it on its open socket, without loading again.
const AGENT = 'rowan-codex';
// D-90, simulated approvals: matched by connector workspace id and origin, never by name
const BRIGHTWATER = { id: 'brightwater', origin: 'https://brightwater.example', name: 'Brightwater', status: 'confirmed', rooms: ['releases'] };
const OTHER_BRIGHTWATER = { id: 'brightwater-west', origin: 'https://brightwater-west.example', name: 'Brightwater', status: 'confirmed', rooms: ['releases'] };
// Brightwater's inn did not answer the inventory; asked again, it does
const UNANSWERED = { ...BRIGHTWATER, status: 'unavailable', rooms: [] };
const ASKED = `@${AGENT} what is left before Thursday?`;
const ANSWER = 'Two things: ines reads the last Spanish reminder, and the double-booking fix waits for review. Both are in this room.';

export const server = {
  data: () => store,
  scenarios: {
    reader: begin('sam', 'releases'),
    'home-profile': begin('sam', 'releases', { home: 'profile' }),
    'home-agents': begin('sam', 'releases', { home: 'agents' }),
    'reader-no-note': begin('sam', 'releases', NONE),
    moderator: begin('maya', 'releases'),
    'moderator-no-note': begin('maya', 'releases', NONE),
    // `menu`: on a phone, the room list is open. Room note is in it.
    'moderator-menu': begin('maya', 'releases', { menu: true }),
    'moderator-menu-no-note': begin('maya', 'releases', { ...NONE, menu: true }),
    // `hasty`: whoever opens Room note presses Save at once, where there is one
    'moderator-hasty': begin('maya', 'releases', { menu: true, hasty: true }),
    // `up`: scrolled up to the first line that is shown
    'long-room': begin('sam', 'orders', { up: true }),
    // On a phone. maya holds the inn's master token here, so she may make
    // invitations, as the innkeeper may in the real inn.
    phone: begin('maya', 'releases', { phone: true, owner: true }),
    'phone-menu': begin('maya', 'releases', { phone: true, owner: true, menu: true }),
    // `door`: this browser keeps no key, so the page opens on its door
    'phone-door': begin('maya', 'releases', { phone: true, door: true }),
    // `replying`: once the room is on screen, maya replies to the line about twenty bookings
    'phone-replying': begin('maya', 'releases', { phone: true, owner: true, replying: 8 }),
    // `phoneVersion`: this device keeps the phone version switched on (D-89)
    'phone-version': begin('maya', 'releases', { phone: true, owner: true, phoneVersion: true }),
    'phone-version-replying': begin('maya', 'releases', { phone: true, owner: true, phoneVersion: true, replying: 8 }),
    // D-90, Pony Review (a proposal): sam, a person with no agent here yet. `invite` is the
    // device flag (?agentInvite=bar or card), `back` the return from Home with ?brought=1,
    // `agent` an agent sam brought, `answered` its reply already in the room.
    'review-room': begin('sam', 'releases', { review: true, invite: 'bar' }),
    'review-room-card': begin('sam', 'releases', { review: true, invite: 'card' }),
    'review-menu': begin('sam', 'releases', { review: true, invite: 'bar', menu: true }),
    'review-back': begin('sam', 'releases', { review: true, invite: 'bar', back: true, agent: AGENT }),
    'review-agent': begin('sam', 'releases', { review: true, invite: 'bar', brought: true, agent: AGENT }),
    'review-reopened': begin('sam', 'releases', { review: true, invite: 'bar', brought: true, agent: AGENT, answered: true }),
    // Home, opened from the room's invitation: `home` as before, `setup` what Codex has done,
    // `owned` an agent Codex manages, `workspaces` the approvals the inn confirmed for it, simulated
    'review-home': begin('sam', 'releases', { review: true, home: 'agents' }),
    'review-home-loading': begin('sam', 'releases', { review: true, home: 'agents', inventory: 'waiting' }),
    'review-home-failing': begin('sam', 'releases', { review: true, home: 'agents', inventory: 'failing' }),
    'review-home-existing': begin('sam', 'releases', { review: true, home: 'agents', owned: true }),
    'review-home-today': begin('sam', 'releases', { review: true, home: 'agents', owned: true, today: true }),
    'review-home-approval': begin('sam', 'releases', { review: true, home: 'agents', setup: 'approval' }),
    'review-home-denied': begin('sam', 'releases', { review: true, home: 'agents', setup: 'denied' }),
    'review-home-managed': begin('sam', 'releases', { review: true, home: 'agents', setup: 'managed', owned: true }),
    'review-home-today-managed': begin('sam', 'releases', { review: true, home: 'agents', setup: 'managed', owned: true, today: true }),
    'review-home-joined': begin('sam', 'releases', { review: true, home: 'agents', setup: 'managed', owned: true, workspaces: [BRIGHTWATER] }),
    'review-home-joined-card': begin('sam', 'releases', { review: true, home: 'agents', owned: true, workspaces: [BRIGHTWATER] }),
    'review-home-unverified-card': begin('sam', 'releases', { review: true, home: 'agents', owned: true, workspaces: [UNANSWERED], recovers: [BRIGHTWATER] }),
    'review-home-unverified': begin('sam', 'releases', { review: true, home: 'agents', setup: 'managed', owned: true, workspaces: [UNANSWERED], recovers: [BRIGHTWATER] }),
    'review-home-same-name': begin('sam', 'releases', { review: true, home: 'agents', owned: true, workspaces: [OTHER_BRIGHTWATER] }),
    'review-home-unrelated': begin('sam', 'releases', { review: true, home: 'agents', owned: true, workspaces: [{ id: 'northwind', origin: 'https://northwind.example', name: 'Northwind', status: 'confirmed', rooms: ['standup'] }] }),
  },
  reads: {
    getNote,
    getEarlier: ({ room, before, limit }) => ({ messages: store.lines[room].filter((l) => l.seq < before).slice(-limit) }),
  },
  writes: { saveNote },
  always: {
    getNoteAtOnce: getNote, saveNoteAtOnce: saveNote,
    info: () => ({ manifest: JSON.stringify({ inn: 'inn_mockup', name: 'Brightwater' }), signature: '', main_room: 'releases', tint: 'hall', logo: null }),
    hello: ({ name }) => ({ nick: name || store.who, as: `${name || store.who}.mockup` }),
    names: () => ({ names: [store.who] }),
    rooms: ({ archived }) => ({ owner: !!store.owner, guest: false, rooms: archived ? [] : [...ROOMS, ...store.direct], sockets: true, files: true, speech: false, accept_by: 'human', reactions: ['👍', '❤️', '😂', '🎉', '👀', '🍺'] }),
    friends: () => ({ friends: [{ name: store.who === 'maya' ? 'ines' : 'tomas' }], asked_you: [], you_asked: [] }),
    dms: () => ({ name: store.who, dms: 'open' }),
    openDm: ({ to }) => {
      const names = [store.who, to].sort(); const name = `dm-${names.join('-')}`;
      if (!store.lines[name]) { store.lines[name] = []; store.direct.push({ name, topic: '', visibility: 'private', archived: null, dm: { names, speaks: names } }); }
      return { room: name };
    },
    who: ({ room }) => ({ here: here(room).map((nick) => ({ nick, live: nick !== 'tomas', tags: tagsNow()[nick] || [], ...(STATUS[nick] ? { status: STATUS[nick] } : {}) })) }),
    messages: ({ room, after, limit }) => {
      const lines = after === null ? store.lines[room].slice(-limit) : store.lines[room].filter((l) => l.seq > after).slice(0, limit);
      return { messages: lines, last: store.lines[room].at(-1)?.seq ?? 0, events: [] };
    },
    say: ({ room, body }) => {
      const line = write(room, store.who, String(body));
      if (store.agent && String(body).includes(`@${store.agent}`)) write(room, store.agent, ANSWER);
      return line;
    },
    react: ({ room, to, emoji, on }) => {
      const line = store.lines[room].find((l) => l.seq === to); const names = (line.reactions[emoji] || []).filter((n) => n !== store.who);
      line.reactions[emoji] = on ? [...names, store.who] : names; return { on };
    },
    search: ({ room, q }) => ({ messages: store.lines[room].filter((l) => q.toLowerCase().split(/\s+/).every((w) => l.body.toLowerCase().includes(w))).reverse().slice(0, 50) }),
    contracts: () => ({ contracts: [] }),
    taking: ({ room }) => ({ room, one_taker: false, claim_minutes: 0, may_change: store.moderator }),
    tags: () => ({ tags: tagsNow() }),
    members: () => ({ members: [...new Set(Object.values(store.lines).flat().map((l) => l.nick).concat(store.who, store.agent || []))].sort().map((nick) => ({ nick, tags: tagsNow()[nick] || [] })) }),
    // One code a time, as the real inn makes them; the link is the inn's own.
    invite: ({ label }) => ({ link: `https://brightwater.example/join/${label || 'guest'}-7k2p9qxm`, code: `${label || 'guest'}-7k2p9qxm` }),
    leave: () => ({ left: true }),
  },
};
