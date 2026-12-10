import * as chat from "./chat.ts";
import { handleMcp } from "./mcp.ts";
import * as files from "./files.ts";
import * as speech from "./speech.ts";
import PAGE from "../docs/index.html";

export { Directory } from "./directory.ts";
export { Room } from "./room.ts";
export { IrcSession } from "./irc.ts";

const bearer = (request) => (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-max-age": "86400",
};

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const shared = path.startsWith("/api/") || path.startsWith("/files/") || path === "/mcp";
    if (shared && request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const response = await route(request, env);
    if (!shared || response.status === 101) return response;
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(CORS)) copy.headers.set(name, value);
    return copy;
  },
};

async function contractRoute(env, auth, method, input, step) {
  if (method === "GET" && !step) return Response.json(await chat.listContracts(env, auth, input));
  if (method !== "POST") return Response.json({ error: "not found" }, { status: 404 });
  if (!step) return Response.json(await chat.proposeContract(env, auth, input), { status: 201 });
  const steps = { value: chat.valueContract, claim: chat.claimContract, release: chat.releaseContract, proof: chat.proveContract, accept: chat.acceptContract, reject: chat.rejectContract, cancel: chat.cancelContract };
  return Response.json(await steps[step](env, auth, input));
}

const NEVER_KEPT = { "cache-control": "no-store" };
const wantsHtml = (request) => (request.headers.get("accept") || "").includes("text/html");
const switchedOff = (setting) => /^(false|0|off|no)$/i.test(String(setting ?? "").trim());
const servesThePage = (env) => !switchedOff(env.PAGE);
const offersSockets = (env) => !switchedOff(env.SOCKETS);
const SOCKET_PROTOCOL = "pony.v1";
const KEY_AS_PROTOCOL = "pony.key.";

function socketKey(request) {
  const offered = (request.headers.get("sec-websocket-protocol") || "").split(",").map((name) => name.trim());
  const carried = offered.find((name) => name.startsWith(KEY_AS_PROTOCOL));
  return { key: carried ? carried.slice(KEY_AS_PROTOCOL.length) : "", answers: offered.includes(SOCKET_PROTOCOL) ? SOCKET_PROTOCOL : "" };
}

