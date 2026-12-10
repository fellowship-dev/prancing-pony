import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, worker } from "./inn.mjs";

const ON = { OAUTH: "true" };
const INN = "https://pony.test";
const METADATA = INN + "/.well-known/oauth-protected-resource/mcp";
const INITIALIZE = { jsonrpc: "2.0", id: 7, method: "initialize", params: {} };

const ask = (env, method, path, { key, body, origin, at = INN } = {}) => worker.fetch(new Request(at + path, {
  method,
  headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}), ...(origin ? { origin } : {}) },
  body: body ? JSON.stringify(body) : undefined,
}), env);

test("with OAUTH on, the MCP door asks a caller with no key to sign in and says where the inn describes itself", async () => {
  const answered = await ask(makeEnv(ON), "POST", "/mcp", { body: INITIALIZE });
  assert.equal(answered.status, 401);
  assert.equal(answered.headers.get("www-authenticate"), `Bearer resource_metadata="${METADATA}", scope="inn"`);
  assert.deepEqual(await answered.json(), { jsonrpc: "2.0", id: 7, error: { code: -32001, message: "sign in: add this inn in your app, or send Authorization: Bearer <key>" } });
  assert.match(answered.headers.get("access-control-expose-headers"), /www-authenticate/i, "a page elsewhere may read the header");
});

test("with OAUTH on, a key or token the inn does not know is told it is an invalid token, and a key it knows gets in as before", async () => {
  const env = makeEnv(ON);
  const refused = await ask(env, "POST", "/mcp", { key: "pony_at_" + "ab".repeat(24), body: INITIALIZE });
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("www-authenticate"), `Bearer error="invalid_token", resource_metadata="${METADATA}"`);
  assert.equal((await refused.json()).error.message, "unknown key");

  const innkeeper = await ask(env, "POST", "/mcp", { key: OWNER, body: INITIALIZE });
  assert.equal(innkeeper.status, 200);
  assert.equal(innkeeper.headers.get("www-authenticate"), null);
  const made = await (await ask(env, "POST", "/api/keys", { key: OWNER, body: { label: "sam" } })).json();
  assert.equal((await ask(env, "POST", "/mcp", { key: made.key, body: INITIALIZE })).status, 200, "a key sent as a bearer header works with OAUTH on exactly as with it off");
});

test("with OAUTH on and the door open, the MCP door still asks to sign in, and the HTTP door still seats a guest", async () => {
  const env = makeEnv({ ...ON, OPEN_DOOR: "true" });
  const atMcp = await ask(env, "POST", "/mcp", { body: INITIALIZE });
  assert.equal(atMcp.status, 401);
  assert.match(atMcp.headers.get("www-authenticate"), /^Bearer resource_metadata=/);
  const atHttp = await ask(env, "GET", "/api/rooms");
  assert.equal(atHttp.status, 200);
  assert.equal((await atHttp.json()).guest, true);
});

test("the inn describes its MCP door at both protected-resource addresses, and they agree", async () => {
  const env = makeEnv({ ...ON, INN_NAME: "The Green Dragon" });
  const suffixed = await ask(env, "GET", "/.well-known/oauth-protected-resource/mcp");
  const atTheRoot = await ask(env, "GET", "/.well-known/oauth-protected-resource");
  assert.deepEqual([suffixed.status, atTheRoot.status], [200, 200]);
  const described = await suffixed.json();
  assert.deepEqual(described, await atTheRoot.json());
  assert.deepEqual(described, { resource: INN + "/mcp", authorization_servers: [INN], bearer_methods_supported: ["header"], scopes_supported: ["inn"], resource_name: "The Green Dragon" });
  assert.match(suffixed.headers.get("content-type"), /^application\/json/);
  assert.equal(suffixed.headers.get("access-control-allow-origin"), "*", "a browser-based client may read it");
  assert.equal((await ask(env, "OPTIONS", "/.well-known/oauth-protected-resource/mcp", { origin: "https://elsewhere.example" })).status, 204);
  assert.equal((await (await ask(makeEnv(ON), "GET", "/.well-known/oauth-protected-resource")).json()).resource_name, "The Prancing Pony");
});

test("the inn describes itself as an authorization server: S256 only, public clients, clients by metadata document, iss in its answers, and nothing it does not offer", async () => {
  const answered = await ask(makeEnv(ON), "GET", "/.well-known/oauth-authorization-server");
  assert.equal(answered.status, 200);
  const described = await answered.json();
  assert.deepEqual(described, {
    issuer: INN,
    authorization_endpoint: INN + "/oauth/authorize",
    token_endpoint: INN + "/oauth/token",
    revocation_endpoint: INN + "/oauth/revoke",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: ["inn"],
  });
  assert.equal("registration_endpoint" in described, false);
  assert.equal(JSON.stringify(described).includes("offline_access"), false);
  assert.equal(answered.headers.get("access-control-allow-origin"), "*");
});

test("each host name the inn answers under describes itself by that name", async () => {
  const env = makeEnv(ON);
  const other = "https://inn.example";
  const described = await (await ask(env, "GET", "/.well-known/oauth-protected-resource/mcp", { at: other })).json();
  assert.deepEqual([described.resource, described.authorization_servers], [other + "/mcp", [other]]);
  assert.equal((await ask(env, "POST", "/mcp", { body: INITIALIZE, at: other })).headers.get("www-authenticate"), `Bearer resource_metadata="${other}/.well-known/oauth-protected-resource/mcp", scope="inn"`);
});

test("with OAUTH on, the discovery addresses answer only a GET, and the answers of the HTTP door let a page read the sign-in header", async () => {
  const env = makeEnv(ON);
  assert.equal((await ask(env, "POST", "/.well-known/oauth-authorization-server", { body: {} })).status, 404);
  assert.equal((await ask(env, "GET", "/.well-known/oauth-nothing")).status, 404);
  assert.equal((await ask(env, "GET", "/.well-known/oauth-protected-resource/api")).status, 404);
  for (const [method, path] of [["GET", "/api/info"], ["OPTIONS", "/api/rooms"]]) {
    assert.match((await ask(env, method, path, { origin: "https://elsewhere.example" })).headers.get("access-control-expose-headers"), /www-authenticate/i, `${method} ${path}`);
  }
});
