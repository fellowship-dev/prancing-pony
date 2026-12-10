import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const RESOURCE = "https://pony.test/mcp";
const CLAUDE = "https://claude.ai/oauth/claude-code-client-metadata";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const secret = (prefix) => prefix + randomBytes(24).toString("hex");

async function innWithGrants() {
  const env = makeEnv({ PINTS: "true" });
  const call = serverOn(env);
  const directory = env.DIRECTORY.get("directory");
  await call("POST", "/api/rooms", OWNER, { name: "stable", visibility: "private" });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const person = async (label) => {
    const key = (await call("POST", "/api/keys", OWNER, { label, rooms: ["stable"] })).data.key;
    return { label, key, ...(await call("POST", "/api/hello", key, { name: label })).data };
  };
  const signIn = (agent, { expiresIn = HOUR } = {}) => {
    const tokens = { access: secret("pony_at_"), refresh: secret("pony_rt_") };
    assert.equal(directory.issueGrantTokens({ label: agent.label, accessHash: sha256(tokens.access), refreshHash: sha256(tokens.refresh), accessExpiresAt: Date.now() + expiresIn, refreshExpiresAt: Date.now() + 30 * DAY }), true);
    return tokens;
  };
  const agentOf = async (label, { under = "", exchanged = true, now } = {}) => {
    const made = await person(label);
    assert.equal(directory.openGrant({ label, clientId: CLAUDE, under, resource: RESOURCE, ...(now ? { now } : {}) }), true, `a grant is opened under the key ${label}`);
    const agent = { ...made, madeWith: made.key };
    return exchanged ? { ...agent, ...signIn(agent) } : agent;
  };
  const atTheMcpDoor = async (key) => (await call("POST", "/mcp", key, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status;
  const keys = async () => (await call("GET", "/api/keys", OWNER)).data.keys;
  return { env, call, directory, max, person, agentOf, signIn, atTheMcpDoor, keys };
}

test("a grant is an ordinary key: its access token opens the door as that key, and the directory says what the token was issued for", async () => {
  const { directory, agentOf, atTheMcpDoor } = await innWithGrants();
  const wren = await agentOf("wren-14");
  assert.equal(await atTheMcpDoor(wren.access), 200);
  assert.deepEqual(directory.checkKey(sha256(wren.access)), { label: "wren-14", rooms: ["stable"], oauth: { resource: RESOURCE } });
  assert.equal(await atTheMcpDoor(wren.madeWith), 401, "the secret the key was made with opens nothing once the key is a grant");
  assert.equal(await atTheMcpDoor(wren.refresh), 401, "a refresh token is no key");
});

test("an ordinary key is answered as before, with no word of a grant", async () => {
  const { directory, person, keys } = await innWithGrants();
  const sam = await person("sam");
  assert.deepEqual(directory.checkKey(sha256(sam.key)), { label: "sam", rooms: ["stable"] });
  assert.deepEqual(Object.keys((await keys())[0]).sort(), ["created_at", "label", "rooms"]);
});

test("an access token past its hour is refused, and the next tokens open the door again while the earlier ones do not", async () => {
  const { agentOf, signIn, atTheMcpDoor } = await innWithGrants();
  const wren = await agentOf("wren-14", { exchanged: false });
  assert.equal(await atTheMcpDoor(wren.madeWith), 401, "before any token is issued nothing opens the door");
  const expired = signIn(wren, { expiresIn: -1 });
  assert.equal(await atTheMcpDoor(expired.access), 401);
  const next = signIn(wren);
  assert.equal(await atTheMcpDoor(next.access), 200);
  assert.equal(await atTheMcpDoor(expired.access), 401, "a refresh leaves the earlier access token dead");
});

test("the innkeeper's list of keys shows which are grants: the app, the person it is under, whether it is signed in", async () => {
  const { directory, person, agentOf, keys, atTheMcpDoor } = await innWithGrants();
  await person("bella");
  const wren = await agentOf("wren-14", { under: "bella" });
  const shown = (await keys()).find((key) => key.label === "wren-14");
  assert.deepEqual(Object.keys(shown.oauth).sort(), ["client", "client_name", "last_refreshed_at", "signed_in", "under"]);
  assert.deepEqual([shown.oauth.client, shown.oauth.under, shown.oauth.signed_in], ["claude.ai", "bella", true]);
  assert.ok(shown.oauth.last_refreshed_at > 0);
  assert.equal("oauth" in (await keys()).find((key) => key.label === "bella"), false);

  assert.equal(directory.endGrantTokens("wren-14"), true, "the app signs out");
  assert.equal(await atTheMcpDoor(wren.access), 401);
  const after = (await keys()).find((key) => key.label === "wren-14");
  assert.equal(after.oauth.signed_in, false, "the key stays, shown as signed out");
  assert.equal(directory.holderOf("wren-14"), "wren-14", "and so does its name");
});

test("revoking a grant's key ends its token, its grant and its name, as for any key", async () => {
  const { call, directory, agentOf, atTheMcpDoor, keys } = await innWithGrants();
  const wren = await agentOf("wren-14");
  assert.deepEqual((await call("POST", "/api/keys/revoke", OWNER, { label: "wren-14" })).data, { revoked: true });
  assert.equal(await atTheMcpDoor(wren.access), 401);
  assert.deepEqual(await keys(), []);
  assert.equal(directory.grantOf("wren-14"), null);
  assert.equal(directory.holderOf("wren-14"), null);
  assert.equal(directory.issueGrantTokens({ label: "wren-14", accessHash: sha256("x"), refreshHash: sha256("y"), accessExpiresAt: Date.now() + HOUR, refreshExpiresAt: Date.now() + DAY }), false, "no tokens are issued for a grant that ended");
});

test("revoking a person's key ends the agents under their wing, and nobody else's", async () => {
  const { call, person, agentOf, atTheMcpDoor, keys } = await innWithGrants();
  await person("bella");
  await person("sam");
  const hers = await agentOf("wren-14", { under: "bella" });
  const his = await agentOf("owl-22", { under: "sam" });
  const invited = await agentOf("pike-31");
  await call("POST", "/api/keys/revoke", OWNER, { label: "bella" });
  assert.deepEqual([await atTheMcpDoor(hers.access), await atTheMcpDoor(his.access), await atTheMcpDoor(invited.access)], [401, 200, 200]);
  assert.deepEqual((await keys()).map((key) => key.label).sort(), ["owl-22", "pike-31", "sam"]);
});

test("removing a person refuses the agents under their wing at once, and their names stay held", async () => {
  const { call, directory, max, person, agentOf, atTheMcpDoor } = await innWithGrants();
  await person("bella");
  const hers = await agentOf("wren-14", { under: "bella" });
  assert.equal(await atTheMcpDoor(hers.access), 200);
  assert.equal((await call("POST", "/api/people/remove", OWNER, { as: max.as, name: "bella" })).status, 200);
  assert.equal(await atTheMcpDoor(hers.access), 401);
  assert.equal(directory.holderOf("wren-14"), "wren-14");
});

test("a grant whose code was never exchanged ends at the next sweep and frees its name; one that was exchanged stays", async () => {
  const { directory, agentOf, atTheMcpDoor, keys } = await innWithGrants();
  const longAgo = Date.now() - 6 * 60 * 1000;
  await agentOf("wren-14", { exchanged: false, now: longAgo });
  await agentOf("pike-31", { exchanged: false });
  const kept = await agentOf("owl-22", { now: longAgo });
  directory.sweepGrants();
  assert.deepEqual((await keys()).map((key) => key.label).sort(), ["owl-22", "pike-31"], "five minutes is how long a code lasts");
  assert.equal(directory.holderOf("wren-14"), null);
  assert.equal(await atTheMcpDoor(kept.access), 200);
});

test("a grant is opened once, and only under a key there is", async () => {
  const { directory, agentOf } = await innWithGrants();
  await agentOf("wren-14");
  assert.equal(directory.openGrant({ label: "wren-14", clientId: CLAUDE, resource: RESOURCE }), false);
  assert.equal(directory.openGrant({ label: "nobody", clientId: CLAUDE, resource: RESOURCE }), false);
});
