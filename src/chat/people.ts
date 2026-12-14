import { HttpError, logFault } from "../records.ts";
import { checkSubscription, applicationServerKey } from "../push.ts";
import { INNKEEPER, READS_AS_ANOTHERS_USERNAME, READS_AS_THE_INNKEEPER, displayNameWithNothingHiddenInIt, isInnkeeperName } from "../display-names.ts";
import { directory, roomStub, holderIn, nickFrom, findRoom, MODERATOR, mustHold, mustBeItsKeyOrModerator, mustNotHaveComeWithARoom, unlessTheDirectoryRunsOlderCode, ownerOnly } from "./caller.ts";

type Granted = { [nick: string]: string[] };
type Here = { nick: string; [field: string]: unknown };
type TagBody = { name?: string; tag?: string };

export async function who(env: Env, auth: Auth, { room, as }: { room?: string; as?: unknown } = {}) {
  const found = await findRoom(env, auth, room, as);
  const { here } = await roomStub(env, found.name).who();
  const granted = await directory(env).tagsByNick();
  const statuses = await directory(env).statusesByNick();
  const displayNames = await directory(env).displayNamesByNick();
  return { here: (here as Here[]).map((person) => ({ ...person, tags: tagsOf(person.nick, granted), ...(displayNames[person.nick] ? { display: displayNames[person.nick] } : {}), ...(statuses[person.nick] ? { status: statuses[person.nick] } : {}) })) };
}

export async function workspaceMembers(env: Env, auth: Auth) {
  if (auth.guest || auth.only) throw new HttpError(403, "only workspace members see the workspace roster");
  const inn = directory(env);
  const [members, tags, shownAs] = await Promise.all([
    unlessTheDirectoryRunsOlderCode(() => inn.workspaceMembers(), "the inn is between two versions and cannot list workspace members yet"),
    inn.tagsByNick(), inn.displayNamesByNick(),
  ]);
  return { members: members.map((member) => ({ ...member, tags: tagsOf(member.nick, tags), ...(shownAs[member.nick] ? { display: shownAs[member.nick] } : {}) })) };
}

const MAX_STATUS = 80;

export async function myStatus(env: Env, auth: Auth, { as }: { as?: string } = {}) {
  const nick = await nickFrom(env, auth, as);
  return { name: nick, status: (await directory(env).statusesByNick())[nick] || "" };
}

export async function setStatus(env: Env, auth: Auth, { as, status }: { as?: string; status?: unknown } = {}) {
  if (auth.guest) throw new HttpError(403, "guests share one key and keep no status; ask the innkeeper for a key");
  const nick = await nickFrom(env, auth, as);
  const words = String(status ?? "").replaceAll("\u0000", "").replace(/\s+/g, " ").trim();
  if (words.length > MAX_STATUS) throw new HttpError(400, `a status is up to ${MAX_STATUS} characters`);
  await directory(env).setStatus({ nick, holder: holderIn(auth), status: words });
  return { name: nick, status: words };
}

const MAX_DISPLAY_NAME = 40;

export async function myDisplayName(env: Env, auth: Auth, { as }: { as?: string } = {}) {
  const nick = await nickFrom(env, auth, as);
  return { name: nick, display: (await directory(env).displayNamesByNick())[nick] || "" };
}

export async function setDisplayName(env: Env, auth: Auth, { as, display, name }: { as?: string; display?: unknown; name?: string } = {}) {
  if (auth.guest) throw new HttpError(403, "guests share one key and keep no display name; ask the innkeeper for a key");
  const nick = await nickFrom(env, auth, as);
  const words = displayNameWithNothingHiddenInIt(display);
  if (words.length > MAX_DISPLAY_NAME) throw new HttpError(400, `a display name is up to ${MAX_DISPLAY_NAME} characters`);
  const another = String(name || "").toLowerCase();
  if (another && another !== nick) return clearDisplayNameOfAnother(env, auth, another, words);
  const refusedBecause = await directory(env).setDisplayName({ nick, holder: holderIn(auth), display: words });
  if (refusedBecause) throw new HttpError(refusedBecause === READS_AS_ANOTHERS_USERNAME || refusedBecause === READS_AS_THE_INNKEEPER ? 409 : 400, refusedBecause);
  return { name: nick, display: words };
}

async function clearDisplayNameOfAnother(env: Env, auth: Auth, name: string, words: string) {
  if (words) throw new HttpError(403, "a display name is set only under its own name; a moderator or the innkeeper may clear another's, never set it");
  await mustBeItsKeyOrModerator(env, auth, name, "clearing another key's display name");
  if (!(await directory(env).clearDisplayName(name))) throw new HttpError(404, "that name has no display name");
  return { name, display: "" };
}

