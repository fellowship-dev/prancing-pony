import { HttpError } from "../records.ts";
import { roomStub, nickFrom, isPaused } from "./caller.ts";
import { listRooms } from "./rooms.ts";

const LINES_UNLESS_ASKED = 50;
const MOST_LINES = 200;
const THE_ROOM_RUNS_CODE_FROM_BEFORE_THE_INBOX = /does not implement the method|is not a function/;

interface InboxAsked {
  as?: unknown;
  peek?: unknown;
  limit?: unknown;
}

interface NamingLine {
  seq: number;
  ts: number;
  nick: string;
  body: string;
  [field: string]: unknown;
}

interface NamedInARoom {
  room: string;
  messages: NamingLine[];
  last: number;
  held: number | null;
  more: boolean;
  taken: number;
}

const readTo = (found: NamedInARoom): number | null => (found.taken === found.messages.length ? found.last : found.taken ? found.messages[found.taken - 1].seq : found.held);
const nextLineOf = (found: NamedInARoom): NamingLine => found.messages[found.taken];

async function namedInEveryRoom(env: Env, rooms: RoomRow[], nick: string, limit: number): Promise<NamedInARoom[]> {
  try {
    return await Promise.all(rooms.map(async (room: RoomRow): Promise<NamedInARoom> => ({ ...(await roomStub(env, room.name).namedSince({ room: room.name, nick, limit })), room: room.name, taken: 0 })));
  } catch (error) {
    if (!THE_ROOM_RUNS_CODE_FROM_BEFORE_THE_INBOX.test(String(error?.message))) throw error;
    throw new HttpError(503, "the inbox is not ready in every room of this inn yet; ask again shortly");
  }
}

export async function inbox(env: Env, auth: Auth, { as, peek, limit }: InboxAsked = {}) {
  if (auth.guest) throw new HttpError(403, "guests share one key and keep no inbox; ask the innkeeper for a key");
  const nick: string = await nickFrom(env, auth, as);
  const most: number = Math.min(Math.max(Math.floor(Number(limit)) || LINES_UNLESS_ASKED, 1), MOST_LINES);
  const rooms: RoomRow[] = (await listRooms(env, auth)).filter((room: RoomRow): boolean => !room.dm || room.dm.names.includes(nick));
  const named: NamedInARoom[] = await namedInEveryRoom(env, rooms, nick, most);
  const messages: (NamingLine & { room: string })[] = [];
  while (messages.length < most) {
    const [earliest] = named.filter((found: NamedInARoom): boolean => found.taken < found.messages.length).sort((one: NamedInARoom, other: NamedInARoom): number => nextLineOf(one).ts - nextLineOf(other).ts);
    if (!earliest) break;
    messages.push({ room: earliest.room, ...nextLineOf(earliest) });
    earliest.taken += 1;
  }
  const onlyLooks: boolean = peek === true || peek === "1" || peek === "true" || (isPaused(env) && !auth.owner);
  const moved: NamedInARoom[] = onlyLooks ? [] : named.filter((found: NamedInARoom): boolean => readTo(found) !== found.held);
  await Promise.all(moved.map((found: NamedInARoom) => roomStub(env, found.room).inboxReadTo({ nick, seq: readTo(found) })));
  return { name: nick, messages, more: named.some((found: NamedInARoom): boolean => found.more || found.taken < found.messages.length) };
}
