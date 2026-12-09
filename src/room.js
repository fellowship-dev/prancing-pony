import { DurableObject } from "cloudflare:workers";
import { SAY, makeRecord } from "./records.js";
import { mentions, send } from "./push.js";

const HERE_WINDOW_MS = 10 * 60 * 1000;
const READING_NOW_MS = 60 * 1000;
const REACT = "react";
const UNREACT = "unreact";
const RECORD_COLUMNS = "seq, id, ts, nick, body, sig, kind, ref";

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.longPollWakers = new Set();
    this.sayTimesByLimiter = new Map();
    this.schema();
  }

  schema() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      ts INTEGER NOT NULL, nick TEXT NOT NULL, body TEXT NOT NULL, sig TEXT NOT NULL)`);
    this.addColumnToRoomsMadeBeforeIt("kind TEXT NOT NULL DEFAULT 'say'");
    this.addColumnToRoomsMadeBeforeIt("ref TEXT NOT NULL DEFAULT ''");
    this.sql.exec("CREATE TABLE IF NOT EXISTS seen (nick TEXT PRIMARY KEY, ts INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS reactions (target INTEGER NOT NULL, emoji TEXT NOT NULL, nick TEXT NOT NULL, PRIMARY KEY (target, emoji, nick))");
  }

  addColumnToRoomsMadeBeforeIt(column) {
    try { this.sql.exec("ALTER TABLE messages ADD COLUMN " + column); } catch {}
  }

  async wipe() {
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.close(1000, "room closed"); } catch {}
    }
    await this.ctx.storage.deleteAll();
    this.sayTimesByLimiter.clear();
    this.schema();
  }

  wakeLongPollers() {
    for (const wake of this.longPollWakers) wake();
    this.longPollWakers.clear();
  }

  touch(nick) {
    this.sql.exec("INSERT INTO seen (nick, ts) VALUES (?, ?) ON CONFLICT(nick) DO UPDATE SET ts = excluded.ts", nick, Date.now());
  }

  overRateLimit(limiter, perMinute) {
    const now = Date.now();
    const times = (this.sayTimesByLimiter.get(limiter) || []).filter((t) => now - t < 60000);
    if (times.length >= perMinute) return true;
    times.push(now);
    this.sayTimesByLimiter.set(limiter, times);
    return false;
  }

  store(record) {
    return this.sql.exec("INSERT INTO messages (id, ts, nick, body, sig, kind, ref) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING seq",
      record.id, record.ts, record.nick, record.body, record.sig, record.kind || SAY, record.ref || "").one().seq;
  }

  tellEveryoneHere(frame) {
    const text = JSON.stringify(frame);
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.send(text); } catch {}
    }
    this.wakeLongPollers();
  }

  async say({ room, nick, body, limiter = nick, perMinute = 30 }) {
    if (this.overRateLimit(limiter, perMinute)) return { error: `slow down: ${perMinute} lines a minute` };
    const record = await makeRecord(this.env, room, nick, body);
    const message = { seq: this.store(record), ...record };
    this.touch(nick);
    this.tellEveryoneHere({ type: "message", message });
    if (body.includes("@")) this.ctx.waitUntil(this.notify(room, message));
    return message;
  }

  hasReacted(target, emoji, nick) {
    return this.sql.exec("SELECT 1 FROM reactions WHERE target = ? AND emoji = ? AND nick = ?", target, emoji, nick).toArray().length > 0;
  }

  applyReaction({ kind, ref, body, nick }) {
    const line = this.sql.exec("SELECT seq FROM messages WHERE id = ? AND kind = ?", ref, SAY).toArray()[0];
    if (!line) return null;
    if (kind === REACT) this.sql.exec("INSERT OR IGNORE INTO reactions (target, emoji, nick) VALUES (?, ?, ?)", line.seq, body, nick);
    else this.sql.exec("DELETE FROM reactions WHERE target = ? AND emoji = ? AND nick = ?", line.seq, body, nick);
    return line.seq;
  }

  async react({ room, nick, to, emoji, on = true, limiter = nick, perMinute = 30 }) {
    const line = this.sql.exec("SELECT id FROM messages WHERE seq = ? AND kind = ?", to, SAY).toArray()[0];
    if (!line) return { error: "no such line", status: 404 };
    const reaction = { to, emoji, nick, on };
    if (this.hasReacted(to, emoji, nick) === on) return reaction;
    if (this.overRateLimit(limiter, perMinute)) return { error: `slow down: ${perMinute} lines a minute`, status: 429 };
    const record = await makeRecord(this.env, room, nick, emoji, on ? REACT : UNREACT, line.id);
    const seq = this.store(record);
    this.applyReaction(record);
    this.touch(nick);
    this.tellEveryoneHere({ type: "reaction", seq, ...reaction });
    return { seq, ...reaction };
  }

  nicksSeenSince(time) {
    return new Set(this.sql.exec("SELECT nick FROM seen WHERE ts > ?", time).toArray().map((row) => row.nick));
  }

  async notify(room, { seq, nick, body }) {
    const directory = this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName("directory"));
    const readingNow = this.nicksSeenSince(Date.now() - READING_NOW_MS);
    const targets = (await directory.pushesVisibleIn(room)).filter((target) => target.nick !== nick && !readingNow.has(target.nick) && mentions(body, target.nick));
    await Promise.all(targets.map(async (target) => {
      const result = await send(this.env, target, { room, nick, body: body.slice(0, 200), seq });
      if (result === "gone") await directory.dropPush(target.nick, target.endpoint);
    }));
  }

  importVerifiedRecords(records) {
    let added = 0;
    for (const r of records) {
      const isNew = this.sql.exec("INSERT OR IGNORE INTO messages (id, ts, nick, body, sig, kind, ref) VALUES (?, ?, ?, ?, ?, ?, ?)", r.id, r.ts, r.nick, r.body, r.sig, r.kind || SAY, r.ref || "").rowsWritten > 0;
      if (isNew && (r.kind === REACT || r.kind === UNREACT)) this.applyReaction(r);
      added += isNew ? 1 : 0;
    }
    if (added) this.wakeLongPollers();
    return added;
  }

  linesBefore(seq, limit) {
    return this.sql.exec("SELECT seq, id, ts, nick, body, sig FROM messages WHERE kind = ? AND seq < ? ORDER BY seq DESC LIMIT ?", SAY, seq, limit).toArray().reverse();
  }

  latestLines(limit) {
    return this.sql.exec("SELECT seq, id, ts, nick, body, sig FROM messages WHERE kind = ? ORDER BY seq DESC LIMIT ?", SAY, limit).toArray().reverse();
  }

  linesAfter(seq, limit) {
    return this.sql.exec("SELECT seq, id, ts, nick, body, sig FROM messages WHERE kind = ? AND seq > ? ORDER BY seq LIMIT ?", SAY, seq, limit).toArray();
  }

  eventsBetween(after, upTo) {
    return this.sql.exec(`SELECT ${RECORD_COLUMNS} FROM messages WHERE kind != ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT 500`, SAY, after, upTo).toArray().map((record) => {
      if (record.kind !== REACT && record.kind !== UNREACT) return record;
      const line = this.sql.exec("SELECT seq FROM messages WHERE id = ?", record.ref).toArray()[0];
      return { ...record, to: line ? line.seq : null, emoji: record.body, on: record.kind === REACT };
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

  whatHappenedAfter(after, limit) {
    const lines = this.linesAfter(after, limit);
    const upTo = lines.length === limit ? lines[lines.length - 1].seq : this.newestSeq();
    return { messages: this.withReactions(lines), events: this.eventsBetween(after, upTo), last: Math.max(upTo, after) };
  }

  waitForSomethingNew(seconds) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.longPollWakers.delete(wake); resolve(); }, seconds * 1000);
      const wake = () => { clearTimeout(timer); resolve(); };
      this.longPollWakers.add(wake);
    });
  }

  async read({ nick, after, wait, limit, before }) {
    if (nick) this.touch(nick);
    if (before != null) {
      const messages = this.withReactions(this.linesBefore(before, limit));
      return { messages, last: messages.length ? messages[messages.length - 1].seq : after || 0 };
    }
    if (after == null) return { messages: this.withReactions(this.latestLines(limit)), last: this.newestSeq() };
    let news = this.whatHappenedAfter(after, limit);
    if (!news.messages.length && !news.events.length && wait > 0) {
      await this.waitForSomethingNew(wait);
      news = this.whatHappenedAfter(after, limit);
    }
    return news;
  }

  leave(nick) {
    return { left: this.sql.exec("DELETE FROM seen WHERE nick = ?", nick).rowsWritten > 0 };
  }

  who() {
    const live = new Set(this.ctx.getWebSockets().map((socket) => socket.deserializeAttachment()?.nick).filter(Boolean));
    const seen = this.sql.exec("SELECT nick, ts FROM seen WHERE ts > ? ORDER BY ts DESC", Date.now() - HERE_WINDOW_MS).toArray();
    const here = seen.map((row) => ({ nick: row.nick, last_seen: row.ts, live: live.has(row.nick) }));
    for (const nick of live) if (!here.some((row) => row.nick === nick)) here.push({ nick, last_seen: Date.now(), live: true });
    return { here };
  }

  async fetch(request) {
    const nick = request.headers.get("x-pony-nick");
    if (request.headers.get("upgrade") !== "websocket" || !nick) return new Response("expected a websocket", { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ room: request.headers.get("x-pony-room"), nick, limiter: request.headers.get("x-pony-limiter") || nick, perMinute: Number(request.headers.get("x-pony-rate")) || 30 });
    this.touch(nick);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, data) {
    const { room, nick, limiter, perMinute } = socket.deserializeAttachment() || {};
    let body = "";
    try { body = String(JSON.parse(data).body || "").trim().slice(0, 4000); } catch {}
    if (!nick || !body) return;
    const result = await this.say({ room, nick, body, limiter, perMinute });
    if (result.error) socket.send(JSON.stringify({ type: "error", error: result.error }));
  }

  webSocketClose(socket, code) {
    try { socket.close(code === 1005 || code === 1006 ? 1000 : code); } catch {}
  }
}
