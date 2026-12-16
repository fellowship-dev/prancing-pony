// A test-only service boundary. Public callers get the browser door. The
// configured connector binding gets a separate function, never a public path.
import { authenticate, nickFrom } from "../src/chat/caller.ts";
import { HttpError } from "../src/records.ts";
import { worker } from "./inn.mjs";

const missing = () => Response.json({ error: "not found" }, { status: 404 });
const unauthorized = () => Response.json({ error: "unauthorized" }, { status: 401 });
const dmRoom = /^dm-[a-f0-9]{24}$/;
const roomTools = new Set(["read", "say", "search"]);
const accountTools = new Set(["hello", "list_rooms", "inbox", "answer_friend", "workspace_members"]);
const roomDoor = /^\/api\/rooms\/(dm-[a-f0-9]{24})\/(messages|search|ws)$/;

export function homeIngress({ browserOrigin, serviceOrigin, inn, accounts, sessions, installations, bearers }) {
  const resource = serviceOrigin + "/mcp";

  async function active(account, principal) {
    try {
      const auth = await authenticate(inn.env, principal.key, undefined, principal.installation ? resource : "");
      if (auth.owner || auth.guest || auth.only || auth.label !== principal.holder) return false;
      if (await nickFrom(inn.env, auth, principal.as) !== principal.nick) return false;
      return principal.installation
        ? !!auth.oauth && inn.directory.isUnderTheWingOf(account.person.holder, auth.label)
        : !auth.oauth;
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return false;
    }
  }

  async function roster(account) {
    const members = [];
    for (const principal of [account.person, ...account.agents]) {
      if (await active(account, principal)) members.push({ nick: principal.nick });
    }
    return { members };
  }

  async function knows(account, name) {
    return (await roster(account)).members.some(({ nick }) => nick === name);
  }

  async function browser(request) {
    const url = new URL(request.url);
    if (url.origin !== browserOrigin) return missing();
    const path = url.pathname;
    const session = /^home_session=([a-f0-9]{32})$/.exec(request.headers.get("cookie") ?? "")?.[1];
    const account = accounts.get(sessions.get(session));
    const principal = account?.person;
    if (!principal || !(await active(account, principal))) return unauthorized();

    const method = request.method;
    const room = roomDoor.exec(path);
    const upgrade = room?.[2] === "ws" || path === "/api/watch";
    const read = method === "GET" && ["/api/workspace/members", "/api/inbox", "/api/rooms"].includes(path);
    const write = method === "POST" && ["/api/friends", "/api/dm"].includes(path);
    const readRoom = method === "GET" && room && !upgrade;
    const writeRoom = method === "POST" && room?.[2] === "messages";
    if (!read && !write && !readRoom && !writeRoom && !(method === "GET" && upgrade)) return missing();
    if ((upgrade || method === "POST") && request.headers.get("origin") !== browserOrigin) return missing();
    if (path === "/api/workspace/members") return Response.json(await roster(account));

    // Forward a fresh request. The caller's headers, identity and input fields
    // never select the upstream credential or change the upstream action.
    const target = new URL(path, serviceOrigin);
    const headers = new Headers();
    let body;
    if (upgrade) {
      if (request.headers.get("upgrade") !== "websocket") return missing();
      headers.set("upgrade", "websocket");
      headers.set("sec-websocket-protocol", "pony.v1, pony.key." + principal.key);
    } else {
      headers.set("authorization", "Bearer " + principal.key);
    }
    if (method === "GET") {
      if (url.searchParams.has("as") && url.searchParams.get("as") !== principal.as) return missing();
      if (path === "/api/watch" && url.searchParams.has("name") && url.searchParams.get("name") !== principal.nick) return missing();
      target.searchParams.set("as", principal.as);
      const fields = path === "/api/inbox" ? ["peek"] : room?.[2] === "search" ? ["q"] : ["after"];
      for (const field of fields) {
        if (url.searchParams.has(field)) target.searchParams.set(field, url.searchParams.get(field));
      }
    } else {
      const input = await request.json().catch(() => null);
      if (!input || (input.as != null && input.as !== principal.as)) return missing();
      const scoped = { as: principal.as };
      if (path === "/api/dm") {
        if (!Array.isArray(input.names) || new Set(input.names).size !== 2 || input.names.length !== 2 || input.names.includes(principal.nick)) return missing();
        for (const name of input.names) if (!(await knows(account, name))) return missing();
        scoped.names = input.names;
      } else if (path === "/api/friends") {
        if (!(await knows(account, input.name))) return missing();
        scoped.name = input.name;
      } else {
        scoped.body = input.body;
      }
      headers.set("content-type", "application/json");
      body = JSON.stringify(scoped);
    }
    return worker.fetch(new Request(target, { method, headers, body }), inn.env);
  }

  async function connector(request) {
    if (request.url !== resource || request.method !== "POST") return missing();
    const credential = request.headers.get("authorization");
    const installation = bearers.get(credential);
    const linked = installations.get(installation);
    const account = accounts.get(linked?.account);
    const principal = account?.agents.find((agent) => agent.installation === installation && agent.holder === linked.holder);
    if (!principal || credential !== "Bearer " + principal.key) return unauthorized();
    if (!(await active(account, account.person)) || !(await active(account, principal))) return unauthorized();

    const message = await request.json();
    const { name, arguments: input } = message.params ?? {};
    const result = (value) => Response.json({ jsonrpc: "2.0", id: message.id, result: value });
    const refuse = () => result({ isError: true, content: [{ type: "text", text: "Not available in Home." }] });
    if (message.method !== "tools/call" || !input || (input.as != null && input.as !== principal.as)) return refuse();
    if (!accountTools.has(name) && !(roomTools.has(name) && typeof input.room === "string" && dmRoom.test(input.room))) return refuse();
    if (name === "answer_friend" && !(await knows(account, input.name))) return refuse();
    if (name === "workspace_members") return result({ content: [{ type: "text", text: JSON.stringify(await roster(account)) }] });
    const scoped = name === "hello" ? {} : { ...input, as: principal.as };
    return worker.fetch(new Request(resource, {
      method: "POST",
      headers: { authorization: credential, "content-type": "application/json" },
      body: JSON.stringify({ ...message, params: { name, arguments: scoped } }),
    }), inn.env);
  }

  return { browser, connector };
}
