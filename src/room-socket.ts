export type RateLimits = { limiter: string; perMinute: number; keyLimiter: string; keyPerMinute: number };
export type SocketAtTheDoor = RateLimits & { room: string; nick: string; keyHash: string; answers: string; after: string | null };
export type SocketTheRoomIsTold = RateLimits & { room: string | null; nick: string; keyHash: string | null; answers: string | null; after: string | null };
export type SocketTheRoomKeeps = RateLimits & { room: string | null; nick: string; keyHash: string | null; caughtUpTo?: number };

export const LINES_A_MINUTE_WHEN_THE_DOOR_SAYS_NONE = 30;

const ROOM = "x-pony-room";
export const NICK = "x-pony-nick";
export const HOLDER = "x-pony-holder";
export const KEY_HASH = "x-pony-key-hash";
export const ANSWERS = "x-pony-answers-protocol";
const LIMITER = "x-pony-limiter";
const RATE = "x-pony-rate";
const KEY_LIMITER = "x-pony-key-limiter";
const KEY_RATE = "x-pony-key-rate";
const AFTER = "x-pony-after";
const THE_KEY_RODE_HERE = "sec-websocket-protocol";

export function toldToTheRoom(knocked: Headers, socket: SocketAtTheDoor): Headers {
  const headers: Headers = new Headers(knocked);
  headers.delete(THE_KEY_RODE_HERE);
  headers.set(ROOM, socket.room);
  headers.set(NICK, socket.nick);
  headers.set(KEY_HASH, socket.keyHash);
  headers.set(ANSWERS, socket.answers);
  headers.set(KEY_LIMITER, socket.keyLimiter);
  headers.set(KEY_RATE, String(socket.keyPerMinute));
  headers.set(LIMITER, socket.limiter);
  headers.set(RATE, String(socket.perMinute));
  headers.delete(AFTER);
  if (socket.after != null) headers.set(AFTER, socket.after);
  return headers;
}

export function socketTheRoomIsTold(request: Request): SocketTheRoomIsTold | null {
  const told = (name: string): string | null => request.headers.get(name);
  const nick: string | null = told(NICK);
  if (told("upgrade") !== "websocket" || !nick) return null;
  return {
    room: told(ROOM),
    nick,
    keyHash: told(KEY_HASH),
    answers: told(ANSWERS),
    after: told(AFTER),
    limiter: told(LIMITER) || nick,
    perMinute: Number(told(RATE)) || LINES_A_MINUTE_WHEN_THE_DOOR_SAYS_NONE,
    keyLimiter: told(KEY_LIMITER) || "",
    keyPerMinute: Number(told(KEY_RATE)) || 0,
  };
}

export function keptWithTheSocket({ answers, after, ...kept }: SocketTheRoomIsTold, last: number): SocketTheRoomKeeps {
  return { ...kept, ...(after == null ? {} : { caughtUpTo: last }) };
}
