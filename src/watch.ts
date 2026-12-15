import { DurableObject } from "cloudflare:workers";
import { HttpError, authenticateByHash, canSee, directory, holderFor, holderIn, unlessTheDirectoryRunsOlderCode } from "./chat/caller.ts";
import type { Watcher } from "./directory.ts";
import { ANSWERS, HOLDER, KEY_HASH, NICK } from "./room-socket.ts";
import { EventError, MentionDelivery } from "./mcp-events.ts";
import type { MentionEvent } from "./mcp-events.ts";

const RETRY_AFTER_SECONDS = "30";
const NOT_KEPT_YET = "the inn is between two versions and keeps no watch just now; open it again in a minute, and read your inbox meanwhile";
const NO_LONGER_YOURS = "your key no longer opens this door, or the name is no longer its own";

interface Watching extends Watcher {
  keyHash: string;
}

interface WatchSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(kept: Watching): void;
  deserializeAttachment(): Watching | null;
}

export interface Named extends Watcher {
  room: string;
  message: object;
}

export const watchOf = (env: Pick<Env, "WATCHES">, { holder, nick }: Watcher) => env.WATCHES.get(env.WATCHES.idFromName(`${holder}\n${nick}`));

export class NameWatch extends DurableObject {
  private mentionDelivery = new MentionDelivery(this.ctx.storage, this.env);

  async subscribeMention(value: Parameters<MentionDelivery["subscribe"]>[0]) {
    try { return { result: await this.mentionDelivery.subscribe(value) }; }
    catch (error) {
      if (!(error instanceof EventError)) throw error;
      return { error: { code: error.code, message: error.message, ...(error.reason ? { data: { reason: error.reason } } : {}) } };
    }
  }
  unsubscribeMention(id: string) { return this.mentionDelivery.unsubscribe(id); }
  enqueueMention(event: MentionEvent) { return this.mentionDelivery.enqueue(event); }
  alarm() { return this.mentionDelivery.alarm(); }

  async fetch(request: Request): Promise<Response> {
    const nick: string | null = request.headers.get(NICK);
    const holder: string | null = request.headers.get(HOLDER);
    if (request.headers.get("upgrade") !== "websocket" || !nick || !holder) return new Response("expected a websocket", { status: 426 });
    const [client, server] = Object.values(new WebSocketPair()) as WatchSocket[];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ keyHash: request.headers.get(KEY_HASH) || "", holder, nick });
    try {
      await unlessTheDirectoryRunsOlderCode(() => directory(this.env).watchOpened({ nick, holder }), NOT_KEPT_YET);
    } catch (error) {
      try { server.close(1013, "try again shortly"); } catch {}
      if (!(error instanceof HttpError)) throw error;
      return Response.json({ error: error.message }, { status: error.status, headers: { "retry-after": RETRY_AFTER_SECONDS } });
    }
    const answers: string | null = request.headers.get(ANSWERS);
    return new Response(null, { status: 101, webSocket: client, headers: answers ? { "sec-websocket-protocol": answers } : {} });
  }

  async named({ room, message, nick, holder }: Named): Promise<void> {
    const sockets = this.ctx.getWebSockets() as WatchSocket[];
    if (!sockets.length) return directory(this.env).watchClosed({ nick, holder });
    const found: RoomRow | null = await directory(this.env).getRoom(room);
    if (!found) return;
    const frame: string = JSON.stringify({ type: "message", room, message });
    for (const socket of sockets) {
      if (!(await this.stillSees(socket, found))) continue;
      try { socket.send(frame); } catch {}
    }
  }

  async stillSees(socket: WatchSocket, room: RoomRow): Promise<boolean> {
    const { keyHash, holder, nick } = socket.deserializeAttachment() || { keyHash: "", holder: "", nick: "" };
    let auth: Auth;
    try {
      auth = await authenticateByHash(this.env, keyHash);
      if (auth.guest || holderIn(auth) !== holder || (await holderFor(this.env, nick)) !== holder) throw new HttpError(403, NO_LONGER_YOURS);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      try { socket.close(1008, NO_LONGER_YOURS); } catch {}
      return false;
    }
    return canSee(auth, room, nick);
  }

  async webSocketClose(socket: WatchSocket, code: number): Promise<void> {
    try { socket.close(code === 1005 || code === 1006 ? 1000 : code); } catch {}
    const kept: Watching | null = socket.deserializeAttachment();
    const others: WatchSocket[] = (this.ctx.getWebSockets() as WatchSocket[]).filter((open: WatchSocket): boolean => open !== socket);
    if (kept && !others.length) await directory(this.env).watchClosed({ nick: kept.nick, holder: kept.holder }).catch(() => {});
  }
}