const TAG_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
const tagsOf = (nick: string, granted: Granted): string[] => (isInnkeeperName(nick) ? [INNKEEPER] : granted[nick] || []);

export async function listTags(env: Env, auth: Auth) {
  const granted: Granted = await directory(env).tagsByNick();
  if (!auth.only) return { tags: granted };
  const inItsRoom: Set<string> = await roomStub(env, auth.only).nicksSeenSince(0);
  return { tags: Object.fromEntries(Object.entries(granted).filter(([nick]) => inItsRoom.has(nick))) };
}

async function taggableHolder(env: Env, body: TagBody) {
  const nick = String(body.name || "");
  const tag = String(body.tag || "").toLowerCase();
  if (!TAG_NAME.test(tag) || tag === INNKEEPER) throw new HttpError(400, "a tag is 1-24 characters: a-z, 0-9 and -; innkeeper is not one you can grant");
  if (isInnkeeperName(nick)) throw new HttpError(400, "the innkeeper holds every tag already");
  const holder: string | undefined = (await directory(env).personNamed(nick))?.holder;
  if (!holder) throw new HttpError(404, "nobody holds that name");
  if (holder === "guest") throw new HttpError(400, "guests share one key; give them a key of their own first");
  if (holder === "owner") throw new HttpError(400, "the innkeeper holds every tag already");
  return { holder, tag, nick };
}

export async function grantTag(env: Env, auth: Auth, body: TagBody = {}) {
  ownerOnly(auth);
  const { holder, tag, nick } = await taggableHolder(env, body);
  await directory(env).grantTag({ holder, tag, by: auth.label });
  return { name: nick, tag, granted: true };
}

export async function revokeTag(env: Env, auth: Auth, body: TagBody = {}) {
  ownerOnly(auth);
  const { holder, tag, nick } = await taggableHolder(env, body);
  return { name: nick, tag, revoked: await directory(env).revokeTag({ holder, tag }) };
}

export type Removal = { by: string; at: number; names: string[] };

export async function tellOfRemoval(env: Env, removal: Removal, rooms: string[]): Promise<string[]> {
  const untold: string[] = [];
  for (const room of removal.names.length ? rooms : []) {
    await roomStub(env, room).sayWhoWasRemoved({ room, nick: removal.by, names: removal.names, since: removal.at }).catch((error: unknown) => { logFault(error, "TELL", "removal"); untold.push(room); });
  }
  return untold;
}

export async function removeSomeone(env: Env, auth: Auth, { as, name }: { as?: string; name?: string }) {
  await mustHold(env, auth, [MODERATOR], "removing someone from the inn");
  mustNotHaveComeWithARoom(auth, "removes nobody from the inn");
  const nick = await nickFrom(env, auth, as);
  const leaving = String(name || "").toLowerCase();
  const holder: string | undefined = isInnkeeperName(leaving) ? "owner" : (await directory(env).personNamed(leaving))?.holder;
  if (!holder) throw new HttpError(404, "nobody holds that name");
  if (holder === "owner") throw new HttpError(403, "nobody removes the innkeeper");
  if (holder === "guest") throw new HttpError(400, "guests share one key, so there is no key of their own to end");
  if (holder === holderIn(auth)) throw new HttpError(403, "nobody removes themselves; the innkeeper ends a key that is no longer wanted");
  const removal: Removal = await directory(env).removeFromTheInn({ holder, by: nick });
  const openRooms: RoomRow[] = removal.names.length ? await directory(env).listRooms() : [];
  const untold = await tellOfRemoval(env, removal, openRooms.map((room) => room.name));
  if (untold.length) throw new HttpError(503, `${leaving} is removed and their key is refused, but ${untold.length === 1 ? "a room" : `${untold.length} rooms`} could not be told; remove them again to tell the rest`);
  return { removed: leaving, by: removal.by, at: removal.at };
}

export const pushKey = async (env: Env) => ({ key: await applicationServerKey(env) });

export async function subscribePush(env: Env, auth: Auth, { as, subscription }: { as?: string; subscription?: unknown } = {}) {
  if (auth.guest) throw new HttpError(403, "guests cannot subscribe; ask the innkeeper for a key");
  const nick = await nickFrom(env, auth, as);
  await directory(env).addPush({ ...checkSubscription(subscription), nick, holder: auth.label });
  return { subscribed: nick };
}

export async function unsubscribePush(env: Env, auth: Auth, { as, endpoint }: { as?: string; endpoint?: unknown } = {}) {
  return { unsubscribed: await directory(env).dropPush(await nickFrom(env, auth, as), String(endpoint || "")) };
}
