import { DurableObject } from "cloudflare:workers";
import * as chat from "./chat.ts";

const CAPABILITIES = ["sasl", "server-time", "message-tags", "echo-message", "batch", "draft/chathistory"];
const ADVERTISED = CAPABILITIES.map((cap) => (cap === "sasl" ? "sasl=PLAIN" : cap)).join(" ");
const BEFORE_REGISTERING = ["CAP", "AUTHENTICATE", "PASS", "NICK", "USER", "PING", "PONG", "QUIT"];
const MAX_ROOMS_A_SESSION = 20;
const MAX_HISTORY = 200;
const REPLAY_WITHOUT_CHATHISTORY = 50;
const BODY_CHUNK = 350;
const SIGN_IN_WITHIN_MS = 60 * 1000;

interface IrcEnv {
  INN_NAME?: string;
  [name: string]: any;
}

export interface SessionState {
  ip: string;
  caps: string[];
  negotiating: boolean;
  keyHash: string;
  signedIn: boolean;
  wanted: string;
  user: boolean;
  nick: string;
  as: string;
  registered: boolean;
  rooms: string[];
}

interface IrcMessage {
  seq: number;
  ts: number;
  nick: string;
  body: string;
  re?: number | string;
  hidden?: { by: string };
  deleted?: { by: string };
  choices?: string[];
}

interface ParsedLine {
  command: string;
  params: string[];
}

interface ConversationOptions {
  env: IrcEnv;
  host: string;
  state: SessionState;
  send: (line: string) => void;
  close?: () => void;
  sessionId: string;
}

interface SessionSocket {
  send(line: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): Attachment;
}

interface Attachment {
  host: string;
  state: SessionState;
}

interface LiveConversation {
  socket: SessionSocket;
  kept: Attachment;
  conversation: IrcConversation;
}

type Handler = (params: string[]) => unknown;

