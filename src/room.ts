import { DurableObject } from "cloudflare:workers";
import { SAY, HOOK_LINE, makeRecord, logFault } from "./records.ts";
import { mentions, send } from "./push.ts";
import type { PushTarget } from "./push.ts";
import { watchOf } from "./watch.ts";
import { MENTION_EVENT, matchesCloudMention, mentionScope } from "./mcp-events.ts";
import { LINES_A_MINUTE_WHEN_THE_DOOR_SAYS_NONE, keptWithTheSocket, socketTheRoomIsTold } from "./room-socket.ts";
import type { SocketTheRoomIsTold } from "./room-socket.ts";
import type { NotifyLevel, NotifyLevelHeld, Watcher } from "./directory.ts";
import { HttpError, authenticateByHash, canSee } from "./chat.ts";
import { directory as theDirectory, holderFor, isADmRoomName, notifyLevelByDefault, whyNoLineIsTakenFrom, whyALineIsTooLong } from "./chat/caller.ts";
import { PROPOSE, VALUE, CLAIM, PROOF, ACCEPT, REJECT, CANCEL, RELEASE, STEPS, judges, STATES_LATEST_FIRST, STATES, isFinished, takersChanged, proofReworded, wentStaleBy, VALUING_WORK_YOU_TOOK, TAKING_WORK_YOU_VALUED, JUDGING_YOUR_OWN_WORK, cellarIsShort, noKeyOnRecordFor, tookItThemselves, judgesTheirOwnWork, payFor, unpaidIn, DELETED_WORDS, withoutItsWords } from "./contract.ts";

