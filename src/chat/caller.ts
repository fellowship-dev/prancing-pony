import { HttpError, innKey, innKeyHex, sha256, signText } from "../records.ts";
import { displayNameWithNothingHiddenInIt, isInnkeeperName } from "../display-names.ts";
import { DM_ROOM_PREFIX, HOME_DM_ROOM_PREFIX, holdsItsPlaceAs } from "../directory.ts";
import type { InnSettingsKept, NotifyLevel } from "../directory.ts";
import { TINTS } from "../inn-rules.ts";
import type { Tint } from "../inn-rules.ts";

export { HttpError, TINTS, sha256 };
export type { Tint };

export const ROOM_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const MAX_BODY = 4000;
const LINE_LENGTH_WHEN_UNSET = 700;

export const lineLength = (env: Env): number => {
  const set = Number(env.LINE_LENGTH);
  return Number.isInteger(set) && set >= 1 ? Math.min(set, MAX_BODY) : LINE_LENGTH_WHEN_UNSET;
};

export const whyALineIsTooLong = (env: Env, body: string): { status: number; error: string } | null =>
  (body.length > lineLength(env) ? { status: 400, error: `keep a line within ${lineLength(env)} characters: say the point, and put the rest in a file and say where` } : null);

const encoder = new TextEncoder();
export const hex = (buffer: ArrayBuffer | Uint8Array): string => [...new Uint8Array(buffer as ArrayBuffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const innName = (env: Env): string => env.INN_NAME || "The Prancing Pony";

export const MOST_AN_ABOUT_SAYS = 200;
export const aboutAsOneLine = (written: unknown): string => displayNameWithNothingHiddenInIt(written);
const aboutTheInn = (env: Env): string => aboutAsOneLine(env.INN_ABOUT).slice(0, MOST_AN_ABOUT_SAYS);

const TINT_WHEN_UNSET: Tint = "hall";
export type InnSettings = { name: string; about: string | null; tint: Tint; paused: boolean };
const isATint = (asked: unknown): asked is Tint => (TINTS as readonly unknown[]).includes(asked);
const pausedByItsSetting = (env: Env): boolean => env.PAUSED === "true";

export const innSettingsIn = (env: Env, kept: InnSettingsKept): InnSettings => ({
  name: kept.name ?? innName(env),
  about: kept.about ?? (aboutTheInn(env) || null),
  tint: isATint(kept.tint) ? kept.tint : TINT_WHEN_UNSET,
  paused: pausedByItsSetting(env) || kept.paused === "true",
});

export const INN_SETTINGS_NOT_KEPT_YET = "the inn is between two versions and keeps no settings of its own just now; ask again in a minute";
const SETTINGS_HELD_FOR_MS = 60 * 1000;
const settingsHeld = new WeakMap<Env, { kept: InnSettingsKept; until: number }>();

export function innSettingsWereKept(env: Env, kept: InnSettingsKept): InnSettingsKept {
  settingsHeld.set(env, { kept, until: Date.now() + SETTINGS_HELD_FOR_MS });
  return kept;
}

export async function innSettingsKept(env: Env): Promise<InnSettingsKept> {
  try {
    return innSettingsWereKept(env, await unlessTheDirectoryRunsOlderCode((): Promise<InnSettingsKept> => directory(env).innSettings(), INN_SETTINGS_NOT_KEPT_YET));
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return {};
  }
}

async function innSettingsHeld(env: Env): Promise<InnSettingsKept> {
  const held = settingsHeld.get(env);
  return held && held.until > Date.now() ? held.kept : innSettingsKept(env);
}

export const innNameNow = async (env: Env): Promise<string> => innSettingsIn(env, await innSettingsHeld(env)).name;

export async function info(env: Env) {
  const { id } = await innKey(env);
  const settings: InnSettings = innSettingsIn(env, await innSettingsKept(env));
  const manifest = JSON.stringify({
    inn: id,
    name: settings.name,
    ...(settings.about ? { about: settings.about } : {}),
    open: doorIsOpen(env),
    ...(settings.paused ? { paused: true } : {}),
    line_length: lineLength(env),
    mirrors: String(env.MIRRORS || "").split(",").map((url) => url.trim()).filter(Boolean),
    signed_at: Date.now(),
  });
  return { manifest, signature: await signText(env, manifest), tint: settings.tint, paused: settings.paused };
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
export const isPaused = async (env: Env): Promise<boolean> => pausedByItsSetting(env) || innSettingsIn(env, await innSettingsHeld(env)).paused;
export const onlyToLook = (peek: unknown): boolean => peek === true || peek === "1" || peek === "true";

const SIGNED_IN_AT_THE_MCP_DOOR_ONLY = "this sign-in is for the MCP door; use an access key here";

export async function authenticate(env: Env, key?: string | null, ip: string = "unknown", mcpDoor: string = ""): Promise<Auth> {
  if (!env.OWNER_TOKEN) throw new HttpError(500, "OWNER_TOKEN is not set on this server");
  if (!key) {
    if (doorIsOpen(env)) return { owner: false, guest: true, label: "guest", rooms: [], ip };
    throw new HttpError(401, "send Authorization: Bearer <key>");
  }
  return authenticateByHash(env, await sha256(key), ip, mcpDoor);
}

export async function authenticateByHash(env: Env, hash?: string | null, ip: string = "unknown", mcpDoor: string = ""): Promise<Auth> {
  if (!hash) return authenticate(env, "", ip);
  if (env.OWNER_TOKEN && hash === (await sha256(env.OWNER_TOKEN))) return { owner: true, label: "owner", rooms: [] };
  const found = await directory(env).checkKey(hash, !!mcpDoor);
  if (!found) throw new HttpError(401, "unknown key");
  if (found.oauth && !mcpDoor) throw new HttpError(403, SIGNED_IN_AT_THE_MCP_DOOR_ONLY);
  if (found.oauth && found.oauth.resource !== mcpDoor) throw new HttpError(401, "unknown key");
  return { owner: false, label: found.label, rooms: found.rooms, ...(found.only ? { only: found.only } : {}), ...(found.oauth ? { oauth: found.oauth } : {}) };
}

export const bearer = (request: Request): string => (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();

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

const theOnlyOneOf = (names: string[]): string | null => (names.length === 1 ? names[0] : null);

export async function nameAsking(env: Env, auth: Auth, as: unknown): Promise<string | null> {
  if (as == null || as === "") return auth.guest ? null : theOnlyOneOf(await directory(env).namesOf(holderIn(auth)));
  try {
    return await nickFrom(env, auth, as);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return null;
  }
}

export async function nameAsked(env: Env, auth: Auth, as: unknown): Promise<string> {
  if (auth.guest) throw new HttpError(403, "guests share one key and hold no name of their own; ask the innkeeper for a key");
  if (as != null && as !== "") return nickFrom(env, auth, as);
  const only: string | null = await nameAsking(env, auth, as);
  if (only) return auth.owner && !isInnkeeperName(only) ? "@" + only : only;
  throw (await directory(env).namesOf(holderIn(auth))).length ? new HttpError(400, "this key holds several names: say which with the `as` value hello returned") : new HttpError(409, "this key holds no name yet: say hello first");
}

export async function nameAKeyWatches(env: Env, auth: Auth, { as, name }: { as?: unknown; name?: unknown }): Promise<string> {
  const named: string = String(name ?? "");
  if (!named || (as != null && as !== "") || auth.guest) return nameAsked(env, auth, as);
  if ((await holderFor(env, named)) !== holderIn(auth)) throw new HttpError(403, "that name is not this key's");
  return named;
}

const isInItAs = (auth: Auth, room: RoomRow, nick: string | null): boolean => !auth.guest && !auth.only && holdsItsPlaceAs(holderIn(auth), room, nick);
const seesTheRoomThatIsNoDm = (auth: Auth, room: RoomRow): boolean => (auth.only ? room.name === auth.only : auth.owner || room.visibility === "public" || auth.rooms.includes(room.name));

export const roomIsInScope = (auth: Auth, name: string): boolean =>
  auth.homeRoomPrefix ? name.startsWith(auth.homeRoomPrefix) : !name.startsWith(HOME_DM_ROOM_PREFIX);

export const canSee = (auth: Auth, room: RoomRow, nick: string | null = null): boolean => {
  if (!roomIsInScope(auth, room.name)) return false;
  if (auth.homeRoomPrefix) return isInItAs(auth, room, nick);
  return room.dm ? auth.owner || isInItAs(auth, room, nick) : seesTheRoomThatIsNoDm(auth, room);
};
export const isListedFor = (auth: Auth, room: RoomRow, nick: string | null = null): boolean => canSee(auth, room, nick) && (!room.dm || isInItAs(auth, room, nick));
export const sees = async (env: Env, auth: Auth, room: RoomRow, as: unknown): Promise<boolean> => canSee(auth, room, room.dm ? await nameAsking(env, auth, as) : null);
export const isADmRoomName = (name: unknown): boolean => String(name || "").startsWith(DM_ROOM_PREFIX);
export const notifyLevelByDefault = (room: string): NotifyLevel => (isADmRoomName(room) ? "all" : "mentions");

const betweenOtherNames = (dm: DirectMessages): string => (dm.left ? "these direct messages are between other names" : "these direct messages are between two other names");
const RUNS_CODE_FROM_BEFORE_THE_METHOD = /does not implement the method|is not a function/;

export const whyNoLineIsTakenFrom = (room: RoomRow, nick: string): string => {
  if (!room.dm || room.dm.speaks.includes(nick)) return "";
  if (!room.dm.names.includes(nick)) return betweenOtherNames(room.dm);
  if (room.dm.left) return "every other name has left these direct messages, so they take no new lines";
  const other: string | undefined = room.dm.names.find((name: string): boolean => name !== nick);
  return `${other} takes no new direct messages from ${nick}: they are closed, kept to friends, or one of the two names has left its key`;
};

async function roomAndWhetherTheAskerIsInIt(env: Env, auth: Auth, name: unknown, as: unknown): Promise<{ room: RoomRow; isInIt: boolean }> {
  const roomName = String(name || "").replace(/^#/, "");
  if (!roomIsInScope(auth, roomName)) throw new HttpError(404, "no such room");
  const room: RoomRow | null = await directory(env).getRoom(roomName);
  const nick: string | null = room?.dm ? await nameAsking(env, auth, as) : null;
  if (!room || !canSee(auth, room, nick)) throw new HttpError(404, "no such room");
  return { room, isInIt: !room.dm || isInItAs(auth, room, nick) };
}

export async function findRoom(env: Env, auth: Auth, name: unknown, as?: unknown): Promise<RoomRow> {
  return (await roomAndWhetherTheAskerIsInIt(env, auth, name, as)).room;
}

export const READS_DMS_AND_CHANGES_NOTHING = "the innkeeper reads these direct messages by name and changes nothing in them: it leaves no line, reaction, note, file or step of work there, and does not set how work is taken";

export async function roomToChange(env: Env, auth: Auth, name: unknown, as?: unknown): Promise<RoomRow> {
  const { room, isInIt } = await roomAndWhetherTheAskerIsInIt(env, auth, name, as);
  if (!isInIt) throw new HttpError(403, READS_DMS_AND_CHANGES_NOTHING);
  return room;
}

export async function nickIn(env: Env, auth: Auth, room: RoomRow, as: unknown): Promise<string> {
  const nick: string = await nickFrom(env, auth, as);
  const isItsOwnPlace: boolean = !room.dm || holdsItsPlaceAs(holderIn(auth), room, nick);
  if (!isItsOwnPlace) throw new HttpError(403, `${betweenOtherNames(room.dm)}; act here as the name they are yours under`);
  return nick;
}

export async function speakerIn(env: Env, auth: Auth, room: RoomRow, as: unknown): Promise<string> {
  const nick: string = await nickIn(env, auth, room, as);
  const refusedBecause: string = whyNoLineIsTakenFrom(room, nick);
  if (refusedBecause) throw new HttpError(403, refusedBecause);
  return nick;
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
  if (result.error) throw new HttpError(result.status, result.error, result.reason ? { reason: result.reason, ...(typeof result.name === "string" ? { name: result.name } : {}) } : {});
  return result;
};

async function unlessItRunsOlderCode<Answer>(asks: () => Answer | Promise<Answer>, notReadyYet: string): Promise<Answer> {
  try {
    return await asks();
  } catch (error) {
    if (!RUNS_CODE_FROM_BEFORE_THE_METHOD.test(String(error?.message))) throw error;
    throw new HttpError(503, notReadyYet);
  }
}

export const unlessTheRoomRunsOlderCode = unlessItRunsOlderCode;
export const unlessTheDirectoryRunsOlderCode = unlessItRunsOlderCode;

export async function mustNotBeArchived(env: Env, room: string): Promise<void> {
  orRefuse((await roomStub(env, room).whyItIsPutAway()) || {});
}

const GUEST_LINES_PER_MINUTE_PER_ADDRESS = 10;
const LINES_PER_MINUTE_PER_NICK = 30;
const LINES_PER_MINUTE_PER_KEY = 120;
export const rateLimitFor = (auth: Auth, nick: string) => (auth.guest
  ? { limiter: "ip:" + auth.ip, perMinute: GUEST_LINES_PER_MINUTE_PER_ADDRESS, keyLimiter: "", keyPerMinute: 0 }
  : { limiter: nick, perMinute: LINES_PER_MINUTE_PER_NICK, keyLimiter: auth.owner ? "" : "key:" + auth.label, keyPerMinute: LINES_PER_MINUTE_PER_KEY });

export function mustNotHaveComeWithARoom(auth: Auth, does: string): void {
  if (auth.only) throw new HttpError(403, `a key that came with a room ${does}`);
}

export function ownerOnly(auth: Auth): void {
  if (!auth.owner) throw new HttpError(403, "owner only");
}
