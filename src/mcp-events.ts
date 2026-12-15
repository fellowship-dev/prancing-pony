import { SAY, sha256 } from "./records.ts";
import { directory, holderIn } from "./chat/caller.ts";

import { mentions } from "./push.ts";

export const MENTION_EVENT = "mention.created";
const DAY = 24 * 60 * 60 * 1000;
const SIGNING_OVERLAP = 5 * 60 * 1000;
const RETRY_DELAYS = [5_000, 30_000, 120_000];
const encoder = new TextEncoder();
const WORD = /^[a-z0-9_-]{1,24}$/;

type Scope = { room: string; sender: string; recipient: string; callbackOrigin: string };
type Subscription = { id: string; url: string; secret: string; room: string; nick: string; holder: string; resource: string; expires: number; generation: number;
  sender?: string; previous?: { secret: string; until: number } };
export type MentionEvent = {
  eventId: string;
  name: typeof MENTION_EVENT;
  timestamp: string;
  data: { room: string; line: number; sender: string; recipient: string };
  cursor: null;
};

export class EventError extends Error {
  readonly code: number;
  readonly reason?: string;
  constructor(code: number, message: string, reason?: string) {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}

export function mentionScope(env: Env): Scope | null {
  if (!env.WATCHES || !env.MCP_EVENT_WAKE) return null;
  try {
    const parts = env.MCP_EVENT_WAKE.split(",").map((part) => part.trim());
    if (parts.length !== 4) return null;
    const [room, sender, recipient, callbackOrigin] = parts;
    const scope = { room, sender, recipient, callbackOrigin };
    const origin = new URL(scope.callbackOrigin);
    if (origin.protocol !== "https:" || origin.origin !== scope.callbackOrigin || origin.port ||
        !origin.hostname.includes(".") || !/[a-z]/i.test(origin.hostname) || origin.hostname.includes(":") ||
        ![scope.room, scope.recipient].every((name) => WORD.test(name)) || !WORD.test(scope.sender.replace(/^@/, "")) ||
        scope.sender === scope.recipient) return null;
    return scope;
  } catch { return null; }
}

export function matchesCloudMention(scope: Pick<Scope, "sender" | "recipient">, line: { nick: string; body: string; kind?: string }): boolean {
  return line.nick === scope.sender && (!line.kind || line.kind === SAY) &&
    mentions(line.body, scope.recipient, { everyone: false });
}

export async function mentionGeneration(env: Env, auth: Auth, scope: Scope): Promise<number | null> {
  if (!auth.oauth || auth.guest || auth.owner || auth.only) return null;
  return directory(env).cloudMentionGeneration({
    room: scope.room, nick: scope.recipient, holder: holderIn(auth), resource: auth.oauth.resource, sender: scope.sender,
  });
}

const schema = (additional: Record<string, object>) => ({
  type: "object", properties: additional, required: Object.keys(additional), additionalProperties: false,
});

export const mentionDefinition = (scope: Scope, linked = false) => ({
  name: MENTION_EVENT,
  description: linked
    ? "Use read with room, the line number as re and the eventId. To reply with say, use the same re and eventId as once."
    : "An explicit mention of your Pony name in the configured room. Use inbox or read to see the line. When replying with say, use its line number as re and eventId as once so retries cannot post twice.",
  delivery: ["webhook"],
  inputSchema: schema({ room: { type: "string", const: scope.room } }),
  payloadSchema: schema({
    room: { type: "string" }, line: { type: "integer" }, sender: { type: "string" }, recipient: { type: "string" },
  }),
});

const endpoint = (scope: Scope, input: unknown): string | null => {
  if (typeof input !== "string" || input.length > 2048) return null;
  try {
    const url = new URL(input);
    return url.origin === scope.callbackOrigin && !url.username && !url.password && !url.hash ? url.href : null;
  } catch { return null; }
};

function signingBytes(secret: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof secret !== "string" || !/^whsec_[A-Za-z0-9+/]{32,88}={0,2}$/.test(secret)) return null;
  try {
    const value = Uint8Array.from(atob(secret.slice(6)), (byte) => byte.charCodeAt(0));
    return value.length >= 24 && value.length <= 64 ? value : null;
  } catch { return null; }
}

