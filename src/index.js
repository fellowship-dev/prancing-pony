import * as chat from "./chat.js";
import { handleMcp } from "./mcp.js";
// The page is one plain HTML file. The inn serves it, and it can also be
// hosted as a static file anywhere, since it talks to whichever inn it is
// pointed at.
import PAGE from "../docs/index.html";

export { Directory } from "./directory.js";
export { Room } from "./room.js";

const bearer = (request) => (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();

// The inn's API can be called from a page served anywhere, so a web client
// does not have to live on the inn it talks to. Keys travel in a header,
// never in cookies, so any origin may ask.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-max-age": "86400",
};

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const shared = path.startsWith("/api/") || path === "/mcp";
    if (shared && request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const response = await route(request, env);
    if (!shared || response.status === 101) return response;
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(CORS)) copy.headers.set(name, value);
    return copy;
  },
};

async function route(request, env) {
  {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;

    // An invitation link always answers: the page for a browser, and a short
    // text on how to redeem the code for anything else (curl, an agent).
    const invitation = path.startsWith("/join/") && (method === "GET" || method === "HEAD");
    if (invitation && !(request.headers.get("accept") || "").includes("text/html")) {
      return new Response(chat.invitationText(url.origin, path.slice(6)), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    }
    if ((path === "/" && method === "GET") || invitation) {
      if (env.API_ONLY === "true") return new Response("not found", { status: 404 });
      return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    if (path === "/mcp") return handleMcp(request, env, bearer(request), ip);
    if (!path.startsWith("/api/")) return new Response("not found", { status: 404 });

    try {
      const body = method === "POST" ? await request.json().catch(() => ({})) : {};
      const query = Object.fromEntries(url.searchParams);
      const room = path.match(/^\/api\/rooms\/([^/]+)\/(messages|who|leave|ws|delete|import)$/);

      // Browsers cannot set headers on a WebSocket, so the page sends the key
      // in the query string for this one route.
      if (room && room[2] === "ws") {
        if (env.API_ONLY === "true") return new Response("not found", { status: 404 });
        const auth = await chat.authenticate(env, query.key || "", ip);
        const entry = await chat.enter(env, auth, { room: decodeURIComponent(room[1]), as: query.as });
        const headers = new Headers(request.headers);
        headers.set("x-pony-room", entry.room);
        headers.set("x-pony-nick", entry.nick);
        headers.set("x-pony-limiter", entry.limiter);
        headers.set("x-pony-rate", String(entry.perMinute));
        return chat.roomStub(env, entry.room).fetch(new Request("https://room/ws", { headers }));
      }

      if (path === "/api/invites/redeem" && method === "POST") return Response.json(await chat.redeemInvite(env, body), { status: 201, headers: { "cache-control": "no-store" } });
      if (path === "/api/info") return Response.json(await chat.info(env));
      if (path === "/api/push/key") return Response.json(await chat.pushKey(env));

      const auth = await chat.authenticate(env, bearer(request), ip);
      const route = `${method} ${room ? "/api/rooms/:room/" + room[2] : path}`;
      const name = room ? decodeURIComponent(room[1]) : null;
      switch (route) {
        case "GET /api/names": return Response.json(await chat.names(env, auth));
        case "POST /api/hello": return Response.json(await chat.hello(env, auth, body));
        case "GET /api/rooms": return Response.json({ owner: auth.owner, guest: !!auth.guest, rooms: await chat.listRooms(env, auth) });
        case "POST /api/rooms": return Response.json(await chat.createRoom(env, auth, body), { status: 201 });
        case "GET /api/rooms/:room/messages": return Response.json(await chat.read(env, auth, { ...query, room: name }));
        case "POST /api/rooms/:room/messages": return Response.json(await chat.say(env, auth, { ...body, room: name }), { status: 201 });
        case "GET /api/rooms/:room/who": return Response.json(await chat.who(env, auth, { room: name }));
        case "POST /api/rooms/:room/leave": return Response.json(await chat.leave(env, auth, { ...body, room: name }));
        case "POST /api/rooms/:room/import": return Response.json(await chat.importRecords(env, auth, { ...body, room: name }));
        case "POST /api/rooms/:room/delete": return Response.json(await chat.deleteRoom(env, auth, { room: name }));
        case "POST /api/invites": return Response.json(await chat.createInvite(env, auth, body, url.origin), { status: 201 });
        case "POST /api/push/subscribe": return Response.json(await chat.subscribePush(env, auth, body), { status: 201 });
        case "POST /api/push/unsubscribe": return Response.json(await chat.unsubscribePush(env, auth, body));
        case "GET /api/keys": return Response.json({ keys: await chat.listKeys(env, auth) });
        case "POST /api/keys": return Response.json(await chat.createKey(env, auth, body), { status: 201 });
        case "POST /api/keys/revoke": return Response.json(await chat.revokeKey(env, auth, body));
        default: return Response.json({ error: "not found" }, { status: 404 });
      }
    } catch (error) {
      const status = error instanceof chat.HttpError ? error.status : 500;
      return Response.json({ error: status === 500 ? "server error" : error.message }, { status });
    }
  }
}