const HERE_WINDOW_MS = 10 * 60 * 1000;
const READING_NOW_MS = 60 * 1000;
const NOTIFY_LEVELS_KEPT_MS = 60 * 1000;
const NUL = "\u0000";
const MARKS_KEPT_FOR_LINES = 1000;
const SEARCH_FINDS = 50;
const MOST_EVENTS_A_READ_RETURNS = 500;
const MOST_LINES_A_SOCKET_CATCHES_UP_ON = 200;
export const CATCHES_UP = "x-pony-catches-up";
const LINES_BEHIND_A_FIRST_INBOX = 1000;
const MOST_LINES_AN_INBOX_LOOKS_THROUGH = 500;
const REACT = "react";
const UNREACT = "unreact";
const RECORD_COLUMNS = "seq, id, ts, nick, body, sig, kind, ref";
const EDIT = "edit";
const DELETE = "delete";
const IS_A_LINE = "kind NOT IN ('react', 'unreact', 'edit', 'delete')";
const IS_SAID = "kind IN ('say', 'ask', 'hook')";
const IS_A_STEP = `kind IN (${STEPS.map((kind) => `'${kind}'`).join(", ")})`;
const IS_DELETED_BY_ITS_AUTHOR = `(${IS_SAID} OR ${IS_A_STEP})`;
const LATEST_EDIT = "FROM messages step WHERE step.kind = 'edit' AND step.ref = messages.id ORDER BY step.ts DESC, step.id DESC LIMIT 1";
const WORDS = `COALESCE((SELECT step.body ${LATEST_EDIT}), messages.body)`;
const EDITED = `(SELECT json_object('at', step.ts) ${LATEST_EDIT})`;
const DELETED = "(SELECT json_object('by', step.nick, 'at', step.ts) FROM messages step WHERE step.kind = 'delete' AND step.ref = messages.id ORDER BY step.ts, step.id LIMIT 1)";
const IS_NO_EDIT_A_LATER_ONE_REPLACED = "NOT (kind = 'edit' AND EXISTS (SELECT 1 FROM messages later WHERE later.kind = 'edit' AND later.ref = messages.ref AND (later.ts > messages.ts OR (later.ts = messages.ts AND later.id > messages.id))))";
const IS_A_REACTION = "kind IN ('react', 'unreact')";
const SAID_HERE = "NOT EXISTS (SELECT 1 FROM imported carried WHERE carried.id = messages.id)";
const SAID_BY = "(? IS NULL OR nick = ?)";
const HIDDEN = "(SELECT CASE step.kind WHEN 'hide' THEN json_object('by', step.nick, 'at', step.ts) END FROM messages step WHERE step.kind IN ('hide', 'show') AND step.ref = messages.id ORDER BY step.ts DESC, step.id DESC LIMIT 1)";
const MAY_NAME_SOMEONE = `(instr(${WORDS}, '@') > 0 OR (kind = 'say' AND ref != ''))`;
const LINE_COLUMNS = `seq, id, ts, nick, ${WORDS} AS body, sig, kind, ref, (SELECT answered.seq FROM messages answered WHERE messages.kind = 'say' AND answered.id = messages.ref) AS re, (SELECT answered.nick FROM messages answered WHERE messages.kind = 'say' AND answered.id = messages.ref) AS re_nick, ${HIDDEN} AS hidden, ${EDITED} AS edited, ${DELETED} AS deleted, (SELECT carried.source FROM imported carried WHERE carried.id = messages.id LIMIT 1) AS imported`;
const NOTE = "note";
const ASK = "ask";
const THE_BOARD = "#board";
const ROOM_HAS_CLOSED = { error: "this room has closed: its work is finished or its time is up; it can still be read", status: 409 };
const HIDE = "hide";
const REMOVE = "remove";
const ARCHIVE = "archive";
const UNARCHIVE = "unarchive";
const SHORTEST_CODE = 8;
const A_NUMBER = /^[0-9]{1,7}$/;
const A_CODE = new RegExp(`^[0-9a-f]{${SHORTEST_CODE},64}$`);
const AFTER_EVERY_HEX_DIGIT = "g";
type Refusal = { error: string; status: number };
const NO_SUCH_CONTRACT: Refusal = { error: "no such contract", status: 404 };
const NO_SUCH_LINE: Refusal = { error: "no such line", status: 404 };
const LINE_WAS_DELETED: Refusal = { error: "that line was deleted", status: 409 };
const A_JOB_STEP_NAMES_IT: Refusal = { error: "a step of work names this line, so its words stand as they were read; say the correction in a new line", status: 409 };
const ROOM_IS_ARCHIVED = { error: "this room is archived: it takes no new lines until a moderator or the innkeeper brings it back; it can still be read", status: 409 };
type Said = { nick: string; body: string; re_nick?: string | null };
type StoredMention = Said & { seq: number; id: string; kind?: string; ts: number };
type PushRow = PushTarget & Watcher;
type NotifyLevelsHeld = { levels: Map<string, NotifyLevel>; until: number };
const EVERY_LINE: NotifyLevel = "all";
const lineNames = (line: Said, name: string, everyone: boolean, thoseOfADm: string[] = []): boolean => line.nick !== name && (thoseOfADm.includes(name) || line.re_nick === name || mentions(line.body, name, { everyone }));
type SocketTheRoomHolds = { send(text: string): void; serializeAttachment(kept: object): void };
const lineNumberIn = (frame: object): number => ("message" in frame ? Number((frame.message as { seq?: number }).seq) : 0);
type Reaction = { to: number; emoji: string; nick: string; on: boolean };
type ReactionRecord = { id: string; ts: number; nick: string; body: string; kind: string; ref: string };
const reactionFrame = (seq: number, reaction: Reaction) => ({ type: "reaction", seq, ...reaction });
const reactionIn = (to: number, record: ReactionRecord): Reaction => ({ to, emoji: record.body, nick: record.nick, on: record.kind === REACT });
type OldLine = { key: string; ts: number; nick: string; body: string; re: string; bot: boolean; reactions: [string, string[]][] };
type Change = { seq: number; to: number };
type CarriedRecord = { id: string; ts: number; nick: string; body: string; sig: string; kind?: string; ref?: string };
const holdsALineEnder = (text: string): boolean => text.includes("\n");
const stepADeletionKeeps = ({ kind, ref, body }: CarriedRecord): CarriedRecord | null => {
  if (kind !== DELETE || !body) return null;
  try {
    const kept = JSON.parse(body);
    const fits: boolean = STEPS.includes(kept.kind) && Number.isFinite(kept.ts) && typeof kept.nick === "string" && !holdsALineEnder(kept.nick) && typeof kept.ref === "string";
    return fits ? { id: ref, ts: kept.ts, nick: kept.nick, body: "", sig: "", kind: kept.kind, ref: withoutItsWords(kept.ref) } : null;
  } catch {
    return null;
  }
};
const changedFrame = (seq: number, line: object) => ({ type: "changed", seq, line });
const namesTheLine = (words: string, seq: number): boolean => new RegExp(`(\\blines?\\s+#?${seq}\\b|\\[${seq}\\])`, "i").test(words);
const withoutKindOnPlainLines = ({ kind, ref, re, re_nick, hidden, edited = null, deleted = null, imported, ...line }) => ({ ...(kind === ASK ? { ...line, kind, ref, choices: JSON.parse(ref).choices } : kind === HOOK_LINE ? { ...line, kind } : kind !== SAY ? { ...line, kind, ref } : ref ? { ...line, ref, re, re_nick } : line), ...(hidden && { hidden: JSON.parse(hidden) }), ...(edited && { edited: JSON.parse(edited) }), ...(deleted && { deleted: { at: JSON.parse(deleted).at } }), ...(imported && { imported }) });

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sayTimesByLimiter = new Map();
    this.stepsBefore = Promise.resolve();
    this.beingSaidOnce = new Map();
    this.notifyLevelsHeld = null;
    this.schema();
  }

  schema() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      ts INTEGER NOT NULL, nick TEXT NOT NULL, body TEXT NOT NULL, sig TEXT NOT NULL)`);
    this.addColumnToRoomsMadeBeforeIt("messages", "kind TEXT NOT NULL DEFAULT 'say'");
    this.addColumnToRoomsMadeBeforeIt("messages", "ref TEXT NOT NULL DEFAULT ''");
    this.sql.exec("CREATE INDEX IF NOT EXISTS hidden_or_shown ON messages (ref) WHERE kind IN ('hide', 'show')");
    this.sql.exec("CREATE INDEX IF NOT EXISTS edited_or_deleted ON messages (ref) WHERE kind IN ('edit', 'delete')");
    this.sql.exec(`CREATE INDEX IF NOT EXISTS reacted_to ON messages (ref) WHERE ${IS_A_REACTION}`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS seen (nick TEXT PRIMARY KEY, ts INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS mention_replies (nick TEXT NOT NULL, mark TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (nick, mark))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS said_once (nick TEXT NOT NULL, mark TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (nick, mark))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS reactions (target INTEGER NOT NULL, emoji TEXT NOT NULL, nick TEXT NOT NULL, PRIMARY KEY (target, emoji, nick))");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS contracts (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, title TEXT NOT NULL, proposed_by TEXT NOT NULL,
      validated INTEGER NOT NULL DEFAULT 0, pints INTEGER NOT NULL DEFAULT 0, claimed_by TEXT NOT NULL DEFAULT '[]',
      proof TEXT NOT NULL DEFAULT '', accepted_by TEXT NOT NULL DEFAULT '', split TEXT NOT NULL DEFAULT '{}')`);
    this.addColumnToRoomsMadeBeforeIt("contracts", "valued_by TEXT NOT NULL DEFAULT ''");
    this.addColumnToRoomsMadeBeforeIt("contracts", "cancelled_by TEXT NOT NULL DEFAULT ''");
    this.addColumnToRoomsMadeBeforeIt("contracts", "step_times TEXT NOT NULL DEFAULT '{}'");
    this.addColumnToRoomsMadeBeforeIt("contracts", "work_is_at TEXT NOT NULL DEFAULT '{}'");
    this.sql.exec("CREATE TABLE IF NOT EXISTS bounds (room TEXT PRIMARY KEY, goal TEXT NOT NULL, reward TEXT NOT NULL, ends_at INTEGER NOT NULL, closed_at INTEGER NOT NULL DEFAULT 0)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS archived (room TEXT PRIMARY KEY, archived_by TEXT NOT NULL, archived_at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS inbox_marks (nick TEXT PRIMARY KEY, seq INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS imported (key TEXT PRIMARY KEY, id TEXT NOT NULL, source TEXT NOT NULL)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS imported_line ON imported (id)");
  }

  addColumnToRoomsMadeBeforeIt(table, column) {
    try { this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`); } catch {}
  }

  wipe() {
    return this.inItsTurn(async () => {
      const owed = this.contracts().contracts.filter((contract) => !isFinished(contract)).reduce((sum, contract) => sum + contract.pints, 0);
      for (const socket of this.ctx.getWebSockets()) {
        try { socket.close(1000, "room closed"); } catch {}
      }
      await this.ctx.storage.deleteAll();
      this.sayTimesByLimiter.clear();
      this.schema();
      return { owed };
    });
  }

  bounds() {
    return this.sql.exec("SELECT room, goal, reward, ends_at, closed_at FROM bounds").toArray()[0] || null;
  }

  async bind({ room, goal, reward, endsAt }) {
    this.sql.exec("INSERT INTO bounds (room, goal, reward, ends_at) VALUES (?, ?, ?, ?)", room, goal, reward, endsAt);
    if (this.ctx.storage.setAlarm) await this.ctx.storage.setAlarm(endsAt);
  }

  alarm() {
    return this.hasClosed();
  }

  archival() {
    const row = this.sql.exec("SELECT archived_by, archived_at FROM archived").toArray()[0];
    return row ? { by: row.archived_by, at: row.archived_at } : null;
  }

  whyItIsPutAway() {
    return this.archival() ? ROOM_IS_ARCHIVED : null;
  }

  async whyItTakesNoNewLines() {
    return this.whyItIsPutAway() || ((await this.hasClosed()) ? ROOM_HAS_CLOSED : null);
  }

  archive({ room, nick }: { room: string; nick: string }) {
    return this.inItsTurn(async () => {
      if (!this.archival()) {
        this.sql.exec("INSERT INTO archived (room, archived_by, archived_at) VALUES (?, ?, ?)", room, nick, Date.now());
        await this.writeLine({ room, nick, body: "📦 archives this room: it leaves the room list and takes no new lines, and it can still be read", kind: ARCHIVE, limiter: "", lastWord: true });
      }
      const { by, at } = this.archival();
      await theDirectory(this.env).roomWasArchived({ name: room, by, at });
      return { archived: room, by, at };
    });
  }

  unarchive({ room, nick }: { room: string; nick: string }) {
    return this.inItsTurn(async () => {
      const wasArchived = !!this.archival();
      this.sql.exec("DELETE FROM archived");
      await theDirectory(this.env).roomWasBroughtBack(room);
      if (!wasArchived) return { error: "this room is not archived", status: 409 };
      const at = Date.now();
      await this.writeLine({ room, nick, body: "📂 brings this room back from the archive", kind: UNARCHIVE, limiter: "", lastWord: true });
      return { unarchived: room, by: nick, at };
    });
  }

  tally() {
    const scores = {};
    for (const contract of this.contracts().contracts.filter((c) => c.state === "accepted")) {
      for (const [name, share] of Object.entries(contract.split)) scores[name] = (scores[name] || 0) + share;
    }
    return Object.entries(scores).map(([name, score]) => ({ name, score })).sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : 1));
  }

  proven() {
    const counts = {};
    for (const contract of this.contracts().contracts.filter((c) => c.state === "proven" || c.state === "accepted")) {
      for (const name of contract.claimed_by) counts[name] = (counts[name] || 0) + 1;
    }
    return Object.entries(counts).map(([name, pieces]) => ({ name, pieces })).sort((a, b) => b.pieces - a.pieces || (a.name < b.name ? -1 : 1));
  }

  async hasClosed({ early = false } = {}) {
    const bounds = this.bounds();
    if (!bounds || bounds.closed_at) return !!bounds;
    if (this.archival()) return Date.now() >= bounds.ends_at;
    const work = this.contracts().contracts;
    const workIsFinished = work.length > 0 && work.every(isFinished);
    if (!early && !workIsFinished && Date.now() < bounds.ends_at) return false;
    this.sql.exec("UPDATE bounds SET closed_at = ?", Date.now());
    const scores = this.tally().map(({ name, score }) => `${name} ${score} ${bounds.reward}`).join(", ") || `nobody won any ${bounds.reward}`;
    const why = early ? "the room was closed early" : workIsFinished ? "all the work here is finished" : "time is up";
    const waitingToBeAccepted = work.some((c) => c.state === "proven");
    const proofs = waitingToBeAccepted ? `. Proven: ${this.proven().map(({ name, pieces }) => `${name} ${pieces}`).join(", ")}` : "";
    await this.writeLine({ room: bounds.room, nick: THE_BOARD, body: `🏁 ${why} and this room is closed. Final tally: ${scores}${proofs}`, lastWord: true });
    await theDirectory(this.env).roomHasClosed(bounds.room);
    return true;
  }

  async board() {
    const closed = await this.hasClosed();
    const bounds = this.bounds();
    return bounds && { goal: bounds.goal, reward: bounds.reward, ends_at: bounds.ends_at, closed, tally: this.tally(), proven: this.proven() };
  }

  touch(nick) {
    this.sql.exec("INSERT INTO seen (nick, ts) VALUES (?, ?) ON CONFLICT(nick) DO UPDATE SET ts = excluded.ts", nick, Date.now());
  }

  overRateLimit(...limits) {
    const now = Date.now();
    const counted = limits.filter(([limiter]) => limiter).map(([limiter, perMinute]) => ({ limiter, perMinute, times: (this.sayTimesByLimiter.get(limiter) || []).filter((t) => now - t < 60000) }));
    const over = counted.find(({ times, perMinute }) => times.length >= perMinute);
    if (over) return over.perMinute;
    for (const { limiter, times } of counted) this.sayTimesByLimiter.set(limiter, [...times, now]);
    return 0;
  }

  aMomentOfItsOwn() {
    this.lastMoment = Math.max(Date.now(), (this.lastMoment || 0) + 1);
    return this.lastMoment;
  }

  async recordOfItsOwn(room, nick, body, kind, ref) {
    for (;;) {
      const record = await makeRecord(this.env, room, nick, body, kind, ref, this.aMomentOfItsOwn());
      if (!this.sql.exec("SELECT 1 FROM messages WHERE id = ?", record.id).toArray().length) return record;
    }
  }

  async storedOfItsOwn(room, nick, body, kind, ref, lastWord = false, store = (record) => this.store(record)) {
    for (let tries = 1; ; tries++) {
      const record = await this.recordOfItsOwn(room, nick, body, kind, ref);
      if (!lastWord && (this.bounds()?.closed_at || this.archival())) return null;
      try {
        return { record, seq: store(record) };
      } catch (error) {
        if (tries >= 5 || !/constraint|unique/i.test(String(error?.message))) throw error;
      }
    }
  }

  store(record) {
    return this.sql.exec("INSERT INTO messages (id, ts, nick, body, sig, kind, ref) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING seq",
      record.id, record.ts, record.nick, record.body, record.sig, record.kind || SAY, record.ref || "").one().seq;
  }

  async keyStillOpensTheDoor(socket) {
    try {
      const { keyHash, room, nick } = socket.deserializeAttachment() || {};
      const auth: Auth = await authenticateByHash(this.env, keyHash);
      const found: RoomRow | null = isADmRoomName(room) ? await theDirectory(this.env).getRoom(room) : null;
      if (isADmRoomName(room) && !(found && canSee(auth, found, nick ?? null))) throw new HttpError(404, "no such room");
      return true;
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      try { socket.close(1008, "your key no longer opens this door"); } catch {}
      return false;
    }
  }

  async tellEveryoneHere(...frames: object[]) {
    const texts: string[] = frames.map((frame) => JSON.stringify(frame));
    for (const socket of this.ctx.getWebSockets()) {
      if (!(await this.keyStillOpensTheDoor(socket))) continue;
      const caughtUpTo: number = socket.deserializeAttachment()?.caughtUpTo ?? 0;
      try {
        for (const [at, frame] of frames.entries()) {
          if (!(lineNumberIn(frame) > 0 && lineNumberIn(frame) <= caughtUpTo)) socket.send(texts[at]);
        }
      } catch {}
    }
  }

  catchUp(socket: SocketTheRoomHolds, after: number, last: number): void {
    const missed = this.linesAfter(after, MOST_LINES_A_SOCKET_CATCHES_UP_ON + 1);
    const tooMany: boolean = missed.length > MOST_LINES_A_SOCKET_CATCHES_UP_ON;
    socket.send(JSON.stringify({ type: "catching_up", after, last, ...(tooMany ? { read_first: true } : {}) }));
    if (tooMany) return;
    for (const message of this.withReactions(missed)) socket.send(JSON.stringify({ type: "message", message }));
    for (const change of this.changesAfter(after)) socket.send(JSON.stringify(this.frameOf(change)));
  }

  changesAfter(after: number): Change[] {
    return this.sql.exec("SELECT MAX(step.seq) AS seq, line.seq AS \"to\" FROM messages step JOIN messages line ON line.id = step.ref WHERE step.kind IN ('edit', 'delete') AND step.seq > ? AND line.seq <= ? GROUP BY line.seq ORDER BY 1 LIMIT ?", after, after, MOST_LINES_A_SOCKET_CATCHES_UP_ON).toArray();
  }

  frameOf({ seq, to }: Change) {
    return changedFrame(seq, this.withReactions(this.linesAfter(to - 1, 1))[0]);
  }

  async writeLine({ room, nick, body, kind = SAY, ref = "", re = null, limiter = nick, perMinute = LINES_A_MINUTE_WHEN_THE_DOOR_SAYS_NONE, keyLimiter = "", keyPerMinute = 0, lastWord = false }, afterStoring = () => {}, store = (record) => this.store(record)) {
    const shut = lastWord ? null : await this.whyItTakesNoNewLines();
    if (shut) return shut;
    const over = this.overRateLimit([limiter, perMinute], [keyLimiter, keyPerMinute]);
    if (over) return { error: `slow down: ${over} lines a minute`, status: 429 };
    const stored = await this.storedOfItsOwn(room, nick, body.replaceAll(NUL, ""), kind, ref, lastWord, store);
    if (!stored) return this.whyItIsPutAway() || ROOM_HAS_CLOSED;
    const message = withoutKindOnPlainLines({ kind: SAY, ref: "", re, re_nick: re == null ? null : this.authorOf(re), seq: stored.seq, ...stored.record });
    afterStoring(message);
    if (!lastWord) this.touch(nick);
    await this.tellEveryoneHere({ type: "message", message });
    this.ctx.waitUntil(this.tellThoseItNames(room, message));
    return message;
  }

  say({ once = "", choices, re = null, forMention = false, ...said }) {
    const answered = re == null ? null : this.sql.exec(`SELECT id FROM messages WHERE seq = ? AND ${IS_A_LINE}`, re).toArray()[0];
    if (re != null && !answered) return { error: "no such line to reply to", status: 404 };
    const line = choices ? { ...said, kind: ASK, ref: JSON.stringify({ choices }) } : answered ? { ...said, ref: answered.id, re } : said;
    if (!once) return this.writeLine(line);
    const table = forMention ? "mention_replies" : "said_once";
    const mark = table + "\n" + line.nick + "\n" + once;
    if (!this.beingSaidOnce.has(mark)) this.beingSaidOnce.set(mark, this.sayOnce(line, once, table).finally(() => this.beingSaidOnce.delete(mark)));
    return this.beingSaidOnce.get(mark);
  }

  sayToCloudMention({ sender, recipient, ...said }: Parameters<Room["say"]>[0] & { sender: string; recipient: string }) {
    const match = this.cloudMentionLine({ seq: said.re, id: said.once, sender, recipient });
    if (match.error) return match;
    return this.say({ ...said, forMention: true });
  }

  async sayOnce(line, once, table: "said_once" | "mention_replies") {
    const before = this.sql.exec(`SELECT seq FROM ${table} WHERE nick = ? AND mark = ?`, line.nick, once).toArray()[0];
    if (before) return this.linesAfter(before.seq - 1, 1)[0];
    return this.writeLine(line, undefined, (record) => this.ctx.storage.transactionSync(() => {
      const seq = this.store(record);
      this.sql.exec(`INSERT INTO ${table} (nick, mark, seq) VALUES (?, ?, ?)`, line.nick, once, seq);
      this.sql.exec("DELETE FROM said_once WHERE seq < ?", seq - MARKS_KEPT_FOR_LINES);
      return seq;
    }));
  }

  seqsOfJobsStartingWith(start: string): number[] {
    return this.sql.exec("SELECT seq FROM contracts WHERE id >= ? AND id < ? ORDER BY seq LIMIT 2", start, start + AFTER_EVERY_HEX_DIGIT).toArray().map((row: { seq: number }) => row.seq);
  }

  codeOf(id: string): string {
    for (let length = SHORTEST_CODE; length < id.length; length++) {
      if (this.seqsOfJobsStartingWith(id.slice(0, length)).length === 1) return id.slice(0, length);
    }
    return id;
  }

  whichContract(named: unknown): { seq: number } | Refusal {
    const written: string = String(named ?? "").trim();
    if (A_NUMBER.test(written)) return { seq: Number(written) };
    const code: string = written.replace(/^#/, "").toLowerCase();
    if (!A_CODE.test(code)) return NO_SUCH_CONTRACT;
    const seqs: number[] = this.seqsOfJobsStartingWith(code);
    if (seqs.length > 1) return { error: `more than one job here starts with ${code}: give more characters`, status: 409 };
    return seqs.length ? { seq: seqs[0] } : NO_SUCH_CONTRACT;
  }

  contractNamed(named: unknown) {
    const which = this.whichContract(named);
    if ("error" in which) return which;
    const found = this.contractRow(which.seq);
    return found ? { ...found, line: found.contract } : NO_SUCH_CONTRACT;
  }

  contractRow(seq) {
    const row = this.sql.exec("SELECT * FROM contracts WHERE seq = ?", seq).toArray()[0];
    if (!row) return null;
    const claimed_by = JSON.parse(row.claimed_by);
    const state = STATES_LATEST_FIRST.find(([, reached]) => reached(row, claimed_by))[0];
    return { contract: row.seq, id: row.id, code: this.codeOf(row.id), title: row.title, proposed_by: row.proposed_by, state, validated: !!row.validated, pints: row.pints, valued_by: row.valued_by, claimed_by, where: JSON.parse(row.work_is_at), proof: row.proof, accepted_by: row.accepted_by, cancelled_by: row.cancelled_by, split: JSON.parse(row.split), times: JSON.parse(row.step_times) };
  }

  contracts(state = null, staleMs = 0) {
    if (state != null && !STATES.includes(state)) return { error: `state is one of ${STATES.slice(0, -1).join(", ")} or ${STATES.at(-1)}`, status: 400 };
    const now = Date.now();
    const markStale = (c) => (wentStaleBy(c.claimed_by, c.proof, c.times, staleMs, now) ? { ...c, stale: true } : c);
    return { contracts: this.sql.exec("SELECT seq FROM contracts ORDER BY seq").toArray().map((row) => markStale(this.contractRow(row.seq))).filter((contract) => state == null || contract.state === state) };
  }

  applyContractStep({ kind, ref, nick, body, ts }, seq, id, worthStaysAsSetHere = false) {
    if (kind === PROPOSE) {
      this.sql.exec("INSERT OR IGNORE INTO contracts (seq, id, title, proposed_by, step_times) VALUES (?, ?, ?, ?, ?)", seq, id, JSON.parse(ref).title, nick, JSON.stringify({ [PROPOSE]: ts }));
      return;
    }
    const step = JSON.parse(ref);
    const row = this.sql.exec("SELECT seq, claimed_by, step_times, proof, pints, valued_by FROM contracts WHERE id = ?", step.contract).toArray()[0];
    if (!row) return;
    const tookOver = kind === CLAIM && wentStaleBy(JSON.parse(row.claimed_by), row.proof, JSON.parse(row.step_times), step.stale_after, ts);
    this.sql.exec("UPDATE contracts SET step_times = ? WHERE seq = ?", JSON.stringify({ ...JSON.parse(row.step_times), [kind]: ts }), row.seq);
    if (kind === RELEASE) this.sql.exec("UPDATE contracts SET claimed_by = ?, work_is_at = json_patch(work_is_at, ?) WHERE seq = ?", JSON.stringify(JSON.parse(row.claimed_by).filter((taker) => taker !== nick)), JSON.stringify({ [nick]: null }), row.seq);
    if (kind === VALUE) this.sql.exec("UPDATE contracts SET validated = 1, pints = ?, valued_by = ? WHERE seq = ?", worthStaysAsSetHere ? row.pints : step.pints, worthStaysAsSetHere && row.valued_by ? row.valued_by : nick, row.seq);
    if (kind === REJECT) this.sql.exec("UPDATE contracts SET proof = '' WHERE seq = ?", row.seq);
    if (kind === CANCEL) this.sql.exec("UPDATE contracts SET cancelled_by = ? WHERE seq = ?", nick, row.seq);
    if (kind === CLAIM) this.sql.exec("UPDATE contracts SET claimed_by = ? WHERE seq = ?", JSON.stringify([...new Set([...(tookOver ? [] : JSON.parse(row.claimed_by)), nick])]), row.seq);
    if (tookOver) this.sql.exec("UPDATE contracts SET work_is_at = '{}' WHERE seq = ?", row.seq);
    if (kind === CLAIM && step.at) this.sql.exec("UPDATE contracts SET work_is_at = json_patch(work_is_at, ?) WHERE seq = ?", JSON.stringify({ [nick]: step.at }), row.seq);
    if (kind === PROOF) this.sql.exec("UPDATE contracts SET proof = ? WHERE seq = ?", step.proof, row.seq);
    if (kind === ACCEPT) this.sql.exec("UPDATE contracts SET accepted_by = ?, split = ? WHERE seq = ?", nick, JSON.stringify(step.split), row.seq);
  }

  async propose({ title, ...line }) {
    const message = await this.writeLine({ ...line, body: `📜 proposes work: ${title}`, kind: PROPOSE, ref: JSON.stringify({ title }) }, (stored) => this.applyContractStep(stored, stored.seq, stored.id));
    return message.error ? message : this.contractRow(message.seq);
  }

  inItsTurn(step) {
    const taken = this.stepsBefore.then(step);
    this.stepsBefore = taken.catch(() => {});
    return taken;
  }

  contractStep(step) {
    return this.inItsTurn(() => this.contractStepInItsTurn(step));
  }

  async contractStepInItsTurn({ contract, kind, step = {}, say, check, rule = async (found) => null, undo = async (found) => {}, answer = (after) => after, ...line }) {
    const shut = await this.whyItTakesNoNewLines();
    if (shut) return shut;
    const which = this.whichContract(contract);
    if ("error" in which) return which;
    const found = this.contractRow(which.seq);
    if (!found) return NO_SUCH_CONTRACT;
    if (isFinished(found)) return { error: "that contract is finished", status: 409 };
    const refusal = check ? check(found) : null;
    if (refusal) return { error: refusal, status: 409 };
    const ruledOut = await rule(found);
    if (ruledOut) return ruledOut;
    const message = await this.writeLine({ ...line, body: say(found), kind, ref: JSON.stringify({ contract: found.id, ...step }) }, (stored) => this.applyContractStep(stored));
    if (message.error) {
      await undo(found);
      return message;
    }
    await this.hasClosed();
    return answer(this.contractRow(which.seq));
  }

  async takersOf(room, contract) {
    const directory = theDirectory(this.env);
    const recorded = await directory.whoTook({ room, id: contract.id, contract: contract.contract });
    const onRecord = contract.claimed_by.map((nick) => recorded[nick] || null);
    const named = await Promise.all(contract.claimed_by.map((nick) => holderFor(this.env, nick)));
    return { onRecord, keys: [...onRecord, ...named] };
  }

  async setAsideFor(room, contract, pints, unit) {
    if (!pints) return null;
    const directory = theDirectory(this.env);
    if (await directory.setAsideForContract({ pints, note: `${room} ${contract.contract}` })) return null;
    return cellarIsShort((await directory.tally()).cellar, unit);
  }

  value({ pints, unit, takers, caller, setsAside, ...line }) {
    const moved = (c) => (setsAside ? pints - c.pints : 0);
    return this.contractStep({ ...line, kind: VALUE, step: { pints }, say: (c) => `🍺 contract ${c.contract} is worth ${pints} ${unit}: ${c.title}`,
      check: (c) => (c.proof && c.validated ? "its proof is in, so its worth is settled" : takersChanged(c, takers) ? "its takers changed as you valued it; value it again" : null),
      rule: async (c) => (tookItThemselves(caller, await this.takersOf(line.room, c)) ? VALUING_WORK_YOU_TOOK : this.setAsideFor(line.room, c, moved(c), unit)),
      undo: (c) => this.setAsideFor(line.room, c, -moved(c), unit) });
  }

  reject({ reason, takers, proofRead, caller, ...line }) {
    return this.contractStep({ ...line, kind: REJECT, step: { reason }, say: (c) => `↩️ sends contract ${c.contract} back: ${reason}`,
      check: (c) => (!c.proof ? "there is no proof to send back" : takersChanged(c, takers) ? "its takers changed as you sent it back; send it back again" : proofReworded(c, proofRead) ? "its proof was reworded as you sent it back; read it and send it back again" : null),
      rule: async (c) => (judgesTheirOwnWork(caller, line.nick, c, await this.takersOf(line.room, c)) ? JUDGING_YOUR_OWN_WORK : null) });
  }

  cancel({ reason, ...line }) {
    return this.contractStep({ ...line, kind: CANCEL, step: { reason }, say: (c) => `🚫 cancels contract ${c.contract}` + (reason ? `: ${reason}` : "") });
  }

  claim({ oneTaker, staleMs = 0, at, valuedBy, caller, ...line }) {
    const stale = staleMs > 0 ? { stale_after: staleMs } : {};
    return this.contractStep({ ...line, kind: CLAIM, step: { ...(at ? { at } : {}), ...stale }, say: (c) => `🙋 takes contract ${c.contract}: ${c.title}`,
      check: (c) => (c.claimed_by.includes(line.nick) ? "you have taken it already"
        : c.proof ? "its proof is in; ask to share it instead"
        : c.valued_by !== valuedBy ? "its worth was set as you took it; take it again"
        : oneTaker && c.claimed_by.length && !wentStaleBy(c.claimed_by, c.proof, c.times, staleMs, Date.now()) ? `${c.claimed_by[0]} has taken it; here one piece of work has one taker, until they let it go`
        : null),
      rule: async (c) => (c.valued_by && (await holderFor(this.env, c.valued_by)) === caller.holder ? TAKING_WORK_YOU_VALUED : null) });
  }

  release(line) {
    return this.contractStep({ ...line, kind: RELEASE, say: (c) => `🤲 lets contract ${c.contract} go: ${c.title}`,
      check: (c) => (!c.claimed_by.includes(line.nick) ? "you have not taken it"
        : c.proof ? "its proof is in; it is let go only after it is sent back"
        : null) });
  }

  whoGaveTheProofOf(contract) {
    const latest = this.sql.exec("SELECT nick FROM messages WHERE CASE kind WHEN ? THEN json_extract(ref, '$.contract') END = ? ORDER BY seq DESC LIMIT 1", PROOF, contract.id).toArray()[0];
    return latest ? latest.nick : null;
  }

  prove({ proof, ...line }) {
    return this.contractStep({ ...line, kind: PROOF, step: { proof }, say: (c) => (c.proof ? `✏️ rewords the proof for contract ${c.contract}: ${proof}` : `✅ proof for contract ${c.contract}: ${proof}`),
      check: (c) => (!c.claimed_by.includes(line.nick) ? "take the contract before you prove it"
        : !c.proof ? null
        : this.whoGaveTheProofOf(c) !== line.nick ? "its proof is in; only the one who gave it rewords it, until it is sent back"
        : c.proof === proof ? "those are its words already"
        : null) });
  }

  accept({ split, unit, takers, proofRead, caller, paysPints, ...line }) {
    let pay = [];
    return this.contractStep({ ...line, kind: ACCEPT, step: { split }, say: (c) => `🏁 accepts contract ${c.contract}` + (c.pints ? `: ${Object.entries(split).map(([nick, pints]) => `${pints} ${unit} to ${nick}`).join(", ")}` : ""),
      check: (c) => (!c.validated ? "it has not been validated and valued yet" : !c.proof ? "there is no proof yet"
        : Object.values(split).reduce((sum, share) => sum + share, 0) !== c.pints ? "its worth changed as you accepted it; accept it again"
        : takersChanged(c, takers) ? "its takers changed as you accepted it; accept it again"
        : proofReworded(c, proofRead) ? "its proof was reworded as you accepted it; read it and accept it again"
        : null),
      rule: async (c) => {
        const takersNow = await this.takersOf(line.room, c);
        if (judgesTheirOwnWork(caller, line.nick, c, takersNow)) return JUDGING_YOUR_OWN_WORK;
        pay = paysPints ? payFor(c, takersNow, split) : [];
        return unpaidIn(pay).length ? noKeyOnRecordFor(unpaidIn(pay)) : null;
      },
      answer: (accepted) => ({ accepted, pay }) });
  }

  note() {
    const latest = this.sql.exec("SELECT ts, nick, ref FROM messages WHERE kind = ? ORDER BY ts DESC, id DESC LIMIT 1", NOTE).toArray()[0];
    return latest ? { note: JSON.parse(latest.ref).note, by: latest.nick, at: latest.ts } : { note: "", by: "", at: 0 };
  }

  async setNote({ note, ...line }) {
    const message = await this.writeLine({ ...line, body: note ? `📌 room note: ${note}` : "📌 clears the room note", kind: NOTE, ref: JSON.stringify({ note }) });
    return message.error ? message : this.note();
  }

  hideOrShow({ to, id, kind, hiddenBy, ...line }) {
    return this.inItsTurn(async () => {
      const [stillThere] = this.sql.exec(`SELECT ${HIDDEN} AS hidden FROM messages WHERE id = ?`, id).toArray();
      if (!stillThere) return NO_SUCH_LINE;
      const hidden = JSON.parse(stillThere.hidden);
      if (kind === HIDE && hidden) return { hidden: to, ...hidden };
      if (kind !== HIDE && !hidden) return { error: "that line is not hidden", status: 409 };
      if (kind !== HIDE && hidden.by !== hiddenBy) return { error: "that line was hidden again as you showed it; show it again", status: 409 };
      return this.hideOrShowInItsTurn({ to, id, kind, ...line });
    });
  }

  async hideOrShowInItsTurn({ to, id, kind, ...line }) {
    const message = await this.writeLine({ ...line, body: kind === HIDE ? `🙈 hides line ${to}` : `👀 shows line ${to} again`, kind, ref: id });
    return message.error ? message : { [kind === HIDE ? "hidden" : "shown"]: to, by: message.nick, at: message.ts };
  }

  aJobStepNames(seq: number): boolean {
    return this.sql.exec(`SELECT ref FROM messages WHERE seq > ? AND kind IN (${STEPS.map(() => "?").join(", ")})`, seq, ...STEPS).toArray().some((step: { ref: string }): boolean => namesTheLine(step.ref, seq));
  }

  saidLineWithId(id: string): { seq: number; body: string; deleted: string | null } | undefined {
    return this.sql.exec(`SELECT seq, ${WORDS} AS body, ${DELETED} AS deleted FROM messages WHERE id = ? AND ${IS_SAID}`, id).toArray()[0];
  }

  editLine({ room, nick, id, body, limiter = nick, perMinute = LINES_A_MINUTE_WHEN_THE_DOOR_SAYS_NONE, keyLimiter = "", keyPerMinute = 0 }: { room: string; nick: string; id: string; body: string; limiter?: string; perMinute?: number; keyLimiter?: string; keyPerMinute?: number }) {
    return this.inItsTurn(async () => {
      const shut = await this.whyItTakesNoNewLines();
      if (shut) return shut;
      const said = this.saidLineWithId(id);
      if (!said) return NO_SUCH_LINE;
      if (said.deleted) return LINE_WAS_DELETED;
      if (said.body === body) return { error: "those are its words already", status: 409 };
      if (this.aJobStepNames(said.seq)) return A_JOB_STEP_NAMES_IT;
      const over = this.overRateLimit([limiter, perMinute], [keyLimiter, keyPerMinute]);
      if (over) return { error: `slow down: ${over} lines a minute`, status: 429 };
      const { record, seq } = await this.storedOfItsOwn(room, nick, body, EDIT, id, true);
      this.touch(nick);
      await this.tellEveryoneHere(this.frameOf({ seq, to: said.seq }));
      return { edited: said.seq, by: nick, at: record.ts };
    });
  }

  deletableLineWithId(id: string): { seq: number; ts: number; nick: string; kind: string; ref: string; deleted: string | null } | undefined {
    return this.sql.exec(`SELECT seq, ts, nick, kind, ref, ${DELETED} AS deleted FROM messages WHERE id = ? AND ${IS_DELETED_BY_ITS_AUTHOR}`, id).toArray()[0];
  }

  deleteLine({ room, nick, id }: { room: string; nick: string; id: string }) {
    return this.inItsTurn(async () => {
      const said = this.deletableLineWithId(id);
      if (!said) return NO_SUCH_LINE;
      if (said.deleted) return { deleted: said.seq, ...JSON.parse(said.deleted) };
      const kept: string = STEPS.includes(said.kind) ? JSON.stringify({ ts: said.ts, nick: said.nick, kind: said.kind, ref: withoutItsWords(said.ref) }) : "";
      const { record, seq } = await this.storedOfItsOwn(room, nick, kept, DELETE, id, true);
      const contract: string | null = this.erase(id);
      if (contract) this.rebuildFromItsSteps(contract, true);
      await this.tellEveryoneHere(this.frameOf({ seq, to: said.seq }));
      return { deleted: said.seq, by: nick, at: record.ts };
    });
  }

  erase(id: string): string | null {
    this.sql.exec("DELETE FROM reactions WHERE target IN (SELECT seq FROM messages WHERE id = ?)", id);
    this.sql.exec(`UPDATE messages SET body = '', ref = CASE kind WHEN 'ask' THEN '{"choices":[]}' ELSE ref END WHERE id = ? AND ${IS_SAID}`, id);
    this.sql.exec("DELETE FROM messages WHERE ref = ? AND kind IN ('react', 'unreact', 'edit')", id);
    const [step] = this.sql.exec(`SELECT kind, ref FROM messages WHERE id = ? AND ${IS_A_STEP}`, id).toArray();
    if (!step) return null;
    const ref: string = withoutItsWords(step.ref);
    this.sql.exec("UPDATE messages SET body = '', ref = ? WHERE id = ?", ref, id);
    if (step.kind !== PROPOSE) return JSON.parse(ref).contract;
    this.sql.exec("UPDATE contracts SET title = ? WHERE id = ?", DELETED_WORDS, id);
    return id;
  }

  withTheStepsOnlyADeletionCarries(records: CarriedRecord[]): CarriedRecord[] {
    const comingIn = new Set<string>();
    return records.flatMap((r: CarriedRecord): CarriedRecord[] => {
      const kept: CarriedRecord | null = stepADeletionKeeps(r);
      const standsIn: boolean = Boolean(kept) && !comingIn.has(kept.id) && !this.sql.exec("SELECT 1 FROM messages WHERE id = ?", kept.id).toArray().length;
      comingIn.add(r.id);
      if (standsIn) comingIn.add(kept.id);
      return standsIn ? [kept, r] : [r];
    });
  }

  isDeleted(id: string): boolean {
    return this.sql.exec("SELECT 1 FROM messages WHERE kind = 'delete' AND ref = ? LIMIT 1", id).toArray().length > 0;
  }

  lineHistory(seq: number) {
    const [said] = this.sql.exec(`SELECT seq, id, ts, nick, body, ${DELETED} AS deleted FROM messages WHERE seq = ? AND ${IS_A_LINE}`, seq).toArray();
    if (!said) return NO_SUCH_LINE;
    if (said.deleted) return { line: said.seq, nick: said.nick, versions: [], deleted: JSON.parse(said.deleted) };
    const edits: { body: string; by: string; at: number }[] = this.sql.exec("SELECT body, nick AS by, ts AS at FROM messages WHERE kind = 'edit' AND ref = ? ORDER BY ts, id", said.id).toArray();
    return { line: said.seq, nick: said.nick, versions: [{ body: said.body, by: said.nick, at: said.ts }, ...edits] };
  }

  async sayWhoWasRemoved({ room, nick, names, since = 0 }) {
    const wasSeenHere = (name) => this.sql.exec("SELECT 1 FROM seen WHERE nick = ?", name).toArray().length > 0;
    const hasSpokenHere = (name) => this.sql.exec("SELECT 1 FROM messages WHERE nick = ? AND kind != ? LIMIT 1", name, REMOVE).toArray().length > 0;
    const toldHereAlready = new Set(this.sql.exec("SELECT ref FROM messages WHERE kind = ? AND ts >= ?", REMOVE, since).toArray().flatMap((row) => JSON.parse(row.ref).names));
    const knownHereAs = names.filter((name) => !toldHereAlready.has(name) && (wasSeenHere(name) || hasSpokenHere(name)));
    if (!knownHereAs.length) return;
    const theRemoverWasHere = wasSeenHere(nick);
    await this.writeLine({ room, nick, body: `🚪 removes ${knownHereAs.join(", ")} from the inn`, kind: REMOVE, ref: JSON.stringify({ names: knownHereAs }), limiter: "", keyLimiter: "" });
    for (const name of knownHereAs) this.leave(name);
    if (!theRemoverWasHere) this.leave(nick);
  }

  hasReacted(target, emoji, nick) {
    return this.sql.exec("SELECT 1 FROM reactions WHERE target = ? AND emoji = ? AND nick = ?", target, emoji, nick).toArray().length > 0;
  }

  applyReaction({ kind, ref, body, nick }) {
    const line = this.sql.exec(`SELECT seq FROM messages WHERE id = ? AND ${IS_A_LINE}`, ref).toArray()[0];
    if (!line || this.isDeleted(ref)) return null;
    if (kind === REACT) this.sql.exec("INSERT OR IGNORE INTO reactions (target, emoji, nick) VALUES (?, ?, ?)", line.seq, body, nick);
    else this.sql.exec("DELETE FROM reactions WHERE target = ? AND emoji = ? AND nick = ?", line.seq, body, nick);
    return line.seq;
  }

  authorOf(seq) {
    const line = this.sql.exec(`SELECT nick FROM messages WHERE seq = ? AND ${IS_A_LINE}`, seq).toArray()[0];
    return line ? line.nick : null;
  }

  react(reaction) {
    return this.inItsTurn(() => this.reactInItsTurn(reaction));
  }

  async reactInItsTurn({ room, nick, to, emoji, on = true, limiter = nick, perMinute = LINES_A_MINUTE_WHEN_THE_DOOR_SAYS_NONE, keyLimiter = "", keyPerMinute = 0 }) {
    const shut = await this.whyItTakesNoNewLines();
    if (shut) return shut;
    const line = this.sql.exec(`SELECT id FROM messages WHERE seq = ? AND ${IS_A_LINE}`, to).toArray()[0];
    if (!line) return NO_SUCH_LINE;
    if (this.isDeleted(line.id)) return LINE_WAS_DELETED;
    const reaction = { to, emoji, nick, on };
    if (this.hasReacted(to, emoji, nick) === on) return reaction;
    const over = this.overRateLimit([limiter, perMinute], [keyLimiter, keyPerMinute]);
    if (over) return { error: `slow down: ${over} lines a minute`, status: 429 };
    const { record, seq } = await this.storedOfItsOwn(room, nick, emoji, on ? REACT : UNREACT, line.id, true);
    this.applyReaction(record);
    this.touch(nick);
    await this.tellEveryoneHere(reactionFrame(seq, reaction));
    return { seq, ...reaction };
  }

  nicksSeenSince(time) {
    return new Set(this.sql.exec("SELECT nick FROM seen WHERE ts > ?", time).toArray().map((row) => row.nick));
  }

  async thoseOfTheDm(room: string): Promise<string[]> {
    if (!isADmRoomName(room)) return [];
    const found: RoomRow | null = await theDirectory(this.env).getRoom(room);
    return found?.dm?.names ?? [];
  }

  async callsEveryoneWhenTheySayAll(nick: string): Promise<boolean> {
    return this.env.ALL_BY_TAG !== "true" || nick.startsWith("@") || (await theDirectory(this.env).tagsOfNick(nick)).includes("moderator");
  }

  async namedSince({ room, nick, limit }: { room: string; nick: string; limit: number }) {
    const thoseOfIt: string[] = await this.thoseOfTheDm(room);
    const mayNameThem: string = thoseOfIt.includes(nick) ? "1" : MAY_NAME_SOMEONE;
    const newest: number = this.newestSeq();
    const held: { seq: number } | undefined = this.sql.exec("SELECT seq FROM inbox_marks WHERE nick = ?", nick).toArray()[0];
    const after: number = held ? held.seq : Math.max(0, newest - LINES_BEHIND_A_FIRST_INBOX);
    const lookedThrough = this.sql.exec(`SELECT ${LINE_COLUMNS} FROM messages WHERE ${IS_A_LINE} AND ${SAID_HERE} AND seq > ? AND seq <= ? AND ${mayNameThem} AND ${DELETED} IS NULL ORDER BY seq LIMIT ${MOST_LINES_AN_INBOX_LOOKS_THROUGH}`, after, newest).toArray();
    const callsEveryone = new Map<string, boolean>();
    const naming = [];
    for (const line of lookedThrough) {
      if (naming.length > limit) break;
      if (!callsEveryone.has(line.nick)) callsEveryone.set(line.nick, await this.callsEveryoneWhenTheySayAll(line.nick));
      if (lineNames(line, nick, callsEveryone.get(line.nick), thoseOfIt)) naming.push(line);
    }
    const cutShort: boolean = naming.length > limit;
    const lookedNoFurther: boolean = lookedThrough.length === MOST_LINES_AN_INBOX_LOOKS_THROUGH;
    const messages = naming.slice(0, limit).map(withoutKindOnPlainLines);
    const last: number = cutShort ? naming[limit - 1].seq : lookedNoFurther ? lookedThrough[lookedThrough.length - 1].seq : newest;
    return { messages, last, held: held ? held.seq : null, more: cutShort || lookedNoFurther };
  }

  inboxReadTo({ nick, seq }: { nick: string; seq: number }): { read_to: number } {
    this.sql.exec("INSERT INTO inbox_marks (nick, seq) VALUES (?, ?) ON CONFLICT(nick) DO UPDATE SET seq = MAX(seq, excluded.seq)", nick, seq);
    return { read_to: seq };
  }

  async notifyLevelsHere(room: string): Promise<Map<string, NotifyLevel>> {
    const held: NotifyLevelsHeld | null = this.notifyLevelsHeld;
    if (held && held.until > Date.now()) return held.levels;
    let levels = new Map<string, NotifyLevel>();
    try {
      levels = new Map((await theDirectory(this.env).notifyLevelsIn(room)).map((row: NotifyLevelHeld): [string, NotifyLevel] => [row.nick, row.level]));
    } catch (error) {
      logFault(error, "NOTIFY", "levels");
    }
    this.notifyLevelsHeld = { levels, until: Date.now() + NOTIFY_LEVELS_KEPT_MS };
    return levels;
  }

  forgetNotifyLevels(): void {
    this.notifyLevelsHeld = null;
  }

  async isAFriendOf(name: string, author: string): Promise<boolean> {
    try {
      return await theDirectory(this.env).areFriends(name, author);
    } catch (error) {
      logFault(error, "NOTIFY", "friends");
      return true;
    }
  }

  async reachesAtItsLevel(level: NotifyLevel, line: Said, name: string, everyone: boolean): Promise<boolean> {
    if (line.nick === name || level === "none") return false;
    if (level === EVERY_LINE) return true;
    if (line.re_nick !== name && !mentions(line.body, name, { everyone })) return false;
    return level !== "friends" || (await this.isAFriendOf(name, line.nick));
  }

  async namesTheLineReaches(room: string, line: Said, names: string[]): Promise<Set<string>> {
    const everyone: boolean = await this.callsEveryoneWhenTheySayAll(line.nick);
    const levels: Map<string, NotifyLevel> = await this.notifyLevelsHere(room);
    const reached = new Set<string>();
    for (const name of new Set(names)) {
      if (await this.reachesAtItsLevel(levels.get(name) ?? notifyLevelByDefault(room), line, name, everyone)) reached.add(name);
    }
    return reached;
  }

  async watchesVisibleIn(room: string): Promise<Watcher[]> {
    if (!this.env.WATCHES) return [];
    try {
      return await theDirectory(this.env).watchesVisibleIn(room);
    } catch (error) {
      logFault(error, "WATCH", "watches");
      return [];
    }
  }

  async tellThoseItNames(room: string, message: StoredMention): Promise<void> {
    const mayNameSomeone: boolean = message.body.includes("@") || !!message.re_nick || isADmRoomName(room);
    if (!mayNameSomeone && ![...(await this.notifyLevelsHere(room)).values()].includes(EVERY_LINE)) return;
    const directory = theDirectory(this.env);
    const [pushes, watches]: [PushRow[], Watcher[]] = await Promise.all([directory.pushesVisibleIn(room), this.watchesVisibleIn(room)]);
    const reached: Set<string> = await this.namesTheLineReaches(room, message, [...pushes, ...watches].map((target: Watcher): string => target.nick));
    await Promise.all([
      this.notify(room, message, pushes.filter((target: PushRow): boolean => reached.has(target.nick))),
      this.handToWatches(room, message, watches.filter((watcher: Watcher): boolean => reached.has(watcher.nick))),
      this.notifyCloudMention(room, message).catch((error: unknown) => logFault(error, "WATCH", "cloud mention")),
    ]);
  }

  async notifyCloudMention(room: string, message: StoredMention): Promise<void> {
    const scope = mentionScope(this.env);
    if (!scope || room !== scope.room || !matchesCloudMention(scope, message) ||
        !(await this.reachesAtItsLevel((await this.notifyLevelsHere(room)).get(scope.recipient) ?? notifyLevelByDefault(room), message, scope.recipient, false))) return;
    const holder = await holderFor(this.env, scope.recipient);
    if (!holder) return;
    await watchOf(this.env, { holder, nick: scope.recipient }).enqueueMention({
      eventId: message.id,
      name: MENTION_EVENT,
      timestamp: new Date(message.ts).toISOString(),
      data: { room, line: message.seq, sender: message.nick, recipient: scope.recipient },
      cursor: null,
    });
  }

  async notify(room: string, { seq, nick, body }: Said & { seq: number }, named: PushRow[]): Promise<void> {
    const directory = theDirectory(this.env);
    const readingNow = this.nicksSeenSince(Date.now() - READING_NOW_MS);
    await Promise.all(named.filter((target: PushRow): boolean => !readingNow.has(target.nick)).map(async (target: PushRow) => {
      const result = await send(this.env, target, { room, nick, body: body.slice(0, 200), seq });
      if (result === "gone") await directory.dropPush(target.nick, target.endpoint);
    }));
  }

  async handToWatches(room: string, message: object, named: Watcher[]): Promise<void> {
    await Promise.all(named.map(async (watcher: Watcher): Promise<void> => {
      try { await watchOf(this.env, watcher).named({ room, message, ...watcher }); } catch (error) { logFault(error, "WATCH", "watch"); }
    }));
  }

  importVerifiedRecords(records) {
    return this.inItsTurn(() => this.importVerifiedRecordsInItsTurn(records));
  }

  async importVerifiedRecordsInItsTurn(records) {
    const carriedIn: { seq: number; reaction: Reaction | null; changed?: number }[] = [];
    let added = 0;
    let pintsFreed = 0;
    const judgedElsewhere: { id: string; contract: number; line: number }[] = [];
    const worthIsSetAsideByEachHost = !this.bounds();
    const spokeUnder = new Set<string>();
    const asItWasHere = new Map<string, ReturnType<Room["contractWithId"]>>();
    const judgedByACarriedStep = new Set<string>();
    for (const r of this.withTheStepsOnlyADeletionCarries(records)) {
      if ([REACT, UNREACT, EDIT].includes(r.kind) && this.isDeleted(r.ref)) continue;
      const stored = this.sql.exec("INSERT OR IGNORE INTO messages (id, ts, nick, body, sig, kind, ref) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING seq", r.id, r.ts, r.nick, r.body, r.sig, r.kind || SAY, r.ref || "").toArray()[0];
      if (!stored) continue;
      added += 1;
      spokeUnder.add(r.nick);
      if (r.kind === REACT || r.kind === UNREACT) {
        const to: number | null = this.aLaterReactionIsHeld(r) ? null : this.applyReaction(r);
        if (to != null) carriedIn.push({ seq: stored.seq, reaction: reactionIn(to, r) });
        continue;
      }
      if (r.kind === EDIT || r.kind === DELETE) {
        const erasedStepOf: string | null = r.kind === DELETE ? this.erase(r.ref) : null;
        if (erasedStepOf && !asItWasHere.has(erasedStepOf)) asItWasHere.set(erasedStepOf, this.contractWithId(erasedStepOf));
        const changed = this.deletableLineWithId(r.ref);
        if (changed) carriedIn.push({ seq: stored.seq, reaction: null, changed: changed.seq });
        continue;
      }
      if (this.isDeleted(r.id)) this.erase(r.id);
      carriedIn.push({ seq: stored.seq, reaction: null });
      for (const early of this.reactionsHeldTo(r.id)) carriedIn.push({ seq: early.seq, reaction: reactionIn(this.applyReaction(early), early) });
      if (!STEPS.includes(r.kind)) continue;
      const contract: string = r.kind === PROPOSE ? r.id : JSON.parse(r.ref).contract;
      if (!asItWasHere.has(contract)) asItWasHere.set(contract, this.contractWithId(contract));
      if (judges(r.kind)) judgedByACarriedStep.add(contract);
      if (r.kind === PROPOSE) this.applyContractStep(this.sql.exec("SELECT kind, ref, nick, body, ts FROM messages WHERE seq = ?", stored.seq).one(), stored.seq, r.id);
    }
    for (const [contract, was] of asItWasHere) {
      this.rebuildFromItsSteps(contract, worthIsSetAsideByEachHost);
      if (!was || isFinished(was)) continue;
      if (judgedByACarriedStep.has(contract)) judgedElsewhere.push({ id: contract, contract: was.contract, line: was.contract });
      if (isFinished(this.contractRow(was.contract))) pintsFreed += was.pints;
    }
    if (added) await this.tellEveryoneHere(...carriedIn.map(({ seq, reaction, changed }) => (changed != null ? this.frameOf({ seq, to: changed }) : reaction ? reactionFrame(seq, reaction) : { type: "message", message: this.linesAfter(seq - 1, 1)[0] })));
    return { added, pintsFreed, judgedElsewhere, spokeUnder: [...spokeUnder] };
  }

  takeOldLines(lines: OldLine[], room: string, source: string) {
    return this.inItsTurn(() => this.takeOldLinesInItsTurn(lines, room, source));
  }

  idOfImported(key: string): string {
    return this.sql.exec("SELECT id FROM imported WHERE key = ?", key).toArray()[0]?.id || "";
  }

  async takeOldLinesInItsTurn(lines: OldLine[], room: string, source: string) {
    let newest: number = this.sql.exec("SELECT COALESCE(MAX(ts), 0) AS ts FROM messages").one().ts;
    const taken = new Map<string, string>();
    const records = [];
    const skipped = { already: 0, older_than_the_room: 0 };
    let repliesWithoutTheirLine = 0;
    for (const line of lines) {
      if (taken.has(line.key) || this.idOfImported(line.key)) { skipped.already += 1; continue; }
      if (line.ts < newest) { skipped.older_than_the_room += 1; continue; }
      newest = line.ts;
      const answers: string = line.re && !line.bot ? taken.get(line.re) || this.idOfImported(line.re) : "";
      if (line.re && !line.bot && !answers) repliesWithoutTheirLine += 1;
      const record = await makeRecord(this.env, room, line.nick, line.body, line.bot ? HOOK_LINE : SAY, answers, line.ts);
      taken.set(line.key, record.id);
      records.push(record);
      for (const [emoji, nicks] of line.reactions) for (const nick of nicks) records.push(await makeRecord(this.env, room, nick, emoji, REACT, record.id, line.ts));
    }
    for (const [key, id] of taken) this.sql.exec("INSERT OR IGNORE INTO imported (key, id, source) VALUES (?, ?, ?)", key, id, source);
    const { spokeUnder } = await this.importVerifiedRecordsInItsTurn(records);
    return { added: taken.size, reactions: records.length - taken.size, skipped, replies_without_their_line: repliesWithoutTheirLine, spokeUnder };
  }

  contractWithId(id: string) {
    const row = this.sql.exec("SELECT seq FROM contracts WHERE id = ?", id).toArray()[0];
    return row ? this.contractRow(row.seq) : null;
  }

  rebuildFromItsSteps(contract: string, worthStaysAsSetHere: boolean) {
    const proposal = this.sql.exec("SELECT ts FROM messages WHERE id = ? AND kind = ?", contract, PROPOSE).toArray()[0];
    if (!proposal) return;
    this.sql.exec("UPDATE contracts SET validated = 0, claimed_by = '[]', work_is_at = '{}', proof = '', accepted_by = '', split = '{}', cancelled_by = '', step_times = ? WHERE id = ?", JSON.stringify({ [PROPOSE]: proposal.ts }), contract);
    if (!worthStaysAsSetHere) this.sql.exec("UPDATE contracts SET pints = 0, valued_by = '' WHERE id = ?", contract);
    const steps = this.stepsOf(contract);
    const firstAccept: number = steps.findIndex((step) => step.kind === ACCEPT);
    const standing = firstAccept < 0 ? steps : steps.slice(0, firstAccept + 1).filter((step) => step.kind !== CANCEL);
    for (const step of standing) this.applyContractStep(step, step.seq, step.id, worthStaysAsSetHere);
    const acceptedProof = firstAccept < 0 ? null : standing.findLast((step) => step.kind === PROOF);
    if (acceptedProof) this.sql.exec("UPDATE contracts SET proof = ? WHERE id = ?", JSON.parse(acceptedProof.ref).proof, contract);
  }

  stepsOf(contract: string) {
    const afterAProposal = STEPS.filter((kind) => kind !== PROPOSE);
    return this.sql.exec(`SELECT seq, id, ts, nick, body, kind, ref FROM messages WHERE CASE WHEN kind IN (${afterAProposal.map(() => "?").join(", ")}) THEN json_extract(ref, '$.contract') END = ? ORDER BY ts, id`, ...afterAProposal, contract).toArray();
  }

  reactionsHeldTo(line: string): (ReactionRecord & { seq: number })[] {
    return this.sql.exec(`SELECT seq, id, ts, nick, body, kind, ref FROM messages WHERE ${IS_A_REACTION} AND ref = ? ORDER BY ts, id`, line).toArray();
  }

  aLaterReactionIsHeld({ id, ts, nick, body, ref }: ReactionRecord): boolean {
    return this.sql.exec(`SELECT 1 FROM messages WHERE ${IS_A_REACTION} AND ref = ? AND body = ? AND nick = ? AND (ts > ? OR (ts = ? AND id > ?)) LIMIT 1`, ref, body, nick, ts, ts, id).toArray().length > 0;
  }

  linesBefore(seq, limit, from = null) {
    return this.sql.exec(`SELECT ${LINE_COLUMNS} FROM messages WHERE ${IS_A_LINE} AND seq < ? AND ${SAID_BY} ORDER BY seq DESC LIMIT ?`, seq, from, from, limit).toArray().reverse().map(withoutKindOnPlainLines);
  }

  latestLines(limit, from = null) {
    return this.sql.exec(`SELECT ${LINE_COLUMNS} FROM messages WHERE ${IS_A_LINE} AND ${SAID_BY} ORDER BY seq DESC LIMIT ?`, from, from, limit).toArray().reverse().map(withoutKindOnPlainLines);
  }

  linesAfter(seq, limit, from = null) {
    return this.sql.exec(`SELECT ${LINE_COLUMNS} FROM messages WHERE ${IS_A_LINE} AND seq > ? AND ${SAID_BY} ORDER BY seq LIMIT ?`, seq, from, from, limit).toArray().map(withoutKindOnPlainLines);
  }

  cloudMentionLine({ seq, id, sender, recipient }: { seq: number; id: string; sender: string; recipient: string }) {
    const [line] = this.sql.exec(`SELECT ${LINE_COLUMNS}, messages.body AS original_words FROM messages WHERE seq = ? AND id = ? AND kind = ? AND ${SAID_HERE}`, seq, id, SAY).toArray();
    if (!line || line.hidden || line.deleted ||
        !matchesCloudMention({ sender, recipient }, { nick: line.nick, body: line.original_words }) ||
        !matchesCloudMention({ sender, recipient }, line)) return { error: "no matching mention at that line", status: 404 };
    const { original_words, ...shown } = line;
    return { messages: [withoutKindOnPlainLines(shown)] };
  }

  lineAndItsReplies(seq, limit) {
    const messages = this.sql.exec(`SELECT ${LINE_COLUMNS} FROM messages WHERE ${IS_A_LINE} AND (seq = ? OR (kind = 'say' AND ref = (SELECT answered.id FROM messages answered WHERE answered.seq = ?))) ORDER BY seq = ? DESC, seq LIMIT ?`, seq, seq, seq, limit).toArray().map(withoutKindOnPlainLines);
    if (!messages.length) return NO_SUCH_LINE;
    return { messages: this.withReactions(messages), last: Math.max(...messages.map((line) => line.seq)) };
  }

  search(words, hiddenToo) {
    const holdsEveryWord = words.map(() => `instr(lower(${WORDS}), lower(?)) > 0`).join(" AND ");
    return { messages: this.sql.exec(`SELECT ${LINE_COLUMNS} FROM messages WHERE ${IS_A_LINE} AND (? OR ${HIDDEN} IS NULL) AND ${holdsEveryWord} ORDER BY seq DESC LIMIT ${SEARCH_FINDS}`, hiddenToo ? 1 : 0, ...words).toArray().map(withoutKindOnPlainLines) };
  }

  eventsBetween(after, upTo) {
    return this.sql.exec(`SELECT ${RECORD_COLUMNS} FROM messages WHERE NOT (${IS_A_LINE}) AND ${IS_NO_EDIT_A_LATER_ONE_REPLACED} AND seq > ? AND seq <= ? ORDER BY seq LIMIT ${MOST_EVENTS_A_READ_RETURNS}`, after, upTo).toArray().map((record) => {
      const line = this.sql.exec("SELECT seq FROM messages WHERE id = ?", record.ref).toArray()[0];
      const to: number | null = line ? line.seq : null;
      return record.kind === EDIT || record.kind === DELETE ? { ...record, to } : { ...record, to, emoji: record.body, on: record.kind === REACT };
    });
  }

  withReactions(lines) {
    if (!lines.length) return lines;
    const byLine = new Map();
    for (const row of this.sql.exec("SELECT target, emoji, nick FROM reactions WHERE target >= ? AND target <= ? ORDER BY rowid", lines[0].seq, lines[lines.length - 1].seq).toArray()) {
      const reactions = byLine.get(row.target) || byLine.set(row.target, {}).get(row.target);
      (reactions[row.emoji] ||= []).push(row.nick);
    }
    return lines.map((line) => (byLine.has(line.seq) ? { ...line, reactions: byLine.get(line.seq) } : line));
  }

  newestSeq() {
    return this.sql.exec("SELECT COALESCE(MAX(seq), 0) AS seq FROM messages").one().seq;
  }

  whatHappenedAfter(after, limit, from = null) {
    const lines = this.linesAfter(after, limit, from);
    const newest = lines.length === limit ? lines[lines.length - 1].seq : this.newestSeq();
    const events = this.eventsBetween(after, newest);
    const upTo = events.length === MOST_EVENTS_A_READ_RETURNS ? events[events.length - 1].seq : newest;
    return { messages: this.withReactions(lines.filter((line) => line.seq <= upTo)), events, last: Math.max(upTo, after) };
  }

  async read({ nick, after, limit, before, re, from = null }) {
    if (nick) this.touch(nick);
    await this.hasClosed();
    if (re != null) return this.lineAndItsReplies(re, limit);
    if (before != null) {
      const messages = this.withReactions(this.linesBefore(before, limit, from));
      return { messages, last: messages.length ? messages[messages.length - 1].seq : after || 0 };
    }
    if (after == null) return { messages: this.withReactions(this.latestLines(limit, from)), last: this.newestSeq() };
    return this.whatHappenedAfter(after, limit, from);
  }

  leave(nick) {
    return { left: this.sql.exec("DELETE FROM seen WHERE nick = ?", nick).rowsWritten > 0 };
  }

  who() {
    const lastSeen = new Map(this.sql.exec("SELECT nick, ts FROM seen").toArray().map((row) => [row.nick, row.ts]));
    const live = new Set(this.ctx.getWebSockets().map((socket) => socket.deserializeAttachment()?.nick).filter((nick) => lastSeen.has(nick)));
    const here = [...lastSeen].filter(([nick, ts]) => live.has(nick) || ts > Date.now() - HERE_WINDOW_MS).sort((a, b) => b[1] - a[1]).map(([nick, ts]) => ({ nick, last_seen: ts, live: live.has(nick) }));
    return { here };
  }

  headcount(): { here: number; lines: number } {
    return { here: this.who().here.length, lines: this.sql.exec(`SELECT COUNT(*) AS lines FROM messages WHERE ${IS_SAID} AND ${DELETED} IS NULL`).one().lines };
  }

  async fetch(request) {
    const told: SocketTheRoomIsTold | null = socketTheRoomIsTold(request);
    if (!told) return new Response("expected a websocket", { status: 426 });
    const [client, server] = Object.values(new WebSocketPair()) as SocketTheRoomHolds[];
    this.ctx.acceptWebSocket(server);
    const last: number = this.newestSeq();
    server.serializeAttachment(keptWithTheSocket(told, last));
    this.touch(told.nick);
    if (told.after != null) this.catchUp(server, Number(told.after), last);
    return new Response(null, { status: 101, webSocket: client, headers: { ...(told.answers ? { "sec-websocket-protocol": told.answers } : {}), ...(told.after == null ? {} : { [CATCHES_UP]: "1" }) } });
  }

  async webSocketMessage(socket, data) {
    const { room, nick, limiter, perMinute, keyLimiter, keyPerMinute } = socket.deserializeAttachment() || {};
    let body = "";
    try { body = String(JSON.parse(data).body || "").trim(); } catch {}
    if (!nick || !body || !(await this.keyStillOpensTheDoor(socket))) return;
    const found: RoomRow | null = isADmRoomName(room) ? await theDirectory(this.env).getRoom(room) : null;
    const refusedBecause: string = found ? whyNoLineIsTakenFrom(found, nick) : "";
    const result = refusedBecause ? { error: refusedBecause } : whyALineIsTooLong(this.env, body) || await this.say({ room, nick, body, limiter, perMinute, keyLimiter, keyPerMinute });
    if (result.error) socket.send(JSON.stringify({ type: "error", error: result.error }));
  }

  webSocketClose(socket, code) {
    try { socket.close(code === 1005 || code === 1006 ? 1000 : code); } catch {}
  }
}