export async function subscriptionRequest(
  scope: Scope, auth: Auth, generation: number, input: any, subscribing: boolean, now = Date.now(),
): Promise<Subscription> {
  const url = endpoint(scope, input.delivery?.url);
  const filters = input.arguments;
  if (input.name !== MENTION_EVENT || !filters || Object.keys(filters).length !== 1 || filters.room !== scope.room ||
      input.delivery?.mode !== "webhook" || !url) throw new EventError(-32602, "use the configured room and HTTPS callback");
  const secret = subscribing ? input.delivery.secret : "";
  if (subscribing && !signingBytes(secret)) throw new EventError(-32602, "invalid webhook signing secret");
  const ttl = input.ttlMs ?? DAY;
  if (subscribing && (!Number.isSafeInteger(ttl) || ttl <= 0 || input.cursor != null)) {
    throw new EventError(-32602, "use a positive subscription lifetime and a null cursor");
  }
  const holder = holderIn(auth);
  const resource = auth.oauth!.resource;
  const id = await sha256(JSON.stringify([resource, holder, generation, url, MENTION_EVENT, scope.room]));
  return { id, url, secret, holder, generation, resource, room: scope.room, nick: scope.recipient, sender: scope.sender, expires: now + Math.min(ttl, DAY) };
}

async function signature(secret: string, content: Uint8Array<ArrayBuffer>): Promise<string> {
  const key = await crypto.subtle.importKey("raw", signingBytes(secret)!, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, content);
  return "v1," + btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function signedPost(subscription: Subscription, id: string, body: object, stillPending = () => true): Promise<Response | null> {
  const now = Date.now(), timestamp = String(Math.floor(now / 1000)), text = JSON.stringify(body);
  const content = encoder.encode(id + "." + timestamp + "." + text);
  const secrets = [subscription.secret];
  if (subscription.previous && subscription.previous.until > now) secrets.push(subscription.previous.secret);
  const signatures = await Promise.all(secrets.map((secret) => signature(secret, content)));
  if (!stillPending()) return null;
  return fetch(subscription.url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(5_000),
    headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp,
      "webhook-signature": signatures.join(" "), "x-mcp-subscription-id": subscription.id },
    body: text,
  });
}

const matchesChallenge = (want: string, received: unknown): boolean => {
  if (typeof received !== "string" || received.length !== want.length) return false;
  let different = 0;
  for (let i = 0; i < want.length; i++) different |= want.charCodeAt(i) ^ received.charCodeAt(i);
  return different === 0;
};

async function verifyCallback(subscription: Subscription): Promise<void> {
  const challenge = crypto.randomUUID();
  try {
    const response = await signedPost(subscription, "verify_" + crypto.randomUUID(), { type: "verification", challenge });
    if (response?.ok && matchesChallenge(challenge, (await response.json() as { challenge?: string }).challenge)) return;
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new EventError(-32015, "callback verification timed out", "timeout");
    }
  }
  throw new EventError(-32015, "callback verification failed", "challenge_failed");
}

export class MentionDelivery {
  private readonly storage: any;
  private readonly env: Env;
  constructor(storage: any, env: Env) {
    this.storage = storage;
    this.env = env;
  }

