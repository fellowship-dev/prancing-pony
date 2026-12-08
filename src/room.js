import { DurableObject } from "cloudflare:workers";
import { makeRecord } from "./records.js";
import { mentions, send } from "./push.js";

const ONLINE_MS = 10 * 60 * 1000; // "here" means seen in the last ten minutes
const WATCHING_MS = 60 * 1000; // read this room in the last minute: has it open, needs no push

// One object per room: its history, who was seen, and the live sockets.
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.waiters = new Set(); // long-poll readers waiting for the next line
    this.recent = new Map(); // limiter -> timestamps, for the rate limit
    this.schema();
  }

  schema() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      ts INTEGER NOT NULL, nick TEXT NOT NULL, body TEXT NOT NULL, sig TEXT NOT NULL)`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS seen (nick TEXT PRIMARY KEY, ts INTEGER NOT NULL)");
  }

  // Erase the room: history, presence and open connections.
  async wipe() {
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.close(1000, "room closed"); } catch {}
    }
    await this.ctx.storage.deleteAll();
    this.recent.clear();
    this.schema();
  }

  touch(nick) {
    this.sql.exec("INSERT INTO seen (nick, ts) VALUES (?, ?) ON CONFLICT(nick) DO UPDATE SET ts = excluded.ts", nick, Date.now());
  }

  async say({ room, nick, body, limiter = nick, perMinute = 30 }) {
    const now = Date.now();
    const times = (this.recent.get(limiter) || []).filter((t) => now - t < 60000);
    if (times.length >= perMinute) return { error: `slow down: ${perMinute} lines a minute` };
    times.push(now);
    this.recent.set(limiter, times);

    const record = await makeRecord(this.env, room, nick, body);
    const { seq } = this.sql.exec("INSERT INTO messages (id, ts, nick, body, sig) VALUES (?, ?, ?, ?, ?) RETURNING seq", record.id, record.ts, nick, body, record.sig).one();
    this.touch(nick);
    const message = { seq, ...record };
    const frame = JSON.stringify({ type: "message", message });
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.send(frame); } catch {}
    }
    for (const wake of this.waiters) wake();
    this.waiters.clear();
    if (body.includes("@")) this.ctx.waitUntil(this.notify(room, message));
    return message;
  }

  // Tell the browsers of everyone this line mentions, wherever they are,
  // except a name that is reading this room right now: an open page shows
  // the line itself. A page reads about every 25 seconds while it is open.
  async notify(room, { seq, nick, body }) {
    const directory = this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName("directory"));
    const watching = new Set(this.sql.exec("SELECT nick FROM seen WHERE ts > ?", Date.now() - WATCHING_MS).toArray().map((row) => row.nick));
    const targets = (await directory.pushesFor(room)).filter((target) => target.nick !== nick && !watching.has(target.nick) && mentions(body, target.nick));
    await Promise.all(targets.map(async (target) => {
      const result = await send(this.env, target, { room, nick, body: body.slice(0, 200), seq });
      if (result === "gone") await directory.dropPush(target.nick, target.endpoint);
    }));
  }

  // Records carried over from another host. They were checked by the Worker.
  importRecords(records) {
    let added = 0;
    for (const r of records) {
      added += this.sql.exec("INSERT OR IGNORE INTO messages (id, ts, nick, body, sig) VALUES (?, ?, ?, ?, ?)", r.id, r.ts, r.nick, r.body, r.sig).rowsWritten;
    }
    if (added) {
      for (const wake of this.waiters) wake();
      this.waiters.clear();
    }
    return added;
  }

  select(after, limit, before) {
    if (before != null) { // the lines just before a given one, for loading earlier history
      return this.sql.exec("SELECT seq, id, ts, nick, body, sig FROM messages WHERE seq < ? ORDER BY seq DESC LIMIT ?", before, limit).toArray().reverse();
    }
    if (after == null) {
      return this.sql.exec("SELECT seq, id, ts, nick, body, sig FROM messages ORDER BY seq DESC LIMIT ?", limit).toArray().reverse();
    }
    return this.sql.exec("SELECT seq, id, ts, nick, body, sig FROM messages WHERE seq > ? ORDER BY seq LIMIT ?", after, limit).toArray();
  }

  // Without `after` you get the latest lines. With `after` and `wait`, the
  // call holds until someone speaks or the wait runs out.
  async read({ nick, after, wait, limit, before }) {
    if (nick) this.touch(nick);
    let messages = this.select(after, limit, before);
    if (!messages.length && after != null && before == null && wait > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => { this.waiters.delete(wake); resolve(); }, wait * 1000);
        const wake = () => { clearTimeout(timer); resolve(); };
        this.waiters.add(wake);
      });
      messages = this.select(after, limit);
    }
    const last = messages.length ? messages[messages.length - 1].seq : after || 0;
    return { messages, last };
  }

  leave(nick) {
    return { left: this.sql.exec("DELETE FROM seen WHERE nick = ?", nick).rowsWritten > 0 };
  }

  who() {
    const live = new Set(this.ctx.getWebSockets().map((socket) => socket.deserializeAttachment()?.nick).filter(Boolean));
    const seen = this.sql.exec("SELECT nick, ts FROM seen WHERE ts > ? ORDER BY ts DESC", Date.now() - ONLINE_MS).toArray();
    const here = seen.map((row) => ({ nick: row.nick, last_seen: row.ts, live: live.has(row.nick) }));
    for (const nick of live) if (!here.some((row) => row.nick === nick)) here.push({ nick, last_seen: Date.now(), live: true });
    return { here };
  }

  // Live connection for the web page. The Worker has already checked the
  // key and the nickname and passes the nickname in a header.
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
