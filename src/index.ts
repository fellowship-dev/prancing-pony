import * as chat from "./chat.ts";
import { handleMcp } from "./mcp.ts";
import * as files from "./files.ts";
import { PAUSED_INN, doorFor, doorIsShutWhilePaused, offersSockets, switchedOff } from "./actions.ts";
import { logFault } from "./records.ts";
import { CATCHES_UP } from "./room.ts";
import { watchOf } from "./watch.ts";
import { discoveryDocument, isASignInPath, isOpenToPagesElsewhere, signInDoor, signInIsOn } from "./oauth.ts";

export { Directory } from "./directory.ts";
export { Room } from "./room.ts";
export { IrcSession } from "./irc.ts";
export { NameWatch } from "./watch.ts";

const bearer = (request) => (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-max-age": "86400",
};
const LETS_A_PAGE_READ_THE_SIGN_IN_HEADER = { "access-control-expose-headers": "www-authenticate" };

export default {
  async fetch(request, env) {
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
  const headers = new Headers(request.headers);
  headers.delete("sec-websocket-protocol");
  headers.set("x-pony-room", entry.room);
  headers.set("x-pony-nick", entry.nick);
  headers.set("x-pony-key-hash", key ? await chat.sha256(key) : "");
  headers.set("x-pony-answers-protocol", answers);
  headers.set("x-pony-key-limiter", entry.keyLimiter);
  headers.set("x-pony-key-rate", String(entry.keyPerMinute));
  headers.set("x-pony-limiter", entry.limiter);
  headers.set("x-pony-rate", String(entry.perMinute));
  headers.delete("x-pony-after");
  if (from == null) return chat.roomStub(env, entry.room).fetch(new Request("https://room/ws", { headers }));
  headers.set("x-pony-after", from);
  return refuseASocketThatWouldMissLines(await chat.roomStub(env, entry.room).fetch(new Request("https://room/ws", { headers })));
}

async function openWatch(request, env, ip, door, asked) {
  if (!offersSockets(env) || !env.WATCHES) return Response.json({ error: "this inn keeps no watch socket; read your inbox, no sooner than every two minutes" }, { status: 404 });
  const { key, answers } = keyRidesAsSubprotocolSinceBrowsersSetNoSocketHeaders(request);
  if (key && !answers) return Response.json({ error: `offer the ${SOCKET_PROTOCOL} subprotocol beside the one that carries the key` }, { status: 400 });
  const auth = await chat.authenticate(env, key, ip);
  await doorIsShutWhilePaused(env, auth, door);
  const watcher = { nick: await chat.nameAKeyWatches(env, auth, asked), holder: chat.holderIn(auth) };
  const headers = new Headers({ upgrade: "websocket" });
  headers.set("x-pony-nick", watcher.nick);
  headers.set("x-pony-holder", watcher.holder);
  headers.set("x-pony-key-hash", await chat.sha256(key));
  headers.set("x-pony-answers-protocol", answers);
  return watchOf(env, watcher).fetch(new Request("https://watch/", { headers }));
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;

  const invitation = path.startsWith("/join/") && (method === "GET" || method === "HEAD");
  if (invitation && !(wantsHtml(request) && servesThePage(env))) {
    return new Response(chat.invitationText(url.origin, path.slice(6), servesThePage(env)), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  if (invitation) return env.ASSETS.fetch(new URL("/", url.origin));
  const discovered = method === "GET" && signInIsOn(env) ? discoveryDocument(env, url.origin, path) : null;
  if (discovered) return Response.json(discovered);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const signedIn: Response | null = signInIsOn(env) && isASignInPath(path) ? await signInDoor(request, env, path, ip) : null;
  if (signedIn) return signedIn;
  if (path === "/irc" && env.IRC && offersSockets(env)) return (await chat.isPaused(env)) ? Response.json({ error: PAUSED_INN }, { status: 402 }) : env.IRC.get(env.IRC.newUniqueId()).fetch(request);
  if (path === "/mcp") return handleMcp(request, env, bearer(request), ip);
  const asksForAFile = path.startsWith("/files/") && method === "GET";
  const postsToAHook = path.startsWith("/hook/") && method === "POST";
  const asksForAFileOfThePage = servesThePage(env) && (method === "GET" || method === "HEAD");
  if (!path.startsWith("/api/") && !asksForAFile && !postsToAHook) return asksForAFileOfThePage ? env.ASSETS.fetch(request) : new Response("not found", { status: 404 });

  let door = asksForAFile ? "/files" : "";
  try {
    if (asksForAFile) return await files.serve(env, await chat.authenticate(env, bearer(request), ip), path, url.searchParams.get("as"));
    const query = Object.fromEntries(url.searchParams);
    const found = doorFor(method, path);
    if (found) door = found.door.path;
    if (found?.door.socket) return await openSocket(request, env, ip, found.door, found.given.room, query.as, query.after);
    if (found?.door.watch) return await openWatch(request, env, ip, found.door, { as: query.as, name: query.name });
    const auth = found?.door.keyless ? null : await chat.authenticate(env, bearer(request), ip);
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
