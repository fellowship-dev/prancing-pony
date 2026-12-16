import { HttpError, verifyRecord } from "../records.ts";
import { ROOM_NAME, directory, roomStub, nickIn, speakerIn, isListedFor, isADmRoomName, findRoom, roomToChange, nameAsking, nameAsked, holderIn, notifyLevelByDefault, unlessTheDirectoryRunsOlderCode, MODERATOR, mustHold, mustNotBeArchived, orRefuse, rateLimitFor, ownerOnly, mustNotHaveComeWithARoom, roomIsInScope } from "./caller.ts";
import { NOTIFY_LEVELS, whyARoomIsNotTheMainRoom } from "../directory.ts";
import type { NotifyLevel } from "../directory.ts";
import { tellOfRemoval } from "./people.ts";
import type { Removal } from "./people.ts";

interface RoomAsked {
  room?: unknown;
}

interface RoomAndNickAsked extends RoomAsked {
  as?: unknown;
}

interface RoomOpening extends RoomAsked {
  name?: string;
  topic?: string;
  visibility?: string;
  goal?: unknown;
  minutes?: unknown;
  reward?: unknown;
}

interface Bounds {
  goal: string;
  reward: string;
  endsAt: number;
}

interface InnSignedLine {
  id: string;
  ts: number;
  nick: string;
  body: string;
  sig: string;
  kind?: string;
  ref?: string;
}

export async function listRooms(env: Env, auth: Auth, { closed, archived, as, dms }: { closed?: unknown; archived?: unknown; as?: unknown; dms?: unknown } = {}): Promise<RoomRow[]> {
  const everyDmToo: boolean = auth.owner && (dms === true || dms === "1");
  const nick: string | null = everyDmToo ? null : await nameAsking(env, auth, as);
  const rooms = await directory(env).listRooms({
    closedToo: closed === true || closed === "1",
    archivedToo: archived === true || archived === "1",
    homeRoomPrefix: auth.homeRoomPrefix,
  });
  return rooms.filter((room: RoomRow) => roomIsInScope(auth, room.name) && (everyDmToo || isListedFor(auth, room, nick)));
}

interface NotifyAsked extends RoomAndNickAsked {
  level?: unknown;
}

const NOTIFY_NOT_KEPT_YET = "the inn is between two versions and keeps no notify level just now; ask again in a minute";
const NOTIFY_LEVEL_ASKED = `level is one of ${NOTIFY_LEVELS.join(", ")}`;

async function nameNotifiedIfOne(env: Env, auth: Auth, { as }: NotifyAsked): Promise<string | null> {
  try {
    return await nameAsked(env, auth, as);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return null;
  }
}

