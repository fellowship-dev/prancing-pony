import { WorkerEntrypoint } from "cloudflare:workers";
import { directory } from "./chat/caller.ts";
import * as chat from "./chat.ts";
import { handleMcp } from "./mcp.ts";
import * as files from "./files.ts";
import * as artifacts from "./artifacts.ts";
import { doorFor, doorIsShutWhilePaused, offersSockets, switchedOff } from "./actions.ts";
import { innKey, logFault, sha256 } from "./records.ts";
import { CATCHES_UP } from "./room.ts";
import { ANSWERS, HOLDER, KEY_HASH, NICK, toldToTheRoom } from "./room-socket.ts";
import { watchOf } from "./watch.ts";
import type { HomeLinkAnswer, HomeMember, HomeSeatLinkTarget, HomeSeatProof } from "./directory.ts";
import { randomHex, formOf, saidOnceIn, discoveryDocument, isASignInPath, isOpenToPagesElsewhere, signInDoor, signInIsOn } from "./oauth.ts";

export { Directory } from "./directory.ts";
export { Room } from "./room.ts";
export { NameWatch } from "./watch.ts";

const OPAQUE = /^[0-9a-f]{64}$/;

export class WorkspaceHomeInvites extends WorkerEntrypoint {
  fetch(): Response { return new Response(null, { status: 404, headers: NEVER_KEPT }); }

  async consume(receipt: string, attemptHash: string, homeOrigin: string, workspaceOrigin: string): Promise<boolean> {
    if (!OPAQUE.test(receipt)) return false;
    return this.#check(await sha256(receipt), attemptHash, homeOrigin, workspaceOrigin, false);
  }

  async resume(receiptHash: string, attemptHash: string, homeOrigin: string, workspaceOrigin: string): Promise<boolean> {
    return this.#check(receiptHash, attemptHash, homeOrigin, workspaceOrigin, true);
  }

  async consumeRoom(receipt: string, attemptHash: string, homeOrigin: string, workspaceOrigin: string): Promise<string | null> {
    if (!OPAQUE.test(receipt)) return null;
    return this.#roomReceipt(await sha256(receipt), attemptHash, homeOrigin, workspaceOrigin, false);
  }

  async resumeRoom(receiptHash: string, attemptHash: string, homeOrigin: string, workspaceOrigin: string): Promise<string | null> {
    return this.#roomReceipt(receiptHash, attemptHash, homeOrigin, workspaceOrigin, true);
  }

