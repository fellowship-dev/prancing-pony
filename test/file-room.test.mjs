import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

const PICTURE = new Uint8Array([137, 80, 78, 71, 4, 2]);
const OLD_FILE = "ab".repeat(16) + "/old.png";

async function innWithAVault(extra) {
  const env = makeEnv(extra);
  const kept = new Map();
  env.FILES = {
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" });
  const sam = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const pip = (await call("POST", "/api/keys", OWNER, { label: "pip", rooms: ["vault"] })).data.key;
  const leave = async (key, room, name = "map.png") => {
    const sent = await worker.fetch(new Request("https://pony.test/api/files?name=" + name + (room ? "&room=" + encodeURIComponent(room) : ""), { method: "POST", body: PICTURE, headers: { "content-type": "image/png", authorization: "Bearer " + key } }), env);
    return { status: sent.status, ...(await sent.json()) };
  };
  const open = (url, key) => worker.fetch(new Request(url, { headers: key ? { authorization: "Bearer " + key } : {} }), env);
  return { env, call, kept, sam, pip, leave, open };
}

test("a file left in a private room is opened by a key that reads that room, and by no other key and no bare link", async () => {
  const { kept, sam, pip, leave, open } = await innWithAVault();
  const left = await leave(pip, "#vault");
  assert.equal(left.status, 201);
  assert.equal(left.room, "vault", "the answer names the room the file was left in");
  assert.equal([...kept.values()][0].customMetadata.room, "vault", "and the inn keeps it with the file");

  assert.equal((await open(left.url)).status, 401, "logged out, the picture's address is refused");
  assert.equal((await open(left.url, "pony_not-a-key")).status, 401);
  const stranger = await open(left.url, sam);
  assert.equal(stranger.status, 404, "a key that cannot read the vault is told there is no such file");
  assert.deepEqual(await stranger.json(), { error: "no such file" });

  const served = await open(left.url, pip);
  assert.equal(served.status, 200, "a key that reads the vault opens it");
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), PICTURE);
  assert.equal(served.headers.get("cache-control"), "private, no-cache", "no shared cache keeps a copy to hand to someone else, and a browser asks the inn again before showing its own");
  assert.equal(served.headers.get("vary"), "authorization");
  assert.equal(served.headers.get("access-control-allow-origin"), "*", "a page on another address may fetch it with the key");
  assert.equal((await open(left.url, OWNER)).status, 200, "the innkeeper reads every room");
});

test("a file is left in a room its key can read, and nowhere else", async () => {
  const { kept, sam, leave } = await innWithAVault();
  const nowhere = await leave(sam, "");
  assert.equal(nowhere.status, 400, "a file with no room is not kept");
  assert.match(nowhere.error, /name the room/);
  assert.equal((await leave(sam, "vault")).status, 404, "a key that cannot read the vault leaves nothing in it");
  assert.equal((await leave(sam, "no-such-room")).status, 404);
  assert.equal(kept.size, 0);
  assert.equal((await leave(sam, "lobby")).status, 201);
});

test("a public room's file is opened by any key of the inn's, and logged out only where the door is open", async () => {
  const shut = await innWithAVault();
  const left = await shut.leave(shut.sam, "lobby");
  assert.equal((await shut.open(left.url, shut.pip)).status, 200, "another key reads the lobby, so it opens the lobby's file");
  assert.equal((await shut.open(left.url)).status, 401, "an inn with a shut door shows nothing to a caller with no key");

  const ajar = await innWithAVault({ OPEN_DOOR: "true" });
  const inTheLobby = await ajar.leave(ajar.sam, "lobby");
  const inTheVault = await ajar.leave(ajar.pip, "vault");
  assert.equal((await ajar.open(inTheLobby.url)).status, 200, "a guest reads the lobby, so a guest opens its file");
  assert.equal((await ajar.open(inTheVault.url)).status, 404, "and never the vault's");
});

test("a file left before the inn recorded rooms is read like a public room's file", async () => {
  for (const [door, loggedOut] of [[{}, 401], [{ OPEN_DOOR: "true" }, 200]]) {
    const { kept, sam, pip, open } = await innWithAVault(door);
    kept.set(OLD_FILE, { bytes: PICTURE, httpMetadata: { contentType: "image/png" }, customMetadata: { by: "sam" } });
    const old = "https://pony.test/files/" + OLD_FILE;
    assert.equal((await open(old, sam)).status, 200, "the key that left it");
    assert.equal((await open(old, pip)).status, 200, "any other key of the inn's, as for a picture in a public room");
    assert.equal((await open(old)).status, loggedOut, "and a caller with no key only where the door is open");
  }
});

test("a room opened again under a deleted room's name does not inherit that room's files", async () => {
  const { call, pip, leave, open } = await innWithAVault();
  const left = await leave(pip, "vault");
  assert.equal((await open(left.url, pip)).status, 200);
  assert.equal((await call("POST", "/api/rooms/vault/delete", OWNER, {})).status, 200);
  assert.equal((await open(left.url, pip)).status, 404, "the room is gone, and nobody reads it");
  await sleep(5);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" })).status, 201);
  assert.equal((await open(left.url, pip)).status, 404, "the new vault is another room");
  assert.equal((await call("POST", "/api/files/remove", OWNER, { url: left.url })).status, 200, "the innkeeper still removes what the old room left");
});

test("a page on another address is told it may send the key with a file request", async () => {
  const { env } = await innWithAVault();
  const asked = await worker.fetch(new Request("https://pony.test/files/" + OLD_FILE, { method: "OPTIONS" }), env);
  assert.equal(asked.status, 204);
  assert.match(asked.headers.get("access-control-allow-headers"), /authorization/);
});
