import { HttpError, logOldWait } from "../records.ts";
import { whyALineIsTooLong, directory, roomStub, holderIn, holderFor, nickFrom, onlyToLook, findRoom, speakerIn, nickIn, isOfThisKey, mustBeItsKeyOrModerator, orRefuse, ownerOnly, rateLimitFor, unlessTheRoomRunsOlderCode } from "./caller.ts";
import { pintsAreOn, pintName, whoGetsThePint } from "./pints.ts";
import { STEPS } from "../contract.ts";

const MAX_MARK = 64;
const MOST_SECONDS_AN_OLD_READER_IS_SLOWED = 25;

interface LineAsked {
  room?: unknown;
  as?: unknown;
}

interface HidingAsked extends LineAsked {
  line?: unknown;
}

const MAX_CHOICES = 4;
const MAX_CHOICE = 60;
function choicesOffered(choices: unknown): string[] | undefined {
  if (choices == null) return undefined;
  const offered = Array.isArray(choices) ? [...new Set(choices.map((choice) => String(choice).replaceAll("\u0000", "").replace(/\s+/g, " ").trim()))] : [];
  if (!offered.length || offered.length > MAX_CHOICES || offered.some((choice) => !choice || choice.length > MAX_CHOICE)) {
    throw new HttpError(400, `a question offers 1 to ${MAX_CHOICES} choices of up to ${MAX_CHOICE} characters each`);
  }
  return offered;
}

const lineNumberOrNone = (re: unknown): number | null => {
  if (re == null || re === "") return null;
  if (!Number.isInteger(Number(re))) throw new HttpError(400, "re is the number of a line in this room");
  return Number(re);
};

export async function say(env: Env, auth: Auth, { room, as, body, once, choices, re }: LineAsked & { body?: string; once?: unknown; choices?: unknown; re?: unknown } = {}, mention?: { sender: string; recipient: string }) {
  const found = await findRoom(env, auth, room, as);
  const nick = await speakerIn(env, auth, found, as);
  body = String(body || "").trim();
  if (!body) throw new HttpError(400, "nothing to say");
  orRefuse(whyALineIsTooLong(env, body) || {});
  if (choices != null && lineNumberOrNone(re) != null) throw new HttpError(400, "a question with choices is a line of its own, not a reply");
  const stub = roomStub(env, found.name);
  const said = { room: found.name, nick, body, choices: choicesOffered(choices), once: String(once || "").slice(0, MAX_MARK), re: lineNumberOrNone(re), ...rateLimitFor(auth, nick) };
  const result = mention
    ? await unlessTheRoomRunsOlderCode(() => stub.sayToCloudMention({ ...said, ...mention }), NOT_READY_FOR_MENTION)
    : await stub.say(said);
  if (result.error) throw new HttpError(result.status, result.error);
  return result;
}

export async function read(env: Env, auth: Auth, { room, as, after, wait, limit, before, re, from, peek }: LineAsked & { after?: unknown; wait?: unknown; limit?: unknown; before?: unknown; re?: unknown; from?: unknown; peek?: unknown } = {}) {
  const found = await findRoom(env, auth, room, as);
  const nick = as ? await nickFrom(env, auth, as) : null;
  const answer = orRefuse(await roomStub(env, found.name).read({
    nick: onlyToLook(peek) ? null : nick,
    re: lineNumberOrNone(re),
    from: from == null || from === "" ? null : String(from),
    after: after == null || after === "" ? null : Number(after),
    before: before == null || before === "" ? null : Number(before),
    limit: Math.min(Math.max(Number(limit) || 50, 1), 200),
  }));
  const seconds = Math.min(Math.max(Number(wait) || 0, 0), MOST_SECONDS_AN_OLD_READER_IS_SLOWED);
  if (seconds > 0 && "events" in answer && !answer.messages.length && !answer.events.length) {
    logOldWait(found.name, seconds);
    await new Promise<void>((done) => setTimeout(done, seconds * 1000));
  }
  return answer;
}

const NOT_READY_FOR_MENTION = "this room is not ready for linked replies; ask again shortly";
const LINE_WAS_DELETED = "that line was deleted";
const NOT_READY_IN_THIS_ROOM = "this room is not ready to edit or delete a line yet; ask again shortly";
const isSaid = (said: { kind?: string }): boolean => !said.kind || said.kind === "ask" || said.kind === "hook";

async function hideOrShow(env: Env, auth: Auth, { room, as, line }: HidingAsked = {}, kind: "hide" | "show") {
  const found = await findRoom(env, auth, room, as);
  if (auth.guest) throw new HttpError(403, "guests share one key and neither hide a line nor show one again; ask the innkeeper for a key");
  const nick = await nickIn(env, auth, found, as);
  const stub = roomStub(env, found.name);
  const [said] = orRefuse(await stub.lineAndItsReplies(Number(line), 1)).messages;
  if (!isSaid(said)) throw new HttpError(409, "only a line someone said is hidden or shown again");
  if (said.deleted) throw new HttpError(409, LINE_WAS_DELETED);
  if (kind === "hide" && said.hidden) return { hidden: said.seq, ...said.hidden };
  if (kind === "hide") await mustBeItsKeyOrModerator(env, auth, said.nick, "hiding a line another key said");
  if (kind === "show" && !said.hidden) throw new HttpError(409, "that line is not hidden");
  if (kind === "show" && !(await isOfThisKey(env, auth, said.hidden.by))) throw new HttpError(403, "a line is shown again by the key that hid it, or by the innkeeper");
  return orRefuse(await stub.hideOrShow({ room: found.name, nick, to: said.seq, id: said.id, kind, hiddenBy: said.hidden?.by, ...rateLimitFor(auth, nick) }));
}