async function route(request, env) {
  {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;

    const invitation = path.startsWith("/join/") && (method === "GET" || method === "HEAD");
    if (invitation && !(wantsHtml(request) && servesThePage(env))) {
      return new Response(chat.invitationText(url.origin, path.slice(6), servesThePage(env)), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    }
    if (path === "/" && method === "GET" && !servesThePage(env)) return new Response("not found", { status: 404 });
    if ((path === "/" && method === "GET") || invitation) {
      return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
    if (path === "/irc" && env.IRC && offersSockets(env)) return env.IRC.get(env.IRC.newUniqueId()).fetch(request);
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    if (path === "/mcp") return handleMcp(request, env, bearer(request), ip);
    const asksForAFile = path.startsWith("/files/") && method === "GET";
    if (!path.startsWith("/api/") && !asksForAFile) return new Response("not found", { status: 404 });

    try {
      if (asksForAFile) return await files.serve(env, await chat.authenticate(env, bearer(request), ip), path);
      if (path === "/api/transcribe" && method === "POST") {
        return Response.json(await speech.transcribe(env, await chat.authenticate(env, bearer(request), ip), request));
      }
      if (path === "/api/files" && method === "POST") {
        return Response.json(await files.upload(env, await chat.authenticate(env, bearer(request), ip), request, url.origin), { status: 201 });
      }
      const body = method === "POST" ? await request.json().catch(() => ({})) : {};
      const query = Object.fromEntries(url.searchParams);
      const room = path.match(/^\/api\/rooms\/([^/]+)\/(messages|search|reactions|note|taking|who|board|leave|ws|delete|import|close)$/);

      // Browsers cannot set headers on a WebSocket, so the key arrives as a
      // subprotocol.
      if (room && room[2] === "ws") {
        if (!offersSockets(env)) return Response.json({ error: "this inn offers no live socket; read with wait instead" }, { status: 404 });
        const { key, answers } = socketKey(request);
        if (key && !answers) return Response.json({ error: `offer the ${SOCKET_PROTOCOL} subprotocol beside the one that carries the key` }, { status: 400 });
        const auth = await chat.authenticate(env, key, ip);
        const entry = await chat.enter(env, auth, { room: decodeURIComponent(room[1]), as: query.as });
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
        return chat.roomStub(env, entry.room).fetch(new Request("https://room/ws", { headers }));
      }

      if (path === "/api/invites/redeem" && method === "POST") return Response.json(await chat.redeemInvite(env, body), { status: 201, headers: NEVER_KEPT });
      if (path === "/api/info") return Response.json(await chat.info(env));
      if (path === "/api/push/key") return Response.json(await chat.pushKey(env));

      const auth = await chat.authenticate(env, bearer(request), ip);
      const contract = path.match(/^\/api\/rooms\/([^/]+)\/contracts(?:\/(\d+)\/(value|claim|release|proof|accept|reject|cancel))?$/);
      if (contract) return await contractRoute(env, auth, method, { ...(method === "GET" ? query : body), room: decodeURIComponent(contract[1]), contract: contract[2] }, contract[3]);
      const hiding = method === "POST" && path.match(/^\/api\/rooms\/([^/]+)\/messages\/(\d+)\/(hide|show)$/);
      if (hiding) return Response.json(await chat[hiding[3]](env, auth, { ...body, room: decodeURIComponent(hiding[1]), line: hiding[2] }));
      const route = `${method} ${room ? "/api/rooms/:room/" + room[2] : path}`;
      const name = room ? decodeURIComponent(room[1]) : null;
      switch (route) {
        case "GET /api/names": return Response.json(await chat.names(env, auth));
        case "POST /api/names/move": return Response.json(await chat.moveName(env, auth, body));
        case "POST /api/hello": return Response.json(await chat.hello(env, auth, body));
        case "GET /api/rooms": return Response.json({ owner: auth.owner, guest: !!auth.guest, rooms: await chat.listRooms(env, auth, query), ...(auth.only ? { your_key: await chat.roomOfYourKey(env, auth) } : {}),sockets: offersSockets(env), files: !!env.FILES, speech: !!env.AI, accept_by: chat.whoMayAccept(env), reactions: chat.reactionPalette(env), pint_reaction: chat.pintReaction(env) || null, pints: chat.pintsAreOn(env) ? chat.pintName(env) : null });
        case "POST /api/rooms": return Response.json(await chat.createRoom(env, auth, body), { status: 201 });
        case "GET /api/rooms/:room/messages": return Response.json(await chat.read(env, auth, { ...query, room: name }));
        case "POST /api/rooms/:room/messages": return Response.json(await chat.say(env, auth, { ...body, room: name }), { status: 201 });
        case "GET /api/rooms/:room/search": return Response.json(await chat.search(env, auth, { ...query, room: name }));
        case "POST /api/rooms/:room/reactions": return Response.json(await chat.react(env, auth, { ...body, room: name }));
        case "GET /api/rooms/:room/note": return Response.json(await chat.roomNote(env, auth, { room: name }));
        case "POST /api/rooms/:room/note": return Response.json(await chat.setRoomNote(env, auth, { ...body, room: name }));
        case "GET /api/rooms/:room/taking": return Response.json(await chat.roomTaking(env, auth, { room: name }));
        case "POST /api/rooms/:room/taking": return Response.json(await chat.setRoomTaking(env, auth, { ...body, room: name }));
        case "GET /api/rooms/:room/who": return Response.json(await chat.who(env, auth, { room: name }));
        case "GET /api/rooms/:room/board": return Response.json(await chat.roomBoard(env, auth, { room: name }));
        case "POST /api/rooms/:room/leave": return Response.json(await chat.leave(env, auth, { ...body, room: name }));
        case "POST /api/rooms/:room/import": return Response.json(await chat.importRecords(env, auth, { ...body, room: name }));
        case "POST /api/rooms/:room/close": return Response.json(await chat.closeRoom(env, auth, { room: name }));
        case "POST /api/rooms/:room/delete": return Response.json(await chat.deleteRoom(env, auth, { room: name }));
        case "POST /api/invites": return Response.json(await chat.createInvite(env, auth, body, url.origin), { status: 201, headers: NEVER_KEPT });
        case "POST /api/push/subscribe": return Response.json(await chat.subscribePush(env, auth, body), { status: 201 });
        case "POST /api/push/unsubscribe": return Response.json(await chat.unsubscribePush(env, auth, body));
        case "GET /api/gravestones": return Response.json(await chat.gravestones(env));
        case "GET /api/pints": return Response.json(await chat.pintTally(env));
        case "POST /api/pints/brew": return Response.json(await chat.brewPints(env, auth, body), { status: 201 });
        case "POST /api/pints/give": return Response.json(await chat.givePints(env, auth, body), { status: 201 });
        case "POST /api/files/remove": return Response.json(await files.remove(env, auth, body));
        case "GET /api/status": return Response.json(await chat.myStatus(env, auth, query));
        case "POST /api/status": return Response.json(await chat.setStatus(env, auth, body));
        case "GET /api/display": return Response.json(await chat.myDisplayName(env, auth, query));
        case "POST /api/display": return Response.json(await chat.setDisplayName(env, auth, body));
        case "GET /api/tags": return Response.json(await chat.listTags(env));
        case "POST /api/tags": return Response.json(await chat.grantTag(env, auth, body), { status: 201 });
        case "POST /api/tags/revoke": return Response.json(await chat.revokeTag(env, auth, body));
        case "POST /api/people/remove": return Response.json(await chat.removeSomeone(env, auth, body));
        case "GET /api/keys": return Response.json({ keys: await chat.listKeys(env, auth) });
        case "POST /api/keys": return Response.json(await chat.createKey(env, auth, body), { status: 201, headers: NEVER_KEPT });
        case "POST /api/keys/revoke": return Response.json(await chat.revokeKey(env, auth, body));
        default: return Response.json({ error: "not found" }, { status: 404 });
      }
    } catch (error) {
      const status = error instanceof chat.HttpError ? error.status : 500;
      return Response.json({ error: status === 500 ? "server error" : error.message }, { status });
    }
  }
}