const ircName = (nick: string): string => nick.replace(/^@/, "");
const channel = (room: string): string => "#" + room;
const roomOf = (target: unknown): string => String(target || "").replace(/^#/, "");

export const newSessionState = (ip: string = "unknown"): SessionState => ({ ip, caps: [], negotiating: false, keyHash: "", signedIn: false, wanted: "", user: false, nick: "", as: "", registered: false, rooms: [] });

export function parseIrcLine(text: string): ParsedLine {
  let rest = text.replace(/[\r\n]+$/, "");
  if (rest.startsWith("@")) rest = rest.slice(rest.indexOf(" ") + 1).trimStart();
  if (rest.startsWith(":")) rest = rest.slice(rest.indexOf(" ") + 1).trimStart();
  const trailingAt = rest.indexOf(" :");
  const head = (trailingAt < 0 ? rest : rest.slice(0, trailingAt)).split(" ").filter(Boolean);
  const params = trailingAt < 0 ? head.slice(1) : [...head.slice(1), rest.slice(trailingAt + 2)];
  return { command: (head[0] || "").toUpperCase(), params };
}

function chunksOf(body: unknown): string[] {
  const chunks: string[] = [];
  for (const line of String(body).split(/\r\n|\r|\n/)) {
    const characters = [...line];
    for (let at = 0; at < characters.length || at === 0; at += BODY_CHUNK) {
      const chunk = characters.slice(at, at + BODY_CHUNK).join("");
      if (chunk.trim()) chunks.push(chunk);
    }
  }
  return chunks;
}

export class IrcConversation {
  declare env: IrcEnv;
  declare host: string;
  declare state: SessionState;
  declare close: () => void;
  declare sessionId: string;
  declare send: (line: string) => void;

  constructor({ env, host, state, send, close = () => {}, sessionId }: ConversationOptions) {
    Object.assign(this, { env, host, state, close, sessionId, send: (line: string) => send(line.replace(/[\r\n\0]+/g, " ")) });
  }

  numeric(code: number | string, ...params: string[]): void {
    const last = params.pop();
    this.send([`:${this.host}`, code, this.state.nick ? ircName(this.state.nick) : "*", ...params, ":" + last].join(" "));
  }

  from(nick: string, command: string, ...params: string[]): void {
    const last = params.pop();
    const name = ircName(nick);
    this.send([`:${name}!${name}@${this.host}`, command, ...params, ":" + last].join(" "));
  }

  has(cap: string): boolean {
    return this.state.caps.includes(cap);
  }

  auth(): Promise<any> {
    return chat.authenticateByHash(this.env, this.state.keyHash, this.state.ip);
  }

  async receive(text: string): Promise<void> {
    const { command, params } = parseIrcLine(text);
    if (!command) return;
    if (!this.state.registered && !BEFORE_REGISTERING.includes(command)) return this.numeric(451, "Sign in first");
    const handler = (this as unknown as Record<string, Handler | undefined>)["on" + command];
    if (!handler) return this.numeric(421, command, "Unknown command");
    try {
      await handler.call(this, params);
    } catch (error) {
      if (!(error instanceof chat.HttpError)) throw error;
      this.send(`:${this.host} NOTICE ${this.state.nick ? ircName(this.state.nick) : "*"} :${error.message}`);
    }
  }

  onCAP([sub = "", wanted = ""]: string[]): void | Promise<void> {
    const who = this.state.nick ? ircName(this.state.nick) : "*";
    if (sub.toUpperCase() === "LS") {
      this.state.negotiating = !this.state.registered;
      return this.send(`:${this.host} CAP ${who} LS :${ADVERTISED}`);
    }
    if (sub.toUpperCase() === "LIST") return this.send(`:${this.host} CAP ${who} LIST :${this.state.caps.join(" ")}`);
    if (sub.toUpperCase() === "REQ") {
      this.state.negotiating = !this.state.registered;
      const asked = wanted.split(" ").filter(Boolean);
      if (!asked.every((cap) => CAPABILITIES.includes(cap))) return this.send(`:${this.host} CAP ${who} NAK :${wanted}`);
      this.state.caps = [...new Set([...this.state.caps, ...asked])];
      return this.send(`:${this.host} CAP ${who} ACK :${wanted}`);
    }
    if (sub.toUpperCase() === "END") {
      this.state.negotiating = false;
      return this.register();
    }
  }

  async signIn(key: string): Promise<boolean> {
    try {
      this.state.keyHash = await chat.sha256(key);
      await this.auth();
      this.state.signedIn = true;
    } catch (error) {
      this.state.keyHash = "";
      this.state.signedIn = false;
      if (!(error instanceof chat.HttpError)) throw error;
    }
    return this.state.signedIn;
  }

  async onAUTHENTICATE([word = ""]: string[]): Promise<void> {
    if (word.toUpperCase() === "PLAIN") return this.send("AUTHENTICATE +");
    if (word === "*") return this.numeric(906, "SASL authentication aborted");
    let key = "";
    try { key = atob(word).split("\0").pop(); } catch {}
    if (key && (await this.signIn(key))) {
      this.numeric(900, "*", "*", "You are signed in");
      return this.numeric(903, "SASL authentication successful");
    }
    this.numeric(904, "SASL authentication failed: use your access key as the password");
  }

  async onPASS([key = ""]: string[]): Promise<void> {
    await this.signIn(key);
  }

  async onNICK([name = ""]: string[]): Promise<void> {
    if (!this.state.registered) {
      this.state.wanted = name;
      return this.register();
    }
    const before = this.state.nick;
    const me = await chat.hello(this.env, await this.auth(), { name });
    Object.assign(this.state, { nick: me.nick, as: me.as });
    this.from(before, "NICK", ircName(me.nick));
    for (const room of this.state.rooms) await chat.roomStub(this.env, room).subscribeIrc(this.sessionId, me.nick);
  }

  onUSER(): Promise<void> {
    this.state.user = true;
    return this.register();
  }

  async register(): Promise<void> {
    const { state } = this;
    if (state.registered || state.negotiating || !state.wanted || !state.user) return;
    if (!state.signedIn && !chat.doorIsOpen(this.env)) {
      this.numeric(464, "Sign in with your access key, as the SASL password or the server password");
      return this.close();
    }
    let me: { nick: string; as: string };
    try {
      me = await chat.hello(this.env, await this.auth(), { name: state.wanted });
    } catch (error) {
      if (!(error instanceof chat.HttpError) || (error.status !== 409 && error.status !== 400)) throw error;
      return error.status === 409 ? this.numeric(433, state.wanted, "That name is taken; choose another") : this.numeric(432, state.wanted, error.message);
    }
    Object.assign(state, { nick: me.nick, as: me.as, registered: true });
    const inn = String(this.env.INN_NAME || "The Prancing Pony");
    this.numeric("001", `Welcome to ${inn}, ${ircName(me.nick)}`);
    this.numeric("002", `Your host is ${this.host}`);
    this.numeric("004", this.host, "prancing-pony", "o", "o");
    this.numeric("005", `CHATHISTORY=${MAX_HISTORY}`, "CHANTYPES=#", "CASEMAPPING=ascii", "NICKLEN=24", `NETWORK=${inn.replace(/\s+/g, "-")}`, "are supported by this server");
    this.numeric(422, "No message of the day");
  }

  onPING([token = ""]: string[]): void {
    this.send(`:${this.host} PONG ${this.host} :${token}`);
  }

  onPONG(): void {}

  onQUIT(): void {
    this.send("ERROR :Goodbye");
    this.close();
  }

  async names(room: string): Promise<string[]> {
    const { here } = await chat.who(this.env, await this.auth(), { room, as: this.state.as });
    const present: string[] = [...new Set([this.state.nick, ...here.map((person: { nick: string }) => person.nick)])];
    this.numeric(353, "=", channel(room), present.join(" "));
    this.numeric(366, channel(room), "End of names");
    return present;
  }

  async roomsListed(): Promise<RoomRow[]> {
    return chat.listRooms(this.env, await this.auth(), { as: this.state.as });
  }

  async topic(room: string): Promise<void> {
    const found = (await this.roomsListed()).find((listed: { name: string }) => listed.name === room);
    if (found && found.topic) this.numeric(332, channel(room), found.topic);
    else this.numeric(331, channel(room), "No topic is set");
  }

  async onJOIN([targets = ""]: string[]): Promise<void> {
    for (const room of targets.split(",").map(roomOf).filter(Boolean)) {
      if (this.state.rooms.includes(room)) continue;
      if (this.state.rooms.length >= MAX_ROOMS_A_SESSION) { this.numeric(405, channel(room), "You have joined too many rooms"); continue; }
      let latest: { messages: IrcMessage[] };
      try {
        latest = await chat.read(this.env, await this.auth(), { room, as: this.state.as, limit: REPLAY_WITHOUT_CHATHISTORY });
      } catch (error) {
        if (!(error instanceof chat.HttpError)) throw error;
        this.numeric(403, channel(room), "No such room");
        continue;
      }
      this.state.rooms.push(room);
      await chat.roomStub(this.env, room).subscribeIrc(this.sessionId, this.state.nick);
      this.from(this.state.nick, "JOIN", channel(room));
      await this.topic(room);
      await this.names(room);
      if (!this.has("draft/chathistory")) for (const message of latest.messages) this.say(room, message);
    }
  }

  async onPART([targets = ""]: string[]): Promise<void> {
    for (const room of targets.split(",").map(roomOf).filter(Boolean)) {
      if (!this.state.rooms.includes(room)) { this.numeric(442, channel(room), "You are not in that room"); continue; }
      await this.leave(room);
      this.from(this.state.nick, "PART", channel(room));
    }
  }

  async leave(room: string): Promise<void> {
    this.state.rooms = this.state.rooms.filter((joined) => joined !== room);
    await chat.roomStub(this.env, room).unsubscribeIrc(this.sessionId);
  }

  async leaveEverything(): Promise<void> {
    for (const room of [...this.state.rooms]) await this.leave(room);
  }

  async onPRIVMSG([target = "", body = ""]: string[]): Promise<void> {
    if (!target.startsWith("#")) return this.numeric(401, target, "Only rooms can be spoken to here");
    await chat.say(this.env, await this.auth(), { room: roomOf(target), as: this.state.as, body });
  }

  async onNAMES([target = ""]: string[]): Promise<void> {
    await this.names(roomOf(target));
  }

  async onTOPIC([target = "", change]: string[]): Promise<void> {
    if (change != null) return this.numeric(482, target, "The innkeeper sets the topic");
    await this.topic(roomOf(target));
  }

  async onLIST(): Promise<void> {
    for (const room of await this.roomsListed()) this.numeric(322, channel(room.name), "0", room.topic || "");
    this.numeric(323, "End of list");
  }

  async onWHO([target = ""]: string[]): Promise<void> {
    if (target.startsWith("#")) {
      const { here } = await chat.who(this.env, await this.auth(), { room: roomOf(target), as: this.state.as });
      for (const { nick } of here) this.numeric(352, target, ircName(nick), this.host, this.host, ircName(nick), nick.startsWith("@") ? "H@" : "H", "0 " + ircName(nick));
    }
    this.numeric(315, target, "End of who");
  }

  onMODE([target = ""]: string[]): void {
    if (target.startsWith("#")) this.numeric(324, target, "+nt");
    else this.numeric(221, "+i");
  }

  async onCHATHISTORY([sub = "", target = "", selector = "", second = "", third = ""]: string[]): Promise<void> {
    const room = roomOf(target);
    const seqIn = (text: string): number | null => (/^msgid=\d+/.test(text) ? Number(text.slice(6).split("-")[0]) : null);
    const limit = Math.min(Math.max(Number(third || second) || 50, 1), MAX_HISTORY);
    const which = sub.toUpperCase();
    const window = which === "BEFORE" && seqIn(selector) != null ? { before: seqIn(selector) }
      : (which === "AFTER" || which === "LATEST") && seqIn(selector) != null ? { after: seqIn(selector) }
      : which === "LATEST" || which === "BEFORE" ? {}
      : null;
    const messages = window ? (await chat.read(this.env, await this.auth(), { room, limit, ...window, ...(chat.isADmRoomName(room) ? { as: this.state.as } : {}) })).messages : [];
    const batch = "h" + crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
    this.send(`:${this.host} BATCH +${batch} chathistory ${channel(room)}`);
    for (const message of messages) this.say(room, message, batch);
    this.send(`:${this.host} BATCH -${batch}`);
  }

  say(room: string, message: IrcMessage, batch?: string): void {
    const name = ircName(message.nick);
    const answers = message.re && !this.has("message-tags") ? `re [${message.re}] ` : "";
    chunksOf(answers + (message.deleted ? `(deleted by ${message.deleted.by})` : message.hidden ? `(hidden by ${message.hidden.by})` : message.body + (message.choices ? ` [${message.choices.join(" | ")}]` : ""))).forEach((chunk, index) => {
      const tags = [
        batch ? `batch=${batch}` : "",
        this.has("server-time") ? `time=${new Date(message.ts).toISOString()}` : "",
        this.has("message-tags") ? `msgid=${message.seq}${index ? "-" + (index + 1) : ""}` : "",
        this.has("message-tags") && message.re ? `+draft/reply=${message.re}` : "",
      ].filter(Boolean).join(";");
      this.send(`${tags ? "@" + tags + " " : ""}:${name}!${name}@${this.host} PRIVMSG ${channel(room)} :${chunk}`);
    });
  }

  async stillSees(room: string): Promise<boolean> {
    try {
      await chat.findRoom(this.env, await this.auth(), room, this.state.as);
      return true;
    } catch (error) {
      if (!(error instanceof chat.HttpError)) throw error;
      return false;
    }
  }

  async deliver(room: string, message: IrcMessage): Promise<boolean> {
    try {
      await this.auth();
    } catch (error) {
      if (!(error instanceof chat.HttpError)) throw error;
      this.state.rooms = [];
      this.send("ERROR :Your key no longer opens this door");
      this.close();
      return false;
    }
    if (chat.isADmRoomName(room) && !(await this.stillSees(room))) {
      await this.leave(room);
      return true;
    }
    const joined = this.state.rooms.includes(room);
    if (joined && (message.nick !== this.state.nick || this.has("echo-message"))) this.say(room, message);
    return true;
  }
}

export class IrcSession extends DurableObject {
  declare live: LiveConversation | undefined;

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade") !== "websocket") return new Response("expected a websocket", { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ host: new URL(request.url).host, state: newSessionState(request.headers.get("cf-connecting-ip") || "unknown") });
    await this.ctx.storage.setAlarm(Date.now() + SIGN_IN_WITHIN_MS);
    const offered = (request.headers.get("sec-websocket-protocol") || "").split(",").map((name) => name.trim());
    const headers: Record<string, string> = offered.includes("text.ircv3.net") ? { "sec-websocket-protocol": "text.ircv3.net" } : {};
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  conversationOn(socket: SessionSocket): LiveConversation {
    if (this.live && this.live.socket === socket) return this.live;
    const kept = socket.deserializeAttachment();
    const conversation = new IrcConversation({
      env: this.env, host: kept.host, state: kept.state, sessionId: this.ctx.id.toString(),
      send: (line: string) => { try { socket.send(line); } catch {} },
      close: () => { try { socket.close(1000, "goodbye"); } catch {} },
    });
    this.live = { socket, kept, conversation };
    return this.live;
  }

  alarm(): void {
    for (const socket of this.ctx.getWebSockets() as SessionSocket[]) {
      if (!this.conversationOn(socket).kept.state.registered) try { socket.close(1008, "sign in sooner"); } catch {}
    }
  }

  async webSocketMessage(socket: SessionSocket, data: string | ArrayBuffer): Promise<void> {
    if (typeof data !== "string") return;
    const { kept, conversation } = this.conversationOn(socket);
    for (const line of data.split(/[\r\n]/)) if (line.trim()) await conversation.receive(line.slice(0, 4096));
    try { socket.serializeAttachment(kept); } catch {}
  }

  deliver(room: string, message: IrcMessage): Promise<boolean> | false {
    const [socket] = this.ctx.getWebSockets() as SessionSocket[];
    return socket ? this.conversationOn(socket).conversation.deliver(room, message) : false;
  }

  async webSocketClose(socket: SessionSocket, code: number): Promise<void> {
    await this.conversationOn(socket).conversation.leaveEverything();
    try { socket.close(code === 1005 || code === 1006 ? 1000 : code); } catch {}
  }
}