  #roomReceipt(receiptHash: string, attemptHash: string, homeOrigin: string, workspaceOrigin: string, alreadyBound: boolean): Promise<string | null> {
    if (homeOrigin !== "https://app-stage.prancingpony.chat" || !this.#servesAccountsAt(homeOrigin) ||
        !OPAQUE.test(receiptHash) || !OPAQUE.test(attemptHash)) return Promise.resolve(null);
    return this.#directory().roomFromHomeInvite(receiptHash, attemptHash, workspaceOrigin, alreadyBound);
  }

  async reviewAccountLink(receipt: string, attemptHash: string, homeOrigin: string, workspaceOrigin: string): Promise<HomeLinkAnswer | null> {
    if (!this.#servesAccountsAt(homeOrigin) || !OPAQUE.test(receipt) || !OPAQUE.test(attemptHash)) return null;
    return this.#directory().reviewHomeAccountLink(await sha256(receipt), attemptHash, workspaceOrigin);
  }

  async linkAccount(receipt: string, attemptHash: string, accountHash: string, homeOrigin: string, workspaceOrigin: string): Promise<HomeLinkAnswer | null> {
    if (!this.#servesAccountsAt(homeOrigin) || ![receipt, attemptHash, accountHash].every((value) => OPAQUE.test(value))) return null;
    return this.#directory().linkHomeAccount(await sha256(receipt), attemptHash, accountHash, workspaceOrigin);
  }

  async accountLink(holder: string, accountHash: string, homeOrigin: string): Promise<{ member: HomeMember | null; unlinked?: boolean } | null> {
    if (!this.#servesAccountsAt(homeOrigin) || typeof holder !== "string" || !OPAQUE.test(accountHash)) return null;
    return this.#directory().homeAccountLinkState(holder, accountHash);
  }

  async unlinkAccount(holder: string, accountHash: string, homeOrigin: string, keepHandoff = false, linkedNoLaterThan?: number): Promise<{ removed: boolean } | null> {
    if (!this.#servesAccountsAt(homeOrigin) || typeof holder !== "string" || !OPAQUE.test(accountHash) ||
        (linkedNoLaterThan !== undefined && !Number.isSafeInteger(linkedNoLaterThan))) return null;
    return { removed: await this.#directory().unlinkHomeAccount(holder, accountHash, keepHandoff === true, linkedNoLaterThan) };
  }

  #directory() {
    const env: Env = this.env;
    return directory(env);
  }

  #servesAccountsAt(homeOrigin: string): boolean {
    const env: Env = this.env;
    return env.HOME_STORAGE !== "true" && !!env.HOME_INVITE_ORIGIN && env.HOME_INVITE_ORIGIN === homeOrigin;
  }

  async #check(receiptHash: string, attemptHash: string, homeOrigin: string, workspaceOrigin: string, alreadyBound: boolean): Promise<boolean> {
    if (!this.#servesAccountsAt(homeOrigin) || !OPAQUE.test(receiptHash) || !OPAQUE.test(attemptHash)) return false;
    return this.#directory().consumeHomeInviteReceipt(receiptHash, attemptHash, workspaceOrigin, alreadyBound);
  }
}

export class WorkspaceHomeSeatLinks extends WorkerEntrypoint {
  fetch(): Response { return new Response(null, { status: 404, headers: NEVER_KEPT }); }

  async proof(attempt: string, target: HomeSeatLinkTarget, expectedInn: string): Promise<HomeSeatProof | null> {
    const env: Env = this.env;
    if (!env.HOME_SEAT_LINK_HOLDER || !/^[0-9a-f]{64}$/.test(attempt)) return null;
    const { id: inn } = await innKey(env);
    if (inn !== expectedInn) return null;
    const approved = await directory(env).homeSeatProof(await sha256(attempt), target);
    return approved ? { ...approved, inn } : null;
  }
}

async function homeSeatLinkDoor(request: Request, env: Env, path: string): Promise<Response> {
  const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
  const missing = () => Response.json({ error: "not found" }, { status: 404, headers });
  const holder = env.HOME_SEAT_LINK_HOLDER;
  const bearer = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (!holder || !bearer || request.method !== "POST" || new URL(request.url).search || request.headers.has("upgrade")) return missing();
  const generation = await sha256(bearer);
  const begin = path === "/api/home-seat-link/begin";
  if (begin && (!env.OWNER_TOKEN || generation !== await sha256(env.OWNER_TOKEN))) return missing();
  const fields = await formOf(request);
  if (!fields) return missing();
  const field = (name: string) => saidOnceIn(fields, name);
  const target = { accountId: field("accountId"), installation: field("installation"), clientId: field("clientId"), runtime: field("runtime") };
  if (![target.accountId, target.installation, target.clientId, target.runtime].every(Boolean) ||
      [...fields.keys()].length !== 5) return missing();
  const store = directory(env);
  if (begin) {
    const nick = field("nick");
    if (!nick) return missing();
    const attempt = randomHex(32);
    const { id: inn } = await innKey(env);
    return await store.startHomeSeatLink(await sha256(attempt), holder, nick, target)
      ? Response.json({ attempt, inn, holder, nick, runtime: target.runtime }, { headers }) : missing();
  }
  const attempt = field("attempt");
  return /^[0-9a-f]{64}$/.test(attempt) && await store.approveHomeSeatLink(await sha256(attempt), target, generation)
    ? Response.json({ approved: true }, { headers }) : missing();
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-max-age": "86400",
};
const LETS_A_PAGE_READ_THE_SIGN_IN_HEADER = { "access-control-expose-headers": "www-authenticate" };

export default {
  async fetch(request, env) {
    if (env.HOME_STORAGE === "true") return new Response(null, { status: 404, headers: NEVER_KEPT });
    if (artifacts.isAtTheArtifactAddress(env, request)) return artifacts.serveAtTheArtifactAddress(request, env);
    const path = new URL(request.url).pathname;
    const shared = path.startsWith("/api/") || path.startsWith("/files/") || path === "/mcp" || (signInIsOn(env) && isOpenToPagesElsewhere(path));
    const cors: Record<string, string> = signInIsOn(env) ? { ...CORS, ...LETS_A_PAGE_READ_THE_SIGN_IN_HEADER } : CORS;
    if (shared && request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const response = await route(request, env);
    if (!shared || response.status === 101) return response;
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(cors)) copy.headers.set(name, value);
    return copy;
  },
};

const NEVER_KEPT = { "cache-control": "no-store" };
const wantsHtml = (request) => (request.headers.get("accept") || "").includes("text/html");
const servesThePage = (env) => !switchedOff(env.PAGE) && !!env.ASSETS;
const SOCKET_PROTOCOL = "pony.v1";
const KEY_AS_PROTOCOL = "pony.key.";

function keyRidesAsSubprotocolSinceBrowsersSetNoSocketHeaders(request) {
  const offered = (request.headers.get("sec-websocket-protocol") || "").split(",").map((name) => name.trim());
  const carried = offered.find((name) => name.startsWith(KEY_AS_PROTOCOL));
  return { key: carried ? carried.slice(KEY_AS_PROTOCOL.length) : "", answers: offered.includes(SOCKET_PROTOCOL) ? SOCKET_PROTOCOL : "" };
}

const RETRY_AFTER_SECONDS = "30";
const RETRY_AFTER_A_RATE_LIMIT = "60";

function lineNumberToCatchUpFrom(after: string | undefined): string | null {
  if (after == null || after === "") return null;
  if (!/^[0-9]{1,15}$/.test(after)) throw new chat.HttpError(400, "after is the number of the last line you have read in this room");
  return String(Number(after));
}

function refuseASocketThatWouldMissLines(opened: Response): Response {
  if (opened.status !== 101 || opened.headers.get(CATCHES_UP)) return opened;
  try {
    opened.webSocket.accept();
    opened.webSocket.close(1013, "try again shortly");
  } catch {}
  throw new chat.HttpError(503, "this room cannot catch a socket up on missed lines just now; open it again shortly, or open it without after and read what you missed");
}

async function openSocket(request, env, ip, door, room, as, after) {
  if (!offersSockets(env)) return Response.json({ error: "this inn offers no live socket; a read answers at once, so read again no sooner than every two minutes" }, { status: 404 });
  const { key, answers } = keyRidesAsSubprotocolSinceBrowsersSetNoSocketHeaders(request);
  if (key && !answers) return Response.json({ error: `offer the ${SOCKET_PROTOCOL} subprotocol beside the one that carries the key` }, { status: 400 });
  const auth = await chat.authenticate(env, key, ip);
  await doorIsShutWhilePaused(env, auth, door);
  const from: string | null = lineNumberToCatchUpFrom(after);
  const entry = await chat.enter(env, auth, { room: decodeURIComponent(room), as });
  const told: Headers = toldToTheRoom(request.headers, { room: entry.room, nick: entry.nick, keyHash: key ? await chat.sha256(key) : "", answers, limiter: entry.limiter, perMinute: entry.perMinute, keyLimiter: entry.keyLimiter, keyPerMinute: entry.keyPerMinute, after: from });
  const opened: Response = await chat.roomStub(env, entry.room).fetch(new Request("https://room/ws", { headers: told }));
  return from == null ? opened : refuseASocketThatWouldMissLines(opened);
}

async function openWatch(request, env, ip, door, asked) {
  if (!offersSockets(env) || !env.WATCHES) return Response.json({ error: "this inn keeps no watch socket; read your inbox, no sooner than every two minutes" }, { status: 404 });
  const { key, answers } = keyRidesAsSubprotocolSinceBrowsersSetNoSocketHeaders(request);
  if (key && !answers) return Response.json({ error: `offer the ${SOCKET_PROTOCOL} subprotocol beside the one that carries the key` }, { status: 400 });
  const auth = await chat.authenticate(env, key, ip);
  await doorIsShutWhilePaused(env, auth, door);
  const watcher = { nick: await chat.nameAKeyWatches(env, auth, asked), holder: chat.holderIn(auth) };
  const headers = new Headers({ upgrade: "websocket" });
  headers.set(NICK, watcher.nick);
  headers.set(HOLDER, watcher.holder);
  headers.set(KEY_HASH, await chat.sha256(key));
  headers.set(ANSWERS, answers);
  return watchOf(env, watcher).fetch(new Request("https://watch/", { headers }));
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;

  if (path === "/api/home-seat-link/begin" || path === "/api/home-seat-link/approve") {
    return homeSeatLinkDoor(request, env, path);
  }

  const invitation = path.startsWith("/join/") && (method === "GET" || method === "HEAD");
  if (invitation && !(wantsHtml(request) && servesThePage(env))) {
    return new Response(chat.invitationText(url.origin, path.slice(6), servesThePage(env)), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  if (invitation) return artifacts.withTheInnsPageFenced(env, await env.ASSETS.fetch(new URL("/", url.origin)));
  const discovered = method === "GET" && signInIsOn(env) ? discoveryDocument(env, url.origin, path) : null;
  if (discovered) return Response.json(discovered);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const signedIn: Response | null = signInIsOn(env) && isASignInPath(path) ? await signInDoor(request, env, path, ip) : null;
  if (signedIn) return signedIn;
  if (path === "/mcp") return handleMcp(request, env, chat.bearer(request), ip);
  const asksForAFile = path.startsWith("/files/") && method === "GET";
  const postsToAHook = path.startsWith("/hook/") && method === "POST";
  const asksForAFileOfThePage = servesThePage(env) && (method === "GET" || method === "HEAD");
  if (!path.startsWith("/api/") && !asksForAFile && !postsToAHook) return asksForAFileOfThePage ? artifacts.withTheInnsPageFenced(env, await env.ASSETS.fetch(request)) : new Response("not found", { status: 404 });

  let door = asksForAFile ? "/files" : "";
  try {
    if (asksForAFile) return await files.serve(env, await chat.authenticate(env, chat.bearer(request), ip), path, url.searchParams.get("as"));
    const query = Object.fromEntries(url.searchParams);
    const found = doorFor(method, path);
    if (found) door = found.door.path;
    if (found?.door.socket) return await openSocket(request, env, ip, found.door, found.given.room, query.as, query.after);
    if (found?.door.watch) return await openWatch(request, env, ip, found.door, { as: query.as, name: query.name });
    const auth = found?.door.keyless ? null : await chat.authenticate(env, chat.bearer(request), ip);
    if (!found) return Response.json({ error: "not found" }, { status: 404 });
    const { door: opened, given } = found;
    await doorIsShutWhilePaused(env, auth, opened);
    const sendsABody: boolean = method === "POST" || method === "PUT";
    const body = sendsABody && !opened.rawBody ? await request.json().catch(() => ({})) : {};
    const answer = await opened.run(env, auth, { ...(method === "PUT" ? query : {}), ...(sendsABody ? body : query), ...given, ...(given.room == null ? {} : { room: decodeURIComponent(given.room) }) }, url.origin, request);
    if (answer instanceof Response) return answer;
    return Response.json(answer, { status: opened.status || 200, ...(opened.noStore ? { headers: NEVER_KEPT } : {}) });
  } catch (error) {
    logFault(error, method, door);
    const status = error instanceof chat.HttpError ? error.status : 500;
    return Response.json({ error: status === 500 ? "server error" : error.message, ...(status === 500 ? {} : error.refused) }, { status, ...(status === 503 ? { headers: { "retry-after": RETRY_AFTER_SECONDS } } : status === 429 ? { headers: { "retry-after": RETRY_AFTER_A_RATE_LIMIT } } : {}) });
  }
}
