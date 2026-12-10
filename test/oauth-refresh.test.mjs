import test from "node:test";
import assert from "node:assert/strict";
import { CLAUDE_CODE, MINUTE, innThatSignsIn, knock, refresh, signedIn } from "./sign-in.mjs";

const DAY = 24 * 60 * MINUTE;
const opens = async (inn, key) => (await knock(inn.env, "POST", "/mcp", { key, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status === 200;

test("a refresh gives a new access token and a new refresh token, and the access token before it opens nothing", async () => {
  const inn = await innThatSignsIn();
  const first = await signedIn(inn, { name: "wren" });
  const { status, answered, data } = await refresh(inn.env, { refresh_token: first.refresh_token });
  assert.equal(status, 200);
  assert.equal(answered.headers.get("cache-control"), "no-store");
  assert.notEqual(data.refresh_token, first.refresh_token);
  assert.deepEqual([data.token_type, data.expires_in, data.scope], ["Bearer", 3600, "inn"]);
  assert.equal(await opens(inn, data.access_token), true);
  assert.equal(await opens(inn, first.access_token), false);
});

test("the refresh token before the newest still works until the newest has been used once, and any older one is refused", async () => {
  const inn = await innThatSignsIn();
  const first = await signedIn(inn, { name: "wren" });
  const second = (await refresh(inn.env, { refresh_token: first.refresh_token })).data;
  const lost = (await refresh(inn.env, { refresh_token: first.refresh_token })).data;
  assert.ok(lost.access_token, "the answer to the second was lost, so the first is taken again");
  assert.equal((await refresh(inn.env, { refresh_token: second.refresh_token })).data.error, "invalid_grant", "the one that was lost is no longer the newest");
  const third = (await refresh(inn.env, { refresh_token: lost.refresh_token })).data;
  assert.ok(third.access_token);
  assert.equal((await refresh(inn.env, { refresh_token: first.refresh_token })).data.error, "invalid_grant", "once the newest is used, the first is over");
  assert.ok((await refresh(inn.env, { refresh_token: lost.refresh_token })).data.access_token, "the one just before the newest still works");
});

test("a refresh is refused for another app, another door, an unknown token, and a token idle past 30 days", async () => {
  const inn = await innThatSignsIn();
  const { refresh_token } = await signedIn(inn, { name: "wren" });
  for (const [more, error] of [[{ client_id: CLAUDE_CODE }, "invalid_client"], [{ resource: "https://other.example/mcp" }, "invalid_target"], [{ refresh_token: "pony_rt_" + "ab".repeat(32) }, "invalid_grant"], [{ refresh_token: null }, "invalid_request"]]) {
    const refused = await refresh(inn.env, { refresh_token, ...more });
    assert.deepEqual([refused.status, refused.data.error], [400, error], JSON.stringify(more));
  }
  assert.equal((await refresh(inn.env, { refresh_token })).status, 200, "and the right one still works");
  const later = await signedIn(inn, { name: "pike" });
  inn.directory.sql.exec("UPDATE oauth_grants SET refresh_expires_at = ? WHERE label = 'pike'", Date.now() - 1);
  assert.equal((await refresh(inn.env, { refresh_token: later.refresh_token })).data.error, "invalid_grant");
});

test("each refresh gives the refresh token 30 more days", async () => {
  const inn = await innThatSignsIn();
  const { refresh_token } = await signedIn(inn, { name: "wren" });
  inn.directory.sql.exec("UPDATE oauth_grants SET refresh_expires_at = ? WHERE label = 'wren'", Date.now() + DAY);
  await refresh(inn.env, { refresh_token });
  const grant = inn.directory.grantOf("wren");
  assert.ok(grant.refresh_expires_at > Date.now() + 29 * DAY && grant.refresh_expires_at <= Date.now() + 30 * DAY);
});

test("an access token past its hour is asked to sign in again with invalid_token, and a refresh lets the agent back in", async () => {
  const inn = await innThatSignsIn();
  const { access_token, refresh_token } = await signedIn(inn, { name: "wren" });
  inn.directory.sql.exec("UPDATE oauth_grants SET access_expires_at = ? WHERE label = 'wren'", Date.now() - 1);
  const refused = await knock(inn.env, "POST", "/mcp", { key: access_token, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get("www-authenticate"), /^Bearer error="invalid_token", resource_metadata=/);
  assert.equal(await opens(inn, (await refresh(inn.env, { refresh_token })).data.access_token), true);
});
