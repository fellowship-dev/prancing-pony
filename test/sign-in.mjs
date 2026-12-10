import { createHash, randomBytes } from "node:crypto";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

export const INN = "https://pony.test";
export const MCP = INN + "/mcp";
export const CLAUDE = "https://claude.ai/oauth/mcp-client-metadata";
export const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
export const CLAUDE_CODE = "https://claude.ai/oauth/claude-code-client-metadata";
export const ON_THIS_COMPUTER = "http://localhost:53124/callback";
export const MINUTE = 60 * 1000;

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

const published = new Map();
export const asked = [];
export const publish = (clientId, more = {}) => published.set(clientId, { client_id: clientId, client_name: "Claude", redirect_uris: [CALLBACK], ...more });

globalThis.fetch = async (address) => {
  asked.push(String(address));
  if (!published.has(String(address))) throw new TypeError("fetch failed");
  return new Response(JSON.stringify(published.get(String(address))), { headers: { "content-type": "application/json" } });
};

publish(CLAUDE);
publish(CLAUDE_CODE, { client_name: "Claude Code", redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"] });

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function knock(env, method, path, { key, body, form, origin, at = INN, ip = "203.0.113.1" } = {}) {
  return worker.fetch(new Request(at + path, {
    method,
    headers: {
      "content-type": form ? "application/x-www-form-urlencoded" : "application/json",
      "cf-connecting-ip": ip,
      ...(key ? { authorization: "Bearer " + key } : {}),
      ...(origin ? { origin } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : body ? JSON.stringify(body) : undefined,
  }), env);
}

export const whatAnAppAsks = (more = {}) => ({ response_type: "code", client_id: CLAUDE, redirect_uri: CALLBACK, code_challenge: pkce().challenge, code_challenge_method: "S256", state: "state-of-the-app", resource: MCP, scope: "inn", ...more });

export function addressToSignInAt(asks) {
  const query = new URLSearchParams();
  for (const [field, value] of Object.entries(asks)) for (const one of [value].flat()) if (one != null) query.append(field, one);
  return "/oauth/authorize?" + query;
}

export function whatThePageWasTold(page) {
  const found = page.match(/<script type="application\/json" id="told">([\s\S]*?)<\/script>/);
  return found ? JSON.parse(found[1]) : null;
}

export async function signInPageFor(env, more = {}, options = {}) {
  const answered = await knock(env, "GET", addressToSignInAt(whatAnAppAsks(more)), options);
  const page = await answered.text();
  return { answered, status: answered.status, page, told: answered.status === 302 ? null : whatThePageWasTold(page) };
}

export async function approve(env, body, { origin = INN, ...options } = {}) {
  const answered = await knock(env, "POST", "/oauth/approve", { body, origin, ...options });
  const data = await answered.json().catch(() => null);
  const back = data?.redirect ? new URL(data.redirect) : null;
  return { answered, status: answered.status, data, back, said: data?.error ?? "", code: back?.searchParams.get("code") ?? "" };
}

export async function innThatSignsIn(settings = {}, classes = {}) {
  const env = makeEnv({ OAUTH: "true", ...settings }, classes);
  const call = serverOn(env);
  const directory = env.DIRECTORY.get("directory");
  await call("POST", "/api/rooms", OWNER, { name: "stable", visibility: "private" });
  const invitation = async (more = {}) => (await call("POST", "/api/invites", OWNER, { rooms: ["stable"], ...more })).data;
  const begin = async (more = {}, options = {}) => (await signInPageFor(env, more, options)).told.request;
  const keys = async () => (await call("GET", "/api/keys", OWNER)).data.keys;
  const waiting = () => directory.sql.exec("SELECT hash, tries FROM oauth_requests").toArray();
  const usesLeftOf = (code) => directory.sql.exec("SELECT uses_left FROM invites WHERE hash = ?", sha256(code)).toArray()[0]?.uses_left ?? 0;
  return { env, call, directory, invitation, begin, keys, waiting, usesLeftOf };
}

async function atTheTokenDoor(env, form, options = {}) {
  const answered = await knock(env, "POST", "/oauth/token", { form: Object.fromEntries(Object.entries(form).filter(([, value]) => value != null)), ...options });
  return { answered, status: answered.status, data: await answered.json().catch(() => null) };
}

export const exchange = (env, more, options) => atTheTokenDoor(env, { grant_type: "authorization_code", redirect_uri: CALLBACK, client_id: CLAUDE, resource: MCP, ...more }, options);
export const refresh = (env, more, options) => atTheTokenDoor(env, { grant_type: "refresh_token", client_id: CLAUDE, resource: MCP, ...more }, options);

export async function signedIn(inn, { name, exchanged = true } = {}) {
  const { verifier, challenge } = pkce();
  const request = await inn.begin({ code_challenge: challenge });
  const { code } = await approve(inn.env, { request, invitation: (await inn.invitation()).code, name });
  if (!exchanged) return { code, verifier };
  const { data } = await exchange(inn.env, { code, code_verifier: verifier });
  return { code, verifier, ...data };
}
