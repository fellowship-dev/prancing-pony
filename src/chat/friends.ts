import { HttpError } from "../records.ts";
import { DM_ROOM_PREFIX } from "../directory.ts";
import { directory, holderIn, nickFrom, orRefuse, sha256, RUNS_CODE_FROM_BEFORE_THE_METHOD } from "./caller.ts";

interface FriendAsked {
  as?: unknown;
  name?: unknown;
}

const DM_SETTINGS: string[] = ["open", "friends", "closed"];
const KEEPS_NO_FRIENDS = "keeps no friends and takes no direct messages";

const NOT_A_PERSON = { reason: "not_a_person" };

export async function personActing(env: Env, auth: Auth, as: unknown): Promise<string> {
  if (auth.guest) throw new HttpError(403, `a guest ${KEEPS_NO_FRIENDS}: guests share one key; ask the innkeeper for a key`, NOT_A_PERSON);
  if (auth.only) throw new HttpError(403, `a key that came with a room ${KEEPS_NO_FRIENDS}`, NOT_A_PERSON);
  return nickFrom(env, auth, as);
}

const named = (name: unknown): string => String(name || "").toLowerCase();

export async function listFriends(env: Env, auth: Auth, { as }: FriendAsked = {}) {
  const nick: string = await personActing(env, auth, as);
  return { name: nick, ...(await directory(env).friendsOf(nick)) };
}

export async function askFriend(env: Env, auth: Auth, { as, name }: FriendAsked = {}) {
  const nick: string = await personActing(env, auth, as);
  return orRefuse(await directory(env).askToBeFriends({ nick, name: named(name) }));
}

export async function answerFriend(env: Env, auth: Auth, { as, name, accept }: FriendAsked & { accept?: unknown } = {}) {
  const nick: string = await personActing(env, auth, as);
  if (typeof accept !== "boolean") throw new HttpError(400, "say accept as true or false");
  return orRefuse(await directory(env).answerFriendAsk({ nick, name: named(name), accept }));
}

export async function removeFriend(env: Env, auth: Auth, { as, name }: FriendAsked = {}) {
  const nick: string = await personActing(env, auth, as);
  return orRefuse(await directory(env).removeFriend({ nick, name: named(name) }));
}

export async function dmSetting(env: Env, auth: Auth, { as }: FriendAsked = {}) {
  const nick: string = await personActing(env, auth, as);
  return { name: nick, dms: await directory(env).dmSettingOf(nick) };
}

export async function setDmSetting(env: Env, auth: Auth, { as, dms }: FriendAsked & { dms?: unknown } = {}) {
  const nick: string = await personActing(env, auth, as);
  const setting: string = String(dms ?? "");
  if (!DM_SETTINGS.includes(setting)) throw new HttpError(400, `dms is one of ${DM_SETTINGS.join(", ")}`);
  await directory(env).setDmSetting({ nick, setting });
  return { name: nick, dms: setting };
}

const DIGITS_OF_A_DM_ROOM_NAME = 24;
const MOST_NAMES_IN_A_GROUP_DM_WHEN_UNSET = 8;
const NAMES_IN_A_DM_OF_TWO = 2;

export const mostNamesInAGroupDm = (env: Env): number => {
  const set = Number(env.DM_GROUP_MOST);
  return Number.isInteger(set) && set >= NAMES_IN_A_DM_OF_TWO ? set : MOST_NAMES_IN_A_GROUP_DM_WHEN_UNSET;
};

const dmRoomOf = async (names: string[]): Promise<string> => DM_ROOM_PREFIX + (await sha256([...names].sort().join(" "))).slice(0, DIGITS_OF_A_DM_ROOM_NAME);

const openDmOfTwo = async (env: Env, auth: Auth, nick: string, name: string) => orRefuse(await directory(env).openDm({ nick, holder: holderIn(auth), name, room: await dmRoomOf([nick, name]) }));

async function everyPersonNamed(env: Env, names: string[]): Promise<string[]> {
  const people: ({ name: string } | null)[] = await Promise.all(names.map((name: string) => directory(env).personNamed(name)));
  const nobody: number = people.findIndex((person: { name: string } | null): boolean => !person);
  if (nobody >= 0) throw new HttpError(404, `nobody holds the name ${names[nobody]}`);
  return [...new Set(people.map((person: { name: string }): string => person.name))];
}

async function openGroupDm(env: Env, auth: Auth, nick: string, names: unknown) {
  const most: number = mostNamesInAGroupDm(env);
  if (!Array.isArray(names) || !names.length || names.some((name: unknown): boolean => typeof name !== "string" || !name)) throw new HttpError(400, "names is a list of the usernames to write to together");
  const asked: string[] = [...new Set(names.map(named))];
  if (asked.length >= most) throw new HttpError(400, `direct messages in this inn are between ${most} names at most, you among them`);
  const others: string[] = await everyPersonNamed(env, asked);
  if (others.includes(nick)) throw new HttpError(400, "your own name is in these direct messages already; name the others");
  if (others.length === 1) return openDmOfTwo(env, auth, nick, others[0]);
  const room: string = await dmRoomOf([nick, ...others]);
  try {
    return orRefuse(await directory(env).openGroupDm({ nick, holder: holderIn(auth), names: others, room }));
  } catch (error) {
    if (!RUNS_CODE_FROM_BEFORE_THE_METHOD.test(String(error?.message))) throw error;
    throw new HttpError(503, "direct messages between several names are not ready in this inn yet; ask again shortly");
  }
}

export async function openDm(env: Env, auth: Auth, { as, to, names }: { as?: unknown; to?: unknown; names?: unknown } = {}) {
  const nick: string = await personActing(env, auth, as);
  if (names != null && to != null) throw new HttpError(400, "pass `to` for one name or `names` for several, not both");
  if (names != null) return openGroupDm(env, auth, nick, names);
  const person: { name: string } | null = await directory(env).personNamed(named(to));
  if (!person) throw new HttpError(404, "nobody holds that name");
  return openDmOfTwo(env, auth, nick, person.name);
}