  private schema() {
    this.storage.sql.exec("CREATE TABLE IF NOT EXISTS mcp_mention_subscription (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    this.storage.sql.exec("CREATE TABLE IF NOT EXISTS mcp_mention_deliveries (id TEXT PRIMARY KEY, subscription TEXT NOT NULL, body TEXT NOT NULL, due INTEGER, attempts INTEGER NOT NULL, expires INTEGER NOT NULL)");
  }

  private subscription(): Subscription | null {
    this.schema();
    const body = this.storage.sql.exec("SELECT body FROM mcp_mention_subscription WHERE id = 1").toArray()[0]?.body;
    return body ? JSON.parse(body) : null;
  }

  async subscribe(next: Subscription) {
    const before = this.subscription();
    if (before && before.generation === next.generation && before.expires > Date.now() && before.id !== next.id) throw new EventError(-32602, "end the existing callback first");
    if (!before || before.id !== next.id || before.secret !== next.secret || before.expires <= Date.now()) await verifyCallback(next);
    if (await directory(this.env).cloudMentionGeneration(next) !== next.generation) throw new EventError(-32602, "sign in again before subscribing");
    const current = this.subscription();
    if (current && current.generation > next.generation) throw new EventError(-32602, "sign in again before subscribing");
    if (current && current.generation === next.generation && current.expires > Date.now() && current.id !== next.id) throw new EventError(-32602, "end the existing callback first");
    if (current && (current.id !== next.id || current.expires <= Date.now())) this.unsubscribe(current.id);
    if (current && current.id === next.id && current.expires > Date.now()) {
      if (current.secret !== next.secret) next.previous = { secret: current.secret, until: Date.now() + SIGNING_OVERLAP };
      else if (current.previous && current.previous.until > Date.now()) next.previous = current.previous;
    }
    this.storage.sql.exec("INSERT OR REPLACE INTO mcp_mention_subscription (id, body) VALUES (1, ?)", JSON.stringify(next));
    return { id: next.id, refreshBefore: new Date(next.expires).toISOString(), cursor: null, truncated: false };
  }

  unsubscribe(id: string) {
    if (this.subscription()?.id === id) {
      this.storage.sql.exec("DELETE FROM mcp_mention_subscription WHERE id = 1");
      this.storage.sql.exec("UPDATE mcp_mention_deliveries SET due = NULL WHERE subscription = ?", id);
    }
    return {};
  }

  async enqueue(event: MentionEvent) {
    const sub = this.subscription();
    if (!sub || sub.expires <= Date.now() || sub.room !== event.data.room || sub.nick !== event.data.recipient) return;
    this.storage.sql.exec("INSERT OR IGNORE INTO mcp_mention_deliveries (id, subscription, body, due, attempts, expires) VALUES (?, ?, ?, ?, 0, ?)",
      event.eventId, sub.id, JSON.stringify(event), Date.now(), Date.now() + DAY);
    await this.schedule(sub.id);
  }

  private async schedule(subscription: string) {
    const due = this.storage.sql.exec("SELECT MIN(due) AS next FROM mcp_mention_deliveries WHERE subscription = ?", subscription).toArray()[0]?.next;
    if (due != null) await this.storage.setAlarm(due);
  }

  async alarm(now = Date.now()) {
    const sub = this.subscription();
    const scope = mentionScope(this.env);
    this.storage.sql.exec("DELETE FROM mcp_mention_deliveries WHERE expires <= ?", now);
    if (!sub || sub.expires <= now || !scope || scope.room !== sub.room || scope.recipient !== sub.nick ||
        !endpoint(scope, sub.url)) {
      if (sub) this.unsubscribe(sub.id);
      return;
    }
    const queued = this.storage.sql.exec("SELECT id, body, attempts FROM mcp_mention_deliveries WHERE subscription = ? AND due <= ? ORDER BY due LIMIT 10", sub.id, now).toArray();
    for (const { id, body, attempts } of queued) {
      const event = JSON.parse(body) as MentionEvent;
      const active = () => {
        const current = this.subscription();
        if (current?.id !== sub.id || current.expires <= Date.now()) return null;
        const pending = this.storage.sql.exec("SELECT 1 FROM mcp_mention_deliveries WHERE id = ? AND subscription = ? AND due IS NOT NULL AND attempts = ?",
          id, sub.id, attempts).toArray();
        return pending.length ? current : null;
      };
      const current = active();
      if (!current) continue;
      if (event.data.sender !== scope.sender) {
        this.storage.sql.exec("UPDATE mcp_mention_deliveries SET due = NULL WHERE id = ?", id);
        continue;
      }
      const generation = await directory(this.env).cloudMentionGeneration({ ...current, sender: scope.sender });
      if (!active()) continue;
      if (generation !== current.generation) {
        this.unsubscribe(current.id);
        break;
      }
      let retry = false;
      try {
        const response = await signedPost(current, id, event, () => active()?.secret === current.secret);
        if (!response || !active()) continue;
        retry = response.status === 429 || response.status >= 500;
        if (response.status === 410 && active()?.secret === current.secret) {
          this.unsubscribe(current.id);
          break;
        }
      } catch { retry = true; }
      const delay = RETRY_DELAYS[attempts];
      this.storage.sql.exec("UPDATE mcp_mention_deliveries SET due = ?, attempts = attempts + 1 WHERE id = ? AND due IS NOT NULL AND attempts = ?",
        retry && delay != null ? Date.now() + delay : null, id, attempts);
    }
    await this.schedule(sub.id);
  }
}
