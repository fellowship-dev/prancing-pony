import { HttpError, innKey, innKeyHex, sha256, signText } from "../records.ts";
import { isInnkeeperName } from "../display-names.ts";

export { HttpError, sha256 };

export const ROOM_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const MAX_BODY = 4000;

const encoder = new TextEncoder();
export const hex = (buffer: ArrayBuffer | Uint8Array): string => [...new Uint8Array(buffer as ArrayBuffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function info(env: Env) {
  const { id } = await innKey(env);
  const manifest = JSON.stringify({
    inn: id,
    name: env.INN_NAME || "The Prancing Pony",
    open: doorIsOpen(env),
    ...(isPaused(env) ? { paused: true } : {}),
    mirrors: String(env.MIRRORS || "").split(",").map((url) => url.trim()).filter(Boolean),
    signed_at: Date.now(),
  });
  return { manifest, signature: await signText(env, manifest) };
}

async function nickProof(env: Env, nick: string): Promise<string> {
  const secret = await sha256("nick:" + innKeyHex(env));
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(nick))).slice(0, 32);
}

export const asToken = async (env: Env, nick: string): Promise<string> => `${nick}.${await nickProof(env, nick)}`;

export const directory = (env: Env) => env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
export const roomStub = (env: Env, name: string) => env.ROOMS.get(env.ROOMS.idFromName(name));

export const doorIsOpen = (env: Env): boolean => env.OPEN_DOOR === "true";
export const isPaused = (env: Env): boolean => env.PAUSED === "true";

export async function authenticate(env: Env, key?: string | null, ip: string = "unknown"): Promise<Auth> {
  if (!env.OWNER_TOKEN) throw new HttpError(500, "OWNER_TOKEN is not set on this server");
  if (!key) {
    if (doorIsOpen(env)) return { owner: false, guest: true, label: "guest", rooms: [], ip };
    throw new HttpError(401, "send Authorization: Bearer <key>");
  }
  return authenticateByHash(env, await sha256(key), ip);
}

export async function authenticateByHash(env: Env, hash?: string | null, ip: string = "unknown"): Promise<Auth> {
  if (!hash) return authenticate(env, "", ip);
  if (hash === (await sha256(env.OWNER_TOKEN))) return { owner: true, label: "owner", rooms: [] };
  const found = await directory(env).checkKey(hash);
  if (!found) throw new HttpError(401, "unknown key");
  return { owner: false, label: found.label, rooms: found.rooms, ...(found.only ? { only: found.only } : {}) };
}

export const holderIn = (auth: Auth): string => (auth.owner ? "owner" : auth.guest ? "guest" : auth.label);

export async function nickFrom(env: Env, auth: Auth, as: unknown): Promise<string> {
  const text = String(as || "");
  const dot = text.lastIndexOf(".");
  const nick = text.slice(0, dot);
  if (dot < 1 || text.slice(dot + 1) !== (await nickProof(env, nick))) {
    throw new HttpError(403, "call hello first and pass the `as` value it returns");
  }
  const yours = nick.startsWith("@") ? auth.owner : !auth.owner && (await directory(env).nickBelongsTo(nick, holderIn(auth)));
  if (!yours) throw new HttpError(403, "that name is not this key's; call hello again");
  return nick;
}

export const canSee = (auth: Auth, room: RoomRow): boolean => (auth.only ? room.name === auth.only : auth.owner || room.visibility === "public" || auth.rooms.includes(room.name));

export async function findRoom(env: Env, auth: Auth, name: unknown): Promise<RoomRow> {
  const room = await directory(env).getRoom(String(name || "").replace(/^#/, ""));
  if (!room || !canSee(auth, room)) throw new HttpError(404, "no such room");
  return room;
}

export const MODERATOR = "moderator";
export const HUMAN = "human";
export const BREWER = "brewer";

export const holderFor = async (env: Env, nick: string): Promise<string> => (isInnkeeperName(nick) ? "owner" : directory(env).holderOf(nick));
export const isOfThisKey = async (env: Env, auth: Auth, nick: string): Promise<boolean> => auth.owner || (await holderFor(env, nick)) === holderIn(auth);

export async function mustHold(env: Env, auth: Auth, tags: string[], what: string): Promise<void> {
  if (auth.owner) return;
  const held: string[] = auth.guest ? [] : await directory(env).tagsOf(auth.label);
  if (!tags.some((tag) => held.includes(tag))) throw new HttpError(403, `${what} takes the ${tags.join(" or ")} tag; the innkeeper grants it`);
}

export async function mustBeItsKeyOrModerator(env: Env, auth: Auth, nick: string, what: string): Promise<void> {
  if (!(await isOfThisKey(env, auth, nick))) await mustHold(env, auth, [MODERATOR], what);
}

export const orRefuse = <Answer extends Refusable>(result: Answer): Answer => {
  if (result.error) throw new HttpError(result.status, result.error);
  return result;
};

export async function mustNotBeArchived(env: Env, room: string): Promise<void> {
  orRefuse((await roomStub(env, room).whyItIsPutAway()) || {});
}

const GUEST_LINES_PER_MINUTE_PER_ADDRESS = 10;
const LINES_PER_MINUTE_PER_NICK = 30;
const LINES_PER_MINUTE_PER_KEY = 120;
export const rateLimitFor = (auth: Auth, nick: string) => (auth.guest
  ? { limiter: "ip:" + auth.ip, perMinute: GUEST_LINES_PER_MINUTE_PER_ADDRESS, keyLimiter: "", keyPerMinute: 0 }
  : { limiter: nick, perMinute: LINES_PER_MINUTE_PER_NICK, keyLimiter: auth.owner ? "" : "key:" + auth.label, keyPerMinute: LINES_PER_MINUTE_PER_KEY });

export function ownerOnly(auth: Auth): void {
  if (!auth.owner) throw new HttpError(403, "owner only");
}
