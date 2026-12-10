import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, worker } from "./inn.mjs";

const DISCOVERY = ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"];
const NOT_ON = [{}, { OAUTH: "" }, { OAUTH: "false" }, { OAUTH: "TRUE" }, { OAUTH: "1" }, { OAUTH: "yes" }, { OAUTH_WING: "true" }];
const SIGN_IN_DOORS = [
  ["GET", "/oauth/authorize?response_type=code&client_id=https%3A%2F%2Fclaude.ai%2Foauth%2Fclient.json&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback&code_challenge_method=S256&code_challenge=" + "a".repeat(43)],
  ["POST", "/oauth/approve", { request: "ab".repeat(32), deny: true }],
  ["POST", "/oauth/token", { grant_type: "refresh_token", refresh_token: "pony_rt_" + "ab".repeat(32) }],
  ["POST", "/oauth/revoke", { token: "pony_rt_" + "ab".repeat(32) }],
];
const INITIALIZE = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };

const ask = (env, method, path, { key, body, origin } = {}) => worker.fetch(new Request("https://pony.test" + path, {
  method,
  headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}), ...(origin ? { origin } : {}) },
  body: body ? JSON.stringify(body) : undefined,
}), env);

for (const settings of NOT_ON) {
  const told = JSON.stringify(settings);

  test(`with ${told} the discovery addresses are not found, as any address the inn does not serve`, async () => {
    const env = makeEnv(settings);
    const nowhere = await ask(env, "GET", "/nowhere");
    for (const path of DISCOVERY) {
      const answered = await ask(env, "GET", path);
      assert.equal(answered.status, 404, path);
      assert.equal(await answered.text(), "not found");
      assert.deepEqual([...answered.headers], [...nowhere.headers], "with the same headers as any other address not found");
      assert.equal((await ask(env, "OPTIONS", path, { origin: "https://elsewhere.example" })).status, 404, "and no preflight is answered there");
    }
  });

  test(`with ${told} the sign-in doors are not found, as any address the inn does not serve`, async () => {
    const env = makeEnv(settings);
    const nowhere = await ask(env, "GET", "/nowhere");
    for (const [method, path, body] of SIGN_IN_DOORS) {
      const answered = await ask(env, method, path, { body, origin: "https://pony.test" });
      assert.equal(answered.status, 404, `${method} ${path}`);
      assert.equal(await answered.text(), "not found");
      assert.deepEqual([...answered.headers], [...nowhere.headers], "with the same headers as any other address not found");
    }
    assert.deepEqual(env.DIRECTORY.get("directory").sql.exec("SELECT hash FROM oauth_requests").toArray(), [], "and nothing was kept of what was asked");
  });

  test(`with ${told} the MCP door answers a caller with no key, and one with a wrong key, with the words and headers it had before`, async () => {
    const env = makeEnv(settings);
    for (const [key, message] of [[null, "send Authorization: Bearer <key>"], ["pony_" + "ab".repeat(24), "unknown key"]]) {
      const answered = await ask(env, "POST", "/mcp", { key, body: INITIALIZE });
      assert.equal(answered.status, 401);
      assert.equal(answered.headers.get("www-authenticate"), null);
      assert.equal(answered.headers.get("access-control-expose-headers"), null);
      assert.equal(await answered.text(), JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32001, message } }));
    }
    const let_in = await ask(env, "POST", "/mcp", { key: OWNER, body: INITIALIZE });
    assert.equal(let_in.status, 200);
    assert.equal(let_in.headers.get("access-control-expose-headers"), null);
  });

  test(`with ${told} and the door open, the MCP door seats a guest as before`, async () => {
    const env = makeEnv({ ...settings, OPEN_DOOR: "true" });
    const answered = await ask(env, "POST", "/mcp", { body: INITIALIZE });
    assert.equal(answered.status, 200);
    assert.equal(answered.headers.get("www-authenticate"), null);
  });

  test(`with ${told} no answer of the HTTP door names a header to expose`, async () => {
    const env = makeEnv(settings);
    for (const [method, path] of [["GET", "/api/info"], ["GET", "/api/rooms"], ["OPTIONS", "/api/rooms"]]) {
      const answered = await ask(env, method, path, { origin: "https://elsewhere.example" });
      assert.equal(answered.headers.get("access-control-expose-headers"), null, `${method} ${path}`);
      assert.equal(answered.headers.get("access-control-allow-origin"), "*", `${method} ${path}`);
    }
  });
}