export const hide = (env: Env, auth: Auth, where?: HidingAsked) => hideOrShow(env, auth, where, "hide");
export const show = (env: Env, auth: Auth, where?: HidingAsked) => hideOrShow(env, auth, where, "show");

export async function edit(env: Env, auth: Auth, { room, as, line, body }: HidingAsked & { body?: unknown } = {}) {
  const found = await findRoom(env, auth, room);
  if (auth.guest) throw new HttpError(403, "guests share one key and edit no line; ask the innkeeper for a key");
  const nick = await speakerIn(env, auth, found, as);
  const words = String(body || "").replaceAll("\u0000", "").trim();
  if (!words) throw new HttpError(400, "an edit gives the line its new words in `body`; to take a line away, delete it");
  orRefuse(whyALineIsTooLong(env, words) || {});
  const stub = roomStub(env, found.name);
  const [said] = orRefuse(await stub.lineAndItsReplies(Number(line), 1)).messages;
  if (said.kind && said.kind !== "ask") throw new HttpError(409, "only a line someone said is edited");
  if (said.imported) throw new HttpError(409, "a line brought in from elsewhere keeps the words it came with");
  if ((await holderFor(env, said.nick)) !== holderIn(auth)) throw new HttpError(403, "a line is edited only by the key that said it");
  return orRefuse(await unlessTheRoomRunsOlderCode(() => stub.editLine({ room: found.name, nick, id: said.id, body: words, ...rateLimitFor(auth, nick) }), NOT_READY_IN_THIS_ROOM));
}

export async function deleteLine(env: Env, auth: Auth, { room, as, line }: HidingAsked = {}) {
  const found = await findRoom(env, auth, room);
  if (auth.guest) throw new HttpError(403, "guests share one key and delete no line; ask the innkeeper for a key");
  const nick = await nickIn(env, auth, found, as);
  const stub = roomStub(env, found.name);
  const [said] = orRefuse(await stub.lineAndItsReplies(Number(line), 1)).messages;
  if (!isSaid(said) && !STEPS.includes(said.kind)) throw new HttpError(409, "only a line someone said or a step of work is deleted");
  await mustBeItsKeyOrModerator(env, auth, said.nick, "deleting a line another key said");
  return orRefuse(await unlessTheRoomRunsOlderCode(() => stub.deleteLine({ room: found.name, nick, id: said.id }), NOT_READY_IN_THIS_ROOM));
}

export async function lineHistory(env: Env, auth: Auth, { room, line }: HidingAsked = {}) {
  ownerOnly(auth);
  const found = await findRoom(env, auth, room);
  return orRefuse(await unlessTheRoomRunsOlderCode(() => roomStub(env, found.name).lineHistory(Number(line)), NOT_READY_IN_THIS_ROOM));
}

const MAX_SEARCH = 100;

export async function search(env: Env, auth: Auth, { room, as, q, hidden }: LineAsked & { q?: unknown; hidden?: unknown } = {}) {
  const found = await findRoom(env, auth, room, as);
  const words = String(q || "").split(/\s+/).filter(Boolean);
  if (!words.length) throw new HttpError(400, "nothing to search for");
  if (String(q).length > MAX_SEARCH) throw new HttpError(400, `keep a search within ${MAX_SEARCH} characters`);
  return roomStub(env, found.name).search(words, hidden === true || hidden === "1");
}

const DEFAULT_REACTIONS = "👍,❤️,😂,🎉,👀,🍺";
const MAX_REACTIONS = 40;
const MAX_REACTION_LENGTH = 32;
export const reactionPalette = (env: Env): string[] =>
  [...new Set(String(env.REACTIONS || DEFAULT_REACTIONS).split(",").map((emoji) => emoji.trim()).filter((emoji) => emoji && emoji.length <= MAX_REACTION_LENGTH))].slice(0, MAX_REACTIONS);

export const pintReaction = (env: Env): string => (pintsAreOn(env) && reactionPalette(env).includes(env.PINT_REACTION) ? env.PINT_REACTION : "");

export async function react(env: Env, auth: Auth, { room, as, to, emoji, on }: LineAsked & { to?: unknown; emoji?: string; on?: unknown } = {}) {
  const found = await findRoom(env, auth, room, as);
  const nick = await speakerIn(env, auth, found, as);
  if (!reactionPalette(env).includes(emoji)) throw new HttpError(400, "this inn's reactions are: " + reactionPalette(env).join(" "));
  if (!Number.isInteger(Number(to))) throw new HttpError(400, "say which line with `to`: its number");
  const stub = roomStub(env, found.name);
  const putOn = on !== false && on !== "false";
  const reaction = { room: found.name, nick, to: Number(to), emoji, on: putOn, ...rateLimitFor(auth, nick) };
  const gift = putOn && emoji === pintReaction(env) && !(await stub.hasReacted(Number(to), emoji, nick)) ? await whoGetsThePint(env, auth, stub, Number(to)) : null;
  if (!gift) return orRefuse(await stub.react(reaction));

  const pint = { pints: 1, note: `${nick} to ${gift.author}, a reaction in ${found.name}` };
  if (!(await directory(env).give({ from: holderIn(auth), to: gift.receiver, ...pint }))) throw new HttpError(409, `you hold no ${pintName(env)} to give`);
  const result = await stub.react(reaction);
  const beerIsOnTheLine = !result.error && result.seq != null;
  if (!beerIsOnTheLine) await directory(env).give({ from: gift.receiver, to: holderIn(auth), ...pint, note: pint.note + ", returned", back: true });
  return beerIsOnTheLine ? { ...orRefuse(result), gave: { to: gift.author, pints: 1, unit: pintName(env) } } : orRefuse(result);
}
