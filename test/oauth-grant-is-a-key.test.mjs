import test from "node:test";
import assert from "node:assert/strict";
import { OWNER } from "./inn.mjs";
import { CLAUDE, CLAUDE_CODE, innThatSignsIn, knock, refresh, signedIn } from "./sign-in.mjs";

const rpc = async (inn, key, method, params = {}) => {
  const answered = await knock(inn.env, "POST", "/mcp", { key, body: { jsonrpc: "2.0", id: 1, method, params } });
  return { status: answered.status, data: await answered.json().catch(() => null) };
};
const tool = async (inn, key, name, args = {}) => (await rpc(inn, key, "tools/call", { name, arguments: args })).data.result;
const opens = async (inn, key) => (await rpc(inn, key, "tools/list")).status === 200;

test("an agent that got its name at sign-in is told it at initialize, and hello with no name gives it that name and no other", async () => {
  const inn = await innThatSignsIn();
  const { access_token } = await signedIn(inn, { name: "wren" });
  const { data } = await rpc(inn, access_token, "initialize", { protocolVersion: "2025-06-18" });
  assert.match(data.result.instructions, /Your name at this inn is `wren`/);
  const hello = JSON.parse((await tool(inn, access_token, "hello")).content[0].text);
  assert.equal(hello.nick, "wren");
  const said = await tool(inn, access_token, "say", { room: "stable", as: hello.as, body: "hello from the app" });
  assert.equal(said.isError, undefined, JSON.stringify(said));
  const named = JSON.parse((await tool(inn, access_token, "hello", { name: "wren-two" })).content[0].text);
  assert.equal(named.nick, "wren-two", "it may still ask for another name");
});

test("an ordinary key is told no name at initialize and is proposed one by hello, as before", async () => {
  const inn = await innThatSignsIn();
  const sam = (await inn.call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const { data } = await rpc(inn, sam, "initialize");
  assert.equal(/Your name at this inn/.test(data.result.instructions), false);
  assert.notEqual(JSON.parse((await tool(inn, sam, "hello")).content[0].text).nick, "sam");
});

test("the innkeeper sees the agent in the list of keys, grants it tags and pints as any key, and revoking it ends both its tokens", async () => {
  const inn = await innThatSignsIn({ PINTS: "true" });
  const { access_token, refresh_token } = await signedIn(inn, { name: "wren" });
  const listed = (await inn.keys()).find((key) => key.label === "wren");
  assert.deepEqual([listed.oauth.client, listed.oauth.client_name, listed.oauth.under, listed.oauth.signed_in], ["claude.ai", "Claude", "", true]);
  assert.equal((await inn.call("POST", "/api/tags", OWNER, { name: "wren", tag: "human" })).status < 300, true);
  assert.deepEqual(inn.directory.tagsOf("wren"), ["human"]);
  assert.equal((await inn.call("POST", "/api/keys/revoke", OWNER, { label: "wren" })).status, 200);
  assert.equal(await opens(inn, access_token), false);
  assert.equal((await refresh(inn.env, { refresh_token })).data.error, "invalid_grant");
});

test("an app that signs out ends its tokens and keeps its key and its name, and a token of another app or none at all is answered the same", async () => {
  const inn = await innThatSignsIn();
  const { access_token, refresh_token } = await signedIn(inn, { name: "wren" });
  const revoke = (form) => knock(inn.env, "POST", "/oauth/revoke", { form });
  for (const form of [{ token: "nothing", client_id: CLAUDE }, { token: refresh_token, client_id: CLAUDE_CODE }, {}]) assert.equal((await revoke(form)).status, 200, JSON.stringify(form));
  assert.equal(await opens(inn, access_token), true, "another app's word signs nobody out");
  assert.equal((await revoke({ token: refresh_token, client_id: CLAUDE })).status, 200);
  assert.equal(await opens(inn, access_token), false);
  assert.equal((await refresh(inn.env, { refresh_token })).data.error, "invalid_grant");
  const wren = (await inn.keys()).find((key) => key.label === "wren");
  assert.deepEqual([wren.oauth.signed_in, inn.directory.holderOf("wren")], [false, "wren"]);

  const again = await signedIn(inn, { name: "pike" });
  assert.equal((await revoke({ token: again.access_token, client_id: CLAUDE })).status, 200, "an access token signs out too");
  assert.equal(await opens(inn, again.access_token), false);
});

test("a moderator who removes the agent's name ends it at once", async () => {
  const inn = await innThatSignsIn();
  const { access_token, refresh_token } = await signedIn(inn, { name: "wren" });
  const max = (await inn.call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const removed = await inn.call("POST", "/api/people/remove", OWNER, { as: max.as, name: "wren" });
  assert.ok(removed.status < 300, JSON.stringify(removed));
  assert.equal(await opens(inn, access_token), false);
  assert.equal((await refresh(inn.env, { refresh_token })).data.error, "invalid_grant");
});