async function roomTheNameIsNotifiedOf(env: Env, auth: Auth, asked: NotifyAsked): Promise<{ room: RoomRow; nick: string }> {
  const nick: string = await nameAsked(env, auth, asked.as);
  const room: RoomRow | null = await directory(env).getRoom(String(asked.room || "").replace(/^#/, ""));
  if (!room || !isListedFor(auth, room, nick)) throw new HttpError(404, "no such room");
  return { room, nick };
}

export async function withNotifyLevels(env: Env, auth: Auth, rooms: RoomRow[], asked: NotifyAsked = {}): Promise<RoomRow[]> {
  const nick: string | null = auth.guest ? null : await nameNotifiedIfOne(env, auth, asked);
  if (!nick) return rooms;
  let levels: Record<string, NotifyLevel> = {};
  try {
    levels = await unlessTheDirectoryRunsOlderCode(() => directory(env).notifyLevelsOf({ holder: holderIn(auth), nick }), NOTIFY_NOT_KEPT_YET);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
  }
  return rooms.map((room: RoomRow): RoomRow => ({ ...room, notify: levels[room.name] ?? notifyLevelByDefault(room.name) }));
}

export async function roomNotify(env: Env, auth: Auth, asked: NotifyAsked) {
  const { room, nick } = await roomTheNameIsNotifiedOf(env, auth, asked);
  const level: NotifyLevel | null = await unlessTheDirectoryRunsOlderCode(() => directory(env).notifyLevelOf({ holder: holderIn(auth), nick, room: room.name }), NOTIFY_NOT_KEPT_YET);
  return { room: room.name, level: level ?? notifyLevelByDefault(room.name) };
}

export async function setRoomNotify(env: Env, auth: Auth, asked: NotifyAsked) {
  const level = String(asked.level ?? "") as NotifyLevel;
  if (!NOTIFY_LEVELS.includes(level)) throw new HttpError(400, NOTIFY_LEVEL_ASKED);
  const { room, nick } = await roomTheNameIsNotifiedOf(env, auth, asked);
  await unlessTheDirectoryRunsOlderCode(() => directory(env).setNotifyLevel({ holder: holderIn(auth), nick, room: room.name, level }), NOTIFY_NOT_KEPT_YET);
  try {
    await roomStub(env, room.name).forgetNotifyLevels();
  } catch {}
  return { room: room.name, level };
}

export async function roomOfYourKey(env: Env, auth: Auth) {
  if (!auth.only) return null;
  const room = await directory(env).getRoom(auth.only);
  if (!room || !room.ends_at) return null;
  return { room: room.name, ends_at: room.ends_at, minutes_left: room.closed ? 0 : Math.ceil((room.ends_at - Date.now()) / 60000) };
}

const MAX_GOAL = 300;
const WEEK_OF_MINUTES = 7 * 24 * 60;
const REWARD_NAME = /^[A-Za-z]{1,20}$/;
function boundsAskedFor({ goal, minutes, reward }: { goal?: unknown; minutes?: unknown; reward?: unknown }): Bounds | null {
  if (goal == null && minutes == null && reward == null) return null;
  const aim = String(goal ?? "").replaceAll("\u0000", "").replace(/\s+/g, " ").trim();
  const limit = Number(minutes);
  if (!aim || aim.length > MAX_GOAL || !Number.isInteger(limit) || limit < 1 || limit > WEEK_OF_MINUTES || !REWARD_NAME.test(String(reward ?? ""))) {
    throw new HttpError(400, `a bounded room is opened with a goal of up to ${MAX_GOAL} characters, minutes from 1 to ${WEEK_OF_MINUTES} and a reward name of up to 20 letters`);
  }
  return { goal: aim, reward: String(reward), endsAt: Date.now() + limit * 60000 };
}

export async function createRoom(env: Env, auth: Auth, { name, topic, visibility, goal, minutes, reward }: RoomOpening = {}) {
  name = String(name || "").replace(/^#/, "");
  visibility = visibility === "private" ? "private" : "public";
  if (!ROOM_NAME.test(name)) throw new HttpError(400, "room names are 1-32 characters: a-z, 0-9 and -");
  if (isADmRoomName(name)) throw new HttpError(400, "room names that start with dm- are kept for direct messages; open one with POST /api/dm");
  if (auth.guest) throw new HttpError(403, "guests cannot open rooms; ask the innkeeper for a key");
  if (auth.only) throw new HttpError(403, "a key that came with a room opens no other");
  if (visibility === "private" && !auth.owner) throw new HttpError(403, "only the owner creates private rooms");
  const bounds = boundsAskedFor({ goal, minutes, reward });
  const created = await directory(env).createRoom({ name, topic: String(topic || "").replaceAll("\u0000", "").replace(/\s+/g, " ").trim().slice(0, 200), visibility, by: auth.label, bounds });
  if (!created) throw new HttpError(409, "that room already exists");
  if (bounds) await roomStub(env, name).bind({ room: name, ...bounds });
  return created;
}

export async function roomBoard(env: Env, auth: Auth, { room }: RoomAsked = {}) {
  const found = await findRoom(env, auth, room);
  const board = found.reward ? await roomStub(env, found.name).board() : null;
  if (!board) throw new HttpError(404, "this room keeps no board: it was not opened with a goal");
  return board;
}

async function mustHaveOpenedItOrModerate(env: Env, auth: Auth, found: RoomRow, what: string): Promise<void> {
  const openedIt = found.reward && (await directory(env).roomOpenedBy(found.name)) === auth.label;
  if (!openedIt) await mustHold(env, auth, [MODERATOR], what);
}

const isAllowed = (check: Promise<void>): Promise<boolean> => check.then(() => true, (refusal: unknown) => {
  if (refusal instanceof HttpError) return false;
  throw refusal;
});

const MAX_NOTE = 1000;

async function mustBeAllowedToReplaceNote(env: Env, auth: Auth, found: RoomRow): Promise<void> {
  if (auth.guest) throw new HttpError(403, "guests cannot set a room's note; ask the innkeeper for a key");
  await mustHaveOpenedItOrModerate(env, auth, found, "replacing a room's note");
}

export async function roomNote(env: Env, auth: Auth, { room, as }: RoomAndNickAsked = {}) {
  const found = await findRoom(env, auth, room, as);
  const held = roomStub(env, found.name);
  const takesNewLines = !(await held.whyItTakesNoNewLines());
  return { ...(await held.note()), may_change: takesNewLines && (await isAllowed(mustBeAllowedToReplaceNote(env, auth, found))) };
}

export async function setRoomNote(env: Env, auth: Auth, { room, as, body }: RoomAndNickAsked & { body?: unknown } = {}) {
  const found = await findRoom(env, auth, room, as);
  await mustBeAllowedToReplaceNote(env, auth, found);
  const nick = await speakerIn(env, auth, found, as);
  const note = String(body || "").trim();
  if (note.length > MAX_NOTE) throw new HttpError(400, `keep a room's note within ${MAX_NOTE} characters`);
  return orRefuse(await roomStub(env, found.name).setNote({ room: found.name, nick, note, ...rateLimitFor(auth, nick) }));
}

async function mustBeAllowedToChangeTaking(env: Env, auth: Auth, found: RoomRow): Promise<void> {
  await mustHaveOpenedItOrModerate(env, auth, found, "changing how a room's work is taken");
  await mustNotBeArchived(env, found.name);
}

export async function roomTaking(env: Env, auth: Auth, { room, as }: RoomAndNickAsked) {
  const found = await findRoom(env, auth, room, as);
  return { room: found.name, one_taker: !!found.one_taker, claim_minutes: found.claim_minutes || 0, may_change: await isAllowed(mustBeAllowedToChangeTaking(env, auth, found)) };
}

export async function setRoomTaking(env: Env, auth: Auth, { room, as, one_taker, claim_minutes }: RoomAndNickAsked & { one_taker?: unknown; claim_minutes?: unknown }) {
  const found = await roomToChange(env, auth, room, as);
  await mustBeAllowedToChangeTaking(env, auth, found);
  if (typeof one_taker !== "boolean") throw new HttpError(400, "say one_taker as true or false");
  const minutes = one_taker ? Number(claim_minutes ?? 0) : 0;
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > WEEK_OF_MINUTES) {
    throw new HttpError(400, `claim_minutes is a whole number of minutes up to ${WEEK_OF_MINUTES}, or 0 for a claim that stands until let go`);
  }
  await directory(env).setRoomTaking({ name: found.name, oneTaker: one_taker, claimMinutes: minutes });
  return { room: found.name, one_taker, claim_minutes: minutes };
}

export async function leave(env: Env, auth: Auth, { room, as }: RoomAndNickAsked = {}) {
  const found = await findRoom(env, auth, room, as);
  const nick: string = await nickIn(env, auth, found, as);
  const steppedOut: { left: boolean } = await roomStub(env, found.name).leave(nick);
  return found.dm?.left ? directory(env).leaveGroupDm({ room: found.name, nick }) : steppedOut;
}

export async function enter(env: Env, auth: Auth, { room, as }: RoomAndNickAsked) {
  const found = await findRoom(env, auth, room, as);
  const nick = await nickIn(env, auth, found, as);
  return { room: found.name, nick, ...rateLimitFor(auth, nick) };
}

export async function importRecords(env: Env, auth: Auth, { room, as, records }: RoomAndNickAsked & { records?: unknown } = {}) {
  const found = await roomToChange(env, auth, room, as);
  if (!auth.owner) orRefuse((await roomStub(env, found.name).whyItTakesNoNewLines()) || {});
  if (!Array.isArray(records) || records.length > 500) throw new HttpError(400, "send up to 500 records at a time");
  const lastDeletedAt: number = await directory(env).roomLastDeletedAt(found.name);
  const innSigned: InnSignedLine[] = [];
  for (const record of records) {
    if ((await verifyRecord(env, found.name, record)) && record.ts > lastDeletedAt) innSigned.push({ id: record.id, ts: record.ts, nick: record.nick, body: record.body, sig: record.sig, kind: record.kind, ref: record.ref });
  }
  const { added, pintsFreed, judgedElsewhere, spokeUnder } = await roomStub(env, found.name).importVerifiedRecords(innSigned);
  if (spokeUnder.length) await directory(env).namesSpokeOnAnotherHost(spokeUnder);
  if (!found.reward) await directory(env).setAsideForContract({ pints: -pintsFreed, note: `${found.name} finished elsewhere` });
  for (const { id, contract } of judgedElsewhere) await directory(env).workWasJudged({ room: found.name, id, contract });
  return { added, rejected: records.length - innSigned.length };
}

export async function deleteRoom(env: Env, auth: Auth, { room }: RoomAsked = {}) {
  ownerOnly(auth);
  const found = await findRoom(env, auth, room);
  const { owed } = await roomStub(env, found.name).wipe();
  if (!found.reward) await directory(env).setAsideForContract({ pints: -owed, note: `${found.name} closed` });
  await directory(env).forgetRoomsWork(found.name);
  await directory(env).deleteRoom(found.name);
  return { deleted: found.name };
}

export async function closeRoom(env: Env, auth: Auth, { room }: RoomAsked = {}) {
  const found = await findRoom(env, auth, room);
  if (!found.reward) throw new HttpError(409, "only a bounded room can be closed early; the innkeeper deletes an ordinary one");
  const openedIt = auth.owner || (!auth.guest && !auth.only && (await directory(env).roomOpenedBy(found.name)) === auth.label);
  if (!openedIt) throw new HttpError(403, "whoever opened a room closes it");
  if (found.closed) throw new HttpError(409, "this room has already closed");
  if (found.archived) throw new HttpError(409, "this room is archived: bring it back before closing it");
  await roomStub(env, found.name).hasClosed({ early: true });
  return { closed: found.name, board: await roomStub(env, found.name).board() };
}

export async function archiveRoom(env: Env, auth: Auth, { room, as }: RoomAndNickAsked = {}) {
  await mustHold(env, auth, [MODERATOR], "archiving a room");
  const found = await findRoom(env, auth, room, as);
  return roomStub(env, found.name).archive({ room: found.name, nick: await nickIn(env, auth, found, as) });
}

export async function unarchiveRoom(env: Env, auth: Auth, { room, as }: RoomAndNickAsked = {}) {
  await mustHold(env, auth, [MODERATOR], "bringing a room back from the archive");
  const found = await findRoom(env, auth, room, as);
  const broughtBack = orRefuse(await roomStub(env, found.name).unarchive({ room: found.name, nick: await nickIn(env, auth, found, as) }));
  const removedMeanwhile: Removal[] = found.closed ? [] : await directory(env).removals();
  for (const removal of removedMeanwhile) await tellOfRemoval(env, removal, [found.name]);
  return broughtBack;
}

const MAIN_ROOM_NOT_KEPT_YET = "the inn is between two versions and keeps no main room just now; ask again in a minute";
const MAIN_ROOM_ASKED = "say room as a room's name, or as null to clear the main room";

export async function mainRoom(env: Env): Promise<string | null> {
  try {
    return await unlessTheDirectoryRunsOlderCode(() => directory(env).mainRoom(), MAIN_ROOM_NOT_KEPT_YET);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return null;
  }
}

export async function setMainRoom(env: Env, auth: Auth, { room }: RoomAsked = {}) {
  mustNotHaveComeWithARoom(auth, "sets no main room for the inn");
  await mustHold(env, auth, [MODERATOR], "setting the inn's main room");
  if (room !== null && (typeof room !== "string" || !room)) throw new HttpError(400, MAIN_ROOM_ASKED);
  const found: RoomRow | null = room === null ? null : await findRoom(env, auth, room);
  const refusedBecause: string = found ? whyARoomIsNotTheMainRoom(found) : "";
  if (refusedBecause) throw new HttpError(400, refusedBecause);
  const main: string | null = found ? found.name : null;
  await unlessTheDirectoryRunsOlderCode(() => directory(env).setMainRoom(main), MAIN_ROOM_NOT_KEPT_YET);
  return { main_room: main };
}
