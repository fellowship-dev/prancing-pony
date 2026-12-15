import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OWNER, makeEnv, worker } from "./inn.mjs";

const PINNED = JSON.parse(readFileSync(new URL("./doors-pinned.json", import.meta.url), "utf8"));
const STABLE = "/api/rooms/stable";
const HUNT = "/api/rooms/hunt";
const SUBSCRIPTION = { endpoint: "https://fcm.googleapis.com/fcm/send/stable-door", keys: { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"), auth: Buffer.alloc(16, 2).toString("base64url") } };
const named = (who) => "?as=" + encodeURIComponent(who.as);

const A_LOGO = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function knock(env, { method, path, key, body, type = "application/json", socket = false }) {
  const carried = !key ? {} : socket ? { "sec-websocket-protocol": `pony.v1, pony.key.${key}` } : { authorization: "Bearer " + key };
  return worker.fetch(new Request("https://pony.test" + path, {
    method,
    headers: { "content-type": type, "cf-connecting-ip": "203.0.113.1", ...(socket ? { upgrade: "websocket" } : {}), ...carried },
    body: body === undefined ? undefined : typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body),
  }), env);
}

async function anInnMidEvening() {
  const env = makeEnv({ PINTS: "true", HOOKS: "true", ARTIFACT_ADDRESS: "artifacts.pony.test", AI: { run: async () => ({ text: "second breakfast, please" }) } });
  const kept = new Map();
  env.FILES = {
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
  const call = async (method, path, key, body, type) => {
    const response = await knock(env, { method, path, key, body, type });
    const data = await response.json().catch(() => null);
    assert.ok(response.status < 300, `setting the inn up, ${method} ${path} was answered ${response.status}: ${JSON.stringify(data)}`);
    return data;
  };
  await call("POST", "/api/rooms", OWNER, { name: "stable" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })) };
  const seat = async (label, name) => {
    const { key } = await call("POST", "/api/keys", OWNER, { label });
    return { key, ...(await call("POST", "/api/hello", key, { name })) };
  };
  const sam = await seat("sam", "samwise");
  const nob = await seat("nob", "nob");
  await call("POST", "/api/rooms", sam.key, { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" });
  const said = (await call("POST", `${STABLE}/messages`, sam.key, { as: sam.as, body: "second breakfast is served" })).seq;
  const hidden = (await call("POST", `${STABLE}/messages`, sam.key, { as: sam.as, body: "said in haste" })).seq;
  await call("POST", `${STABLE}/messages/${hidden}/hide`, sam.key, { as: sam.as });
  await call("POST", "/api/pints/brew", OWNER, { pints: 20 });
  await call("PUT", "/api/inn/logo", OWNER, A_LOGO, "image/png");
  const work = async (title, ...steps) => {
    const { contract } = await call("POST", `${STABLE}/contracts`, OWNER, { as: max.as, title });
    for (const [who, step, body] of steps) await call("POST", `${STABLE}/contracts/${contract}/${step}`, who.key, { as: who.as, ...body });
    return contract;
  };
  const proposed = await work("Sweep the yard");
  const taken = await work("Mend the stable door", [sam, "claim"]);
  const proven = await work("Thatch the roof", [max, "value", { pints: 2 }], [sam, "claim"], [sam, "proof", { body: "thatched, see the roof" }]);
  await work("Feed the ponies", [max, "value", { pints: 2 }], [sam, "claim"], [sam, "proof", { body: "fed and watered" }], [max, "accept"]);
  const file = (await call("POST", "/api/files?room=stable&name=door.png", sam.key, "a picture of the door")).url;
  await call("POST", "/api/rooms", OWNER, { name: "cellar", visibility: "private" });
  const artifact = (await call("POST", "/api/files?room=cellar&name=stock.html", OWNER, "<title>What the cellar holds</title>")).url;
  await call("POST", "/api/rooms", OWNER, { name: "attic" });
  await call("POST", "/api/rooms/attic/archive", OWNER, { as: max.as });
  const { code } = await call("POST", "/api/invites", OWNER, { uses: 5 });
  await call("POST", "/api/friends", nob.key, { as: nob.as, name: "samwise" });
  await call("POST", "/api/dm/setting", nob.key, { as: nob.as, dms: "open" });
  const hook = (await call("POST", `${STABLE}/hooks`, OWNER, { name: "ci" })).url;
  env.ROOMS.get("stable").fetch = async () => new Response("the room would upgrade here");
  env.WATCHES.get = () => ({ fetch: async () => new Response("the watch would upgrade here") });
  return { env, max, sam, nob, said, hidden, proposed, taken, proven, file, artifact, code, hook };
}

const step = (which, name, send = () => ({})) => ({ at: (inn) => `${STABLE}/contracts/${inn[which]}/${name}`, send: (inn, who) => ({ as: who.as, ...send(inn, who) }) });
const asYourself = (path, more = () => ({})) => ({ at: () => path, send: (inn, who) => ({ as: who.as, ...more(inn, who) }) });
const plainly = (path, send) => ({ at: () => path, ...(send ? { send: () => send } : {}) });

const KNOCKS = {
  "GET /": plainly("/"),
  "GET /nowhere": plainly("/nowhere"),
  "GET /.well-known/oauth-protected-resource/mcp": plainly("/.well-known/oauth-protected-resource/mcp"),
  "GET /.well-known/oauth-protected-resource": plainly("/.well-known/oauth-protected-resource"),
  "GET /.well-known/oauth-authorization-server": plainly("/.well-known/oauth-authorization-server"),
  "GET /oauth/authorize": plainly("/oauth/authorize?response_type=code&client_id=https%3A%2F%2Fclaude.ai%2Foauth%2Fclient.json"),
  "POST /oauth/approve": plainly("/oauth/approve", { request: "ab".repeat(32), deny: true }),
  "POST /oauth/token": plainly("/oauth/token", { grant_type: "refresh_token", refresh_token: "pony_rt_" + "ab".repeat(32) }),
  "POST /oauth/revoke": plainly("/oauth/revoke", { token: "pony_rt_" + "ab".repeat(32) }),
  "GET /join/:code": { at: (inn) => `/join/${inn.code}` },
  "HEAD /join/:code": { at: (inn) => `/join/${inn.code}` },
  "GET /files/:id/:name": { at: (inn) => new URL(inn.file).pathname },
  "GET /mcp": plainly("/mcp"),
  "POST /mcp": plainly("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }),
  "OPTIONS /api/rooms": plainly("/api/rooms"),
  "GET /api/nowhere": plainly("/api/nowhere"),
  "GET /api/info": plainly("/api/info"),
  "GET /api/push/key": plainly("/api/push/key"),
  "POST /api/invites/redeem": { at: () => "/api/invites/redeem", send: (inn) => ({ code: inn.code }) },
  "GET /api/invites/:code": { at: (inn) => `/api/invites/${inn.code}` },
  "POST /api/transcribe": plainly("/api/transcribe", "a recording of a few words"),
  "POST /api/files": plainly("/api/files?room=stable&name=yard.png", "a picture of the yard"),
  "POST /api/files/remove": { at: () => "/api/files/remove", send: (inn) => ({ url: inn.file }) },
  "POST /api/files/view": { at: () => "/api/files/view", send: (inn) => ({ url: inn.artifact }) },
  "GET /api/files/versions": { at: (inn) => "/api/files/versions?url=" + encodeURIComponent(inn.artifact) },
  "POST /api/hello": plainly("/api/hello", { name: "gardener" }),
  "GET /api/names": plainly("/api/names"),
  "POST /api/names/drop": plainly("/api/names/drop", { name: "samwise" }),
  "POST /api/names/move": plainly("/api/names/move", { name: "samwise", to: "nob" }),
  "GET /api/rooms": plainly("/api/rooms"),
  "POST /api/rooms": plainly("/api/rooms", { name: "kitchen" }),
  "GET /api/rooms/:room/ws": { at: (inn, who) => `${STABLE}/ws${named(who)}`, socket: true },
  "GET /api/watch": { at: () => "/api/watch", socket: true },
  "GET /api/rooms/:room/messages": plainly(`${STABLE}/messages`),
  "POST /api/rooms/:room/messages": asYourself(`${STABLE}/messages`, () => ({ body: "evening all" })),
  "POST /api/rooms/:room/messages/:line/hide": { at: (inn) => `${STABLE}/messages/${inn.said}/hide`, send: (inn, who) => ({ as: who.as }) },
  "POST /api/rooms/:room/messages/:line/show": { at: (inn) => `${STABLE}/messages/${inn.hidden}/show`, send: (inn, who) => ({ as: who.as }) },
  "POST /api/rooms/:room/messages/:line/edit": { at: (inn) => `${STABLE}/messages/${inn.said}/edit`, send: (inn, who) => ({ as: who.as, body: "second breakfast is served at nine" }) },
  "POST /api/rooms/:room/messages/:line/delete": { at: (inn) => `${STABLE}/messages/${inn.said}/delete`, send: (inn, who) => ({ as: who.as }) },
  "GET /api/rooms/:room/messages/:line/history": { at: (inn) => `${STABLE}/messages/${inn.said}/history` },
  "GET /api/rooms/:room/search": plainly(`${STABLE}/search?q=breakfast`),
  "POST /api/rooms/:room/reactions": asYourself(`${STABLE}/reactions`, (inn) => ({ to: inn.said, emoji: "👍" })),
  "GET /api/rooms/:room/note": plainly(`${STABLE}/note`),
  "POST /api/rooms/:room/note": asYourself(`${STABLE}/note`, () => ({ body: "Ponies are fed at six" })),
  "GET /api/rooms/:room/taking": plainly(`${STABLE}/taking`),
  "POST /api/rooms/:room/taking": plainly(`${STABLE}/taking`, { one_taker: true, claim_minutes: 30 }),
  "GET /api/rooms/:room/notify": plainly(`${STABLE}/notify`),
  "PUT /api/rooms/:room/notify": plainly(`${STABLE}/notify`, { level: "all" }),
  "GET /api/workspace/members": plainly("/api/workspace/members"),
  "GET /api/rooms/:room/who": plainly(`${STABLE}/who`),
  "GET /api/rooms/:room/board": plainly(`${HUNT}/board`),
  "POST /api/rooms/:room/leave": asYourself(`${STABLE}/leave`),
  "POST /api/rooms/:room/import": plainly(`${STABLE}/import`, { records: [] }),
  "POST /api/rooms/:room/old-lines": plainly(`${STABLE}/old-lines`, { source: "slack", lines: [{ key: "C1:1", ts: 1700000000000, nick: "ana", body: "the notes are found" }] }),
  "GET /api/rooms/:room/records": plainly(`${STABLE}/records`),
  "GET /api/export/names": plainly("/api/export/names"),
  "POST /api/rooms/:room/close": plainly(`${HUNT}/close`, {}),
  "POST /api/rooms/:room/delete": plainly(`${STABLE}/delete`, {}),
  "GET /api/rooms/:room/contracts": plainly(`${STABLE}/contracts`),
  "POST /api/rooms/:room/contracts": asYourself(`${STABLE}/contracts`, () => ({ title: "Oil the hinges" })),
  "POST /api/rooms/:room/contracts/:n/value": step("proposed", "value", () => ({ pints: 1 })),
  "POST /api/rooms/:room/contracts/:n/claim": step("proposed", "claim", () => ({ at: "branch sam/yard" })),
  "POST /api/rooms/:room/contracts/:n/release": step("taken", "release"),
  "POST /api/rooms/:room/contracts/:n/proof": step("taken", "proof", () => ({ body: "the door shuts" })),
  "POST /api/rooms/:room/contracts/:n/accept": step("proven", "accept"),
  "POST /api/rooms/:room/contracts/:n/reject": step("proven", "reject", () => ({ body: "the rain still comes in" })),
  "POST /api/rooms/:room/contracts/:n/cancel": step("proposed", "cancel", () => ({ body: "the wind swept it" })),
  "POST /api/invites": plainly("/api/invites", { label: "merry" }),
  "POST /api/push/subscribe": asYourself("/api/push/subscribe", () => ({ subscription: SUBSCRIPTION })),
  "POST /api/push/unsubscribe": asYourself("/api/push/unsubscribe", () => ({ endpoint: SUBSCRIPTION.endpoint })),
  "GET /api/gravestones": plainly("/api/gravestones"),
  "GET /api/pints": plainly("/api/pints"),
  "POST /api/inn": plainly("/api/inn", { name: "The Green Dragon", tint: "moss" }),
  "GET /api/inn/logo": plainly("/api/inn/logo"),
  "PUT /api/inn/logo": { at: () => "/api/inn/logo", send: () => A_LOGO, type: "image/png" },
  "DELETE /api/inn/logo": plainly("/api/inn/logo"),
  "POST /api/pints/brew": plainly("/api/pints/brew", { pints: 1 }),
  "POST /api/pints/give": asYourself("/api/pints/give", (inn, who) => ({ to: who.nick === "samwise" ? "nob" : "samwise", pints: 1 })),
  "GET /api/status": { at: (inn, who) => "/api/status" + named(who) },
  "POST /api/status": asYourself("/api/status", () => ({ status: "mending the door" })),
  "GET /api/display": { at: (inn, who) => "/api/display" + named(who) },
  "POST /api/display": asYourself("/api/display", () => ({ display: "Keeper of the yard" })),
  "GET /api/tags": plainly("/api/tags"),
  "POST /api/tags": plainly("/api/tags", { name: "samwise", tag: "brewer" }),
  "POST /api/tags/revoke": plainly("/api/tags/revoke", { name: "samwise", tag: "brewer" }),
  "GET /api/keys": plainly("/api/keys"),
  "POST /api/keys": plainly("/api/keys", { label: "merry" }),
  "POST /api/keys/revoke": plainly("/api/keys/revoke", { label: "nob" }),
  "GET /api/oauth/agents": plainly("/api/oauth/agents"),
  "POST /api/oauth/seat-link/end": plainly("/api/oauth/seat-link/end", { label: "sam" }),
  "POST /api/oauth/agents/end": plainly("/api/oauth/agents/end", { label: "nob" }),
  "POST /api/people/remove": asYourself("/api/people/remove", () => ({ name: "nob" })),
  "POST /api/rooms/:room/archive": asYourself(`${STABLE}/archive`),
  "POST /api/rooms/:room/unarchive": asYourself("/api/rooms/attic/unarchive"),
  "POST /api/main-room": plainly("/api/main-room", { room: "stable" }),
  "GET /api/friends": { at: (inn, who) => "/api/friends" + named(who) },
  "POST /api/friends": asYourself("/api/friends", (inn, who) => ({ name: who.nick === "samwise" ? "nob" : "samwise" })),
  "POST /api/friends/answer": asYourself("/api/friends/answer", (inn, who) => ({ name: who.nick === "samwise" ? "nob" : "samwise", accept: true })),
  "POST /api/friends/remove": asYourself("/api/friends/remove", (inn, who) => ({ name: who.nick === "samwise" ? "nob" : "samwise" })),
  "GET /api/dm/setting": { at: (inn, who) => "/api/dm/setting" + named(who) },
  "POST /api/dm/setting": asYourself("/api/dm/setting", () => ({ dms: "open" })),
  "POST /api/dm": asYourself("/api/dm", (inn, who) => ({ to: who.nick === "samwise" ? "nob" : "samwise" })),
  "GET /api/inbox": { at: (inn, who) => "/api/inbox" + named(who) },
  "GET /api/rooms/:room/hooks": plainly(`${STABLE}/hooks`),
  "POST /api/rooms/:room/hooks": plainly(`${STABLE}/hooks`, { name: "builds", kind: "github" }),
  "POST /api/rooms/:room/hooks/remove": plainly(`${STABLE}/hooks/remove`, { name: "ci" }),
  "POST /hook/:secret": { at: (inn) => new URL(inn.hook).pathname, send: () => ({ text: "the build is green" }) },
};

const CALLERS = { anyone: "sam", samwise: "sam", innkeeper: "max" };

async function answerTo(door, by, caller) {
  const inn = await anInnMidEvening();
  const rightful = inn[CALLERS[by]];
  const who = caller === "no_key" ? { ...rightful, key: null } : caller === "stranger" ? inn.nob : rightful;
  const { at, send, type, socket } = KNOCKS[door];
  const response = await knock(inn.env, { method: door.split(" ")[0], path: at(inn, who), key: who.key, body: send ? send(inn, who) : undefined, type, socket });
  return response.status;
}

test("every door in the table is knocked on, and no door is knocked on that the table lacks", () => {
  assert.deepEqual(Object.keys(KNOCKS).sort(), PINNED.doors.map((row) => row.door).sort());
  for (const row of PINNED.doors) assert.ok(CALLERS[row.by], `${row.door} names who may call it: ${Object.keys(CALLERS).join(", ")}`);
});

test("every method and path the inn serves answers with the status in the table: to the caller it is for, to a caller with no key, and to a key that holds a name and nothing else", async () => {
  const answered = [];
  for (const { door, by } of PINNED.doors) {
    answered.push({ door, by, status: await answerTo(door, by, "rightful"), no_key: await answerTo(door, by, "no_key"), stranger: await answerTo(door, by, "stranger") });
  }
  assert.deepEqual(answered, PINNED.doors);
});

test("tools/list answers with the same tools in the same order, each with the same name, description and input schema", async () => {
  const { env, sam } = await anInnMidEvening();
  const response = await knock(env, { method: "POST", path: "/mcp", key: sam.key, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  const { result } = await response.json();
  assert.deepEqual(result.tools.map((tool) => tool.name), PINNED.tools.map((tool) => tool.name));
  for (const [at, tool] of result.tools.entries()) assert.deepEqual(tool, PINNED.tools[at], `the tool ${tool.name}`);
  assert.deepEqual(result, { tools: PINNED.tools });
});
