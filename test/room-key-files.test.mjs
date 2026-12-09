import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

const BOUNDED = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

async function huntWithACupboard() {
  const env = makeEnv({ ROOM_INVITES: "true" });
  const kept = new Map();
  env.FILES = {
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
  const call = serverOn(env);
  const sam = { key: (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key };
  await call("POST", "/api/hello", sam.key, { name: "samwise" });
  await call("POST", "/api/rooms", sam.key, { name: "hunt", ...BOUNDED });
  await call("POST", "/api/rooms", sam.key, { name: "raid", ...BOUNDED });
  const invited = async (room) => {
    const code = (await call("POST", "/api/invites", sam.key, { room, stem: room })).data.code;
    return (await call("POST", "/api/invites/redeem", null, { code })).data;
  };
  const leave = async (key, bytes, name = "boar.png") => {
    const sent = await worker.fetch(new Request("https://pony.test/api/files?name=" + name, { method: "POST", body: bytes, headers: { "content-type": "image/png", authorization: "Bearer " + key } }), env);
    return { status: sent.status, file: await sent.json() };
  };
  const remove = (key, url) => call("POST", "/api/files/remove", key, { url });
  const fetched = (url) => worker.fetch(new Request(url), env);
  return { env, call, sam, kept, hunter: await invited("hunt"), raider: await invited("raid"), leave, remove, fetched };
}

test("a room key leaves a file and removes its own, and no other key's", async () => {
  const { call, sam, hunter, raider, leave, remove, kept } = await huntWithACupboard();
  const mine = await leave(hunter.key, new Uint8Array([1, 2, 3]));
  assert.equal(mine.status, 201, "a room key may leave a file");

  const samsFile = await leave(sam.key, new Uint8Array([4, 5, 6]), "sams.png");
  const raidersFile = await leave(raider.key, new Uint8Array([7, 8, 9]), "raiders.png");
  for (const [whose, file] of [["a key of the inn's", samsFile], ["a key of another room's", raidersFile]]) {
    const refused = await remove(hunter.key, file.file.url);
    assert.equal(refused.status, 403, `${whose} file is not the hunt key's to remove`);
    assert.equal(refused.data.error, "only the key that left a file, or the innkeeper, removes it");
  }
  assert.equal(kept.size, 3, "nothing was removed by the refusals");

  assert.equal((await remove(hunter.key, mine.file.url)).status, 200, "its own file goes");
  assert.equal(kept.size, 2);
  assert.equal((await remove(hunter.key, mine.file.url)).status, 404, "and it is gone");
  assert.equal((await call("GET", "/api/rooms", hunter.key)).status, 200, "the key stands after all that");
});

test("a file left by a room key is still served when its room has closed, and the key that left it is over", async () => {
  const { call, sam, hunter, leave, remove, fetched } = await huntWithACupboard();
  const picture = new Uint8Array([137, 80, 78, 71, 9]);
  const left = await leave(hunter.key, picture);
  assert.equal(left.status, 201);
  assert.equal((await fetched(left.file.url)).status, 200);

  assert.equal((await call("POST", "/api/rooms/hunt/close", sam.key, {})).status, 200, "whoever opened the room closes it");
  assert.equal((await leave(hunter.key, picture, "late.png")).status, 401, "the key ended with the room: it leaves no more files");
  assert.equal((await remove(hunter.key, left.file.url)).status, 401, "and removes none");

  const after = await fetched(left.file.url);
  assert.equal(after.status, 200, "the file stays readable after its room has closed");
  assert.deepEqual(new Uint8Array(await after.arrayBuffer()), picture);

  assert.equal((await remove(OWNER, left.file.url)).status, 200, "the innkeeper still removes it");
  assert.equal((await fetched(left.file.url)).status, 404);
});

test("a file is opened by its link alone, with no key, and a guessed link opens nothing", async () => {
  const { hunter, leave, fetched } = await huntWithACupboard();
  const inTheHunt = await leave(hunter.key, new Uint8Array([1]));
  assert.equal((await fetched(inTheHunt.file.url)).status, 200, "the unguessable link is what opens a file; the inn records no room for it");
  const guessed = inTheHunt.file.url.replace(/\/[0-9a-f]{32}\//, "/" + "0".repeat(32) + "/");
  assert.equal((await fetched(guessed)).status, 404);
});
