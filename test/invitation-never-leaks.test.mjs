import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, worker } from "./inn.mjs";

const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

function innWithAHunt() {
  const env = makeEnv({ ROOM_INVITES: "true" });
  const raw = async (method, path, key, body) => {
    const response = await worker.fetch(new Request("https://pony.test" + path, {
      method,
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.1", ...(key ? { authorization: "Bearer " + key } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }), env);
    const text = await response.text();
    return { status: response.status, cache: response.headers.get("cache-control"), text, data: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };
  return { raw };
}

test("the answers that carry an invitation or a key are never kept, and nothing the inn says later repeats them", async () => {
  const { raw } = innWithAHunt();
  const sam = (await raw("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  await raw("POST", "/api/hello", sam, { name: "samwise" });
  await raw("POST", "/api/rooms", sam, HUNT);

  const made = await raw("POST", "/api/invites", sam, { room: "hunt", stem: "orc", uses: 3 });
  assert.equal(made.status, 201);
  assert.equal(made.cache, "no-store", "the invitation is not kept by a cache");
  const withPassword = await raw("POST", "/api/invites", OWNER, { rooms: ["hunt"], password: "swordfish" });
  assert.equal(withPassword.cache, "no-store", "nor the innkeeper's");

  const redeemed = await raw("POST", "/api/invites/redeem", null, { code: made.data.code });
  assert.equal(redeemed.status, 201);
  assert.equal(redeemed.cache, "no-store", "the key it gives is not kept either");
  const lasting = await raw("POST", "/api/invites/redeem", null, { code: withPassword.data.code, password: "swordfish" });
  assert.equal(lasting.cache, "no-store");

  const secrets = [made.data.code, withPassword.data.code, "swordfish", redeemed.data.key, lasting.data.key];
  for (const secret of secrets) assert.ok(secret && secret.length > 6, "there is something to look for");

  const orc = redeemed.data;
  await raw("POST", "/api/rooms/hunt/messages", orc.key, { as: orc.as, body: "a boar, by the stream" });
  await raw("POST", "/api/rooms/hunt/messages", sam, { body: "well done" });
  await raw("POST", "/api/status", orc.key, { room: "hunt", text: "hunting" });
  await raw("POST", "/api/rooms/hunt/contracts", sam, { title: "Skin the boar" });

  const answers = [
    ["GET", "/api/rooms/hunt/messages"],
    ["GET", "/api/rooms/hunt/who"],
    ["GET", "/api/rooms/hunt/board"],
    ["GET", "/api/rooms/hunt/note"],
    ["GET", "/api/rooms/hunt/taking"],
    ["GET", "/api/rooms/hunt/search?q=boar"],
    ["GET", "/api/rooms/hunt/contracts"],
    ["GET", "/api/rooms"],
    ["GET", "/api/status?room=hunt"],
    ["GET", "/api/names"],
    ["GET", "/api/keys"],
    ["GET", "/api/tags"],
    ["GET", "/api/gravestones"],
    ["GET", "/api/pints"],
  ];
  for (const asker of [OWNER, sam, orc.key, lasting.data.key]) {
    for (const [method, path] of answers) {
      const answer = await raw(method, path, asker);
      for (const secret of secrets) assert.ok(!answer.text.includes(secret), `${method} ${path} repeats a secret`);
    }
  }
  for (const [method, path] of [["GET", "/api/info"], ["GET", "/api/push/key"]]) {
    const answer = await raw(method, path, null);
    for (const secret of secrets) assert.ok(!answer.text.includes(secret), `${method} ${path} repeats a secret`);
  }
});

test("a refusal does not repeat the code or the key it was given", async () => {
  const { raw } = innWithAHunt();
  const sam = (await raw("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  await raw("POST", "/api/rooms", sam, HUNT);
  const made = (await raw("POST", "/api/invites", sam, { room: "hunt", uses: 1 })).data;
  const first = (await raw("POST", "/api/invites/redeem", null, { code: made.code })).data;

  const spent = await raw("POST", "/api/invites/redeem", null, { code: made.code });
  assert.equal(spent.status, 410);
  assert.ok(!spent.text.includes(made.code), "a spent code is refused without being echoed");
  const badPassword = await raw("POST", "/api/invites/redeem", null, { code: made.code, password: "hunter2hunter2" });
  assert.ok(!badPassword.text.includes("hunter2hunter2"), "a wrong password is not echoed");
  const notACode = await raw("POST", "/api/invites/redeem", null, { code: "pony_" + "ab".repeat(24) });
  assert.equal(notACode.status, 400);
  assert.ok(!notACode.text.includes("ab".repeat(24)));

  const wrongKey = "pony_" + "cd".repeat(24);
  const unknown = await raw("GET", "/api/rooms", wrongKey);
  assert.equal(unknown.status, 401);
  assert.ok(!unknown.text.includes("cd".repeat(24)), "an unknown key is not echoed");
  const outside = await raw("GET", "/api/rooms/lobby/messages", first.key);
  assert.ok(!outside.text.includes(first.key), "a wall around a room key does not name the key");
  const notTheirs = await raw("POST", "/api/invites", first.key, { room: "hunt" });
  assert.equal(notTheirs.status, 403);
  assert.ok(!notTheirs.text.includes(first.key) && !notTheirs.text.includes(made.code));
});
