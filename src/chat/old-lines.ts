import { HttpError } from "../records.ts";
import { readsAsTheInnkeeper } from "../display-names.ts";
import { MAX_BODY, directory, roomStub, findRoom, orRefuse, ownerOnly } from "./caller.ts";
import { reactionPalette } from "./lines.ts";

export const MOST_OLD_LINES_A_BATCH_TAKES = 200;
const MOST_NAMES_ON_ONE_REACTION = 50;
const MOST_CHARACTERS_IN_A_KEY = 200;
const NAME = /^[a-z0-9_-]{1,24}$/;
const SOURCE = /^[a-z0-9-]{1,20}$/;

type OldLineAsked = { key?: unknown; ts?: unknown; nick?: unknown; body?: unknown; re?: unknown; bot?: unknown; reactions?: unknown };
type OldLinesAsked = { room?: unknown; source?: unknown; lines?: unknown; same_people?: unknown };

export const takesOldLines = (env: Env): boolean => env.IMPORT === "true";

const aName = (name: unknown): boolean => typeof name === "string" && NAME.test(name) && !readsAsTheInnkeeper(name);
const aKey = (key: unknown): boolean => typeof key === "string" && key.length > 0 && key.length <= MOST_CHARACTERS_IN_A_KEY && !key.includes("\n");

function oldLineAt(at: number, line: OldLineAsked, palette: string[], dropped: { reactions: number }) {
  const refuse = (what: string) => { throw new HttpError(400, `line ${at} of the batch: ${what}`); };
  if (!line || typeof line !== "object") refuse("each line is an object");
  if (!aKey(line.key)) refuse(`key is the line's own mark in the place it came from, up to ${MOST_CHARACTERS_IN_A_KEY} characters on one line`);
  if (!Number.isInteger(line.ts) || (line.ts as number) <= 0 || (line.ts as number) > Date.now()) refuse("ts is when it was said, in milliseconds, and not in the future");
  if (!aName(line.nick)) refuse("nick is a name of 1 to 24 characters: a-z, 0-9, - and _, and not the innkeeper's");
  const body = typeof line.body === "string" ? line.body.replaceAll("\u0000", "").trim() : "";
  if (!body || body.length > MAX_BODY) refuse(`body is the line's words, 1 to ${MAX_BODY} characters`);
  if (line.re != null && !aKey(line.re)) refuse("re is the key of the line it answers");
  if (line.bot != null && typeof line.bot !== "boolean") refuse("bot is true for a line a bot said");
  const offered: unknown = line.reactions ?? {};
  if (typeof offered !== "object" || Array.isArray(offered)) refuse("reactions is an object of each reaction to the names that put it on");
  const reactions: [string, string[]][] = [];
  for (const [emoji, named] of Object.entries(offered as Record<string, unknown>)) {
    if (!Array.isArray(named) || named.length > MOST_NAMES_ON_ONE_REACTION || !named.every(aName)) refuse(`a reaction carries up to ${MOST_NAMES_ON_ONE_REACTION} names`);
    const nicks = named as string[];
    if (palette.includes(emoji)) reactions.push([emoji, [...new Set(nicks)]]);
    else dropped.reactions += nicks.length;
  }
  return { key: line.key as string, ts: line.ts as number, nick: line.nick as string, body, re: (line.re as string) || "", bot: line.bot === true, reactions };
}

async function namesHeldByAKey(env: Env, names: string[], samePeople: string[]): Promise<string[]> {
  const held: string[] = [];
  for (const name of names) {
    const holder: string | null = await directory(env).holderOf(name);
    if (holder && holder !== name && !samePeople.includes(name)) held.push(name);
  }
  return held;
}

export async function importOldLines(env: Env, auth: Auth, { room, source, lines, same_people }: OldLinesAsked = {}) {
  if (!takesOldLines(env)) throw new HttpError(404, "this inn takes no old lines: its host sets IMPORT to true to bring them in");
  ownerOnly(auth);
  const found = await findRoom(env, auth, room);
  if (found.dm) throw new HttpError(403, "direct messages take no old lines: only the names they are between say anything in them");
  orRefuse((await roomStub(env, found.name).whyItTakesNoNewLines()) || {});
  const from = String(source ?? "");
  if (!SOURCE.test(from)) throw new HttpError(400, "source names where the lines come from, such as slack: 1 to 20 characters, a-z, 0-9 and -");
  if (!Array.isArray(lines) || !lines.length || lines.length > MOST_OLD_LINES_A_BATCH_TAKES) throw new HttpError(400, `send 1 to ${MOST_OLD_LINES_A_BATCH_TAKES} lines at a time, oldest first`);
  const palette = reactionPalette(env);
  const dropped = { reactions: 0 };
  const taken = lines.map((line, at) => oldLineAt(at, line, palette, dropped));
  const names = [...new Set(taken.flatMap((line) => [line.nick, ...line.reactions.flatMap(([, nicks]) => nicks)]))];
  const held = await namesHeldByAKey(env, names, Array.isArray(same_people) ? same_people : []);
  if (held.length) throw new HttpError(409, `keys here already hold ${held.join(", ")}: give those people other names, or name them in same_people if they are the same people`);
  const { spokeUnder, ...answer } = await roomStub(env, found.name).takeOldLines(taken, found.name, from);
  if (spokeUnder.length) await directory(env).namesSpokeOnAnotherHost(spokeUnder);
  const waiting: string[] = [];
  for (const name of names) if (await directory(env).nameWaitsForItsPerson(name)) waiting.push(name);
  return { room: found.name, ...answer, reactions_dropped: dropped.reactions, names_waiting: waiting };
}
