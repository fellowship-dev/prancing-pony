import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { basename, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { Directory, NameWatch, Room } from "../src/index.ts";
import { IrcConversation, IrcSession, newSessionState } from "../src/irc.ts";

export { worker };
export const OWNER = "owner-secret";

const background = [];
export const settle = async () => { while (background.length) await background.shift(); };

function makeCtx() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query, ...params) {
      const statement = db.prepare(query);
      const returnsRows = /^\s*SELECT|RETURNING/i.test(query);
      const rows = returnsRows ? statement.all(...params) : [];
      const written = returnsRows ? 0 : statement.run(...params).changes;
      return { toArray: () => rows, one: () => rows[0], rowsWritten: written };
    },
  };
  const deleteAll = async () => {
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) db.exec(`DROP TABLE "${name}"`);
  };
  const sockets = [];
  return { storage: { sql, deleteAll }, sockets, getWebSockets: () => sockets, acceptWebSocket: (socket) => sockets.push(socket), waitUntil: (work) => background.push(work) };
}

function namespace(Class, env) {
  const kept = new Map();
  const objects = new Map();
  return {
    idFromName: (name) => name,
    get(id) {
      if (!kept.has(id)) kept.set(id, makeCtx());
      if (!objects.has(id)) objects.set(id, new Class(kept.get(id), env));
      return objects.get(id);
    },
    wakesAs(Another) {
      Class = Another;
      objects.clear();
    },
  };
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".map": "application/json", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".png": "image/png", ".md": "text/markdown; charset=utf-8" };

export function assetsFrom(folder = fileURLToPath(new URL("../docs/", import.meta.url))) {
  const asked = [];
  return {
    asked,
    async fetch(input) {
      const path = decodeURIComponent(new URL(input.url ?? input).pathname);
      asked.push(path);
      const file = resolve(join(folder, path.replace(/\/$/, "/index.html")));
      const ignored = await readFile(join(folder, ".assetsignore"), "utf8").then((text) => text.split("\n").map((line) => line.trim()).filter(Boolean), () => []);
      const named = relative(resolve(folder), file).split("\\").join("/");
      if (!file.startsWith(resolve(folder)) || named === ".assetsignore" || ignored.some((line) => named === line || basename(named) === line)) return new Response("not found", { status: 404 });
      try {
        return new Response(await readFile(file), { headers: { "content-type": TYPES[extname(file)] || "application/octet-stream" } });
      } catch {
        return new Response("not found", { status: 404 });
      }
    },
  };
}

export function makeEnv(extra = {}, classes = {}) {
  const env = { OWNER_TOKEN: OWNER, INN_KEY: "11".repeat(32), ASSETS: assetsFrom(), ...extra };
  env.DIRECTORY = namespace(classes.Directory || Directory, env);
  env.ROOMS = namespace(classes.Room || Room, env);
  env.WATCHES = namespace(NameWatch, env);
  const ircSessions = new Map();
  env.IRC = { idFromString: (id) => id, get: (id) => ircSessions.get(id), sessions: ircSessions };
  return env;
}

export function ircClient(env, id = "irc-" + (env.IRC.sessions.size + 1)) {
  const heard = [];
  const client = { heard, closed: false };
  const conversation = new IrcConversation({ env, host: "pony.test", state: newSessionState("203.0.113.9"), sessionId: id, send: (line) => heard.push(line), close: () => { client.closed = true; } });
  const session = { deliver: (room, message) => conversation.deliver(room, message) };
  env.IRC.sessions.set(id, session);
  client.conversation = conversation;
  client.type = async (...lines) => { for (const line of lines) await conversation.receive(line); await settle(); };
  client.heardSince = (mark) => heard.slice(mark);
  client.lineDrops = () => env.IRC.sessions.delete(id);
  client.lineComesBack = () => env.IRC.sessions.set(id, session);
  return client;
}

export function realSession(env, id = "real-1") {
  const heard = [];
  const socket = {
    closed: null,
    serializeAttachment(value) { this.kept = structuredClone(value); },
    deserializeAttachment() { return structuredClone(this.kept); },
    send: (line) => heard.push(line),
    close(code, reason) { this.closed = [code, reason]; },
  };
  socket.serializeAttachment({ host: "pony.test", state: newSessionState() });
  const session = new IrcSession({ id: { toString: () => id }, getWebSockets: () => [socket], storage: { setAlarm: async () => {} } }, env);
  env.IRC.sessions.set(id, session);
  const type = async (...lines) => { for (const line of lines) await session.webSocketMessage(socket, line); await settle(); };
  return { session, socket, heard, type };
}

export function socketInto(env, room, nick, send, keyHash) {
  const { sockets } = env.ROOMS.get(env.ROOMS.idFromName(room)).ctx;
  const socket = { send, close() {}, deserializeAttachment: () => ({ room, nick, keyHash, limiter: nick, perMinute: 30 }) };
  sockets.push(socket);
  return () => { const at = sockets.indexOf(socket); if (at >= 0) sockets.splice(at, 1); };
}

export function readThroughTheFence(answer) {
  const [facts, ...block] = answer.split("\n");
  const said = new Map(block.map((line) => line.match(/^(words \d+): (.*)$/)).filter(Boolean).map(([, words, text]) => [words, text]));
  return JSON.parse(facts, (field, held) => said.get(held) ?? held);
}

export function makeServer(extra = {}) {
  return serverOn(makeEnv(extra));
}

export function serverOn(env, doors = worker) {
  return async (method, path, key, body, ip = "203.0.113.1") => {
    const response = await doors.fetch(new Request("https://pony.test" + path, {
      method,
      headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...(key ? { authorization: "Bearer " + key } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }), env);
    const data = response.status === 202 ? null : await response.json().catch(() => null);
    return { status: response.status, data };
  };
}

export function dice(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (most) => Math.floor(next() * (most + 1));
  const oneOf = (list) => list[upTo(list.length - 1)];
  return { next, upTo, oneOf };
}
