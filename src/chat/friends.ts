import { HttpError } from "../records.ts";
import { DM_ROOM_PREFIX } from "../directory.ts";
import { directory, holderIn, nickFrom, orRefuse, sha256 } from "./caller.ts";

interface FriendAsked {
  as?: unknown;
  name?: unknown;
}

const DM_SETTINGS: string[] = ["open", "friends", "closed"];
const KEEPS_NO_FRIENDS = "keeps no friends and takes no direct messages";

export async function personActing(env: Env, auth: Auth, as: unknown): Promise<string> {
  if (auth.guest) throw new HttpError(403, `a guest ${KEEPS_NO_FRIENDS}: guests share one key; ask the innkeeper for a key`);
  if (auth.only) throw new HttpError(403, `a key that came with a room ${KEEPS_NO_FRIENDS}`);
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

export async function openDm(env: Env, auth: Auth, { as, to }: { as?: unknown; to?: unknown } = {}) {
  const nick: string = await personActing(env, auth, as);
  const person: { name: string } | null = await directory(env).personNamed(named(to));
  if (!person) throw new HttpError(404, "nobody holds that name");
  const room: string = DM_ROOM_PREFIX + (await sha256([nick, person.name].sort().join(" "))).slice(0, DIGITS_OF_A_DM_ROOM_NAME);
  return orRefuse(await directory(env).openDm({ nick, holder: holderIn(auth), name: person.name, room }));
}
