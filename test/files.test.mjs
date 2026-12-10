import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

async function innWithACupboard(extra) {
  const env = makeEnv(extra);
  const kept = new Map();
  env.FILES = {
    kept,
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "shire" });
  const send = (key, bytes, { name = "", type = "image/png", headers = {} } = {}) => worker.fetch(new Request("https://pony.test/api/files?room=shire" + (name ? "&name=" + encodeURIComponent(name) : ""), {
    method: "POST", body: bytes, headers: { "content-type": type, ...(key ? { authorization: "Bearer " + key } : {}), ...headers },
  }), env);
  const open = (url, key) => worker.fetch(new Request(url, { headers: key ? { authorization: "Bearer " + key } : {} }), env);
  return { env, call, send, open, kept };
}

test("a key leaves a file and gets a link that serves it back", async () => {
  const { call, send, open, kept } = await innWithACupboard();
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  assert.equal((await call("GET", "/api/rooms", samKey)).data.files, true, "the inn tells a page it keeps files");

  const picture = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const left = await send(samKey, picture, { name: "../../The Shire (1).png" });
  assert.equal(left.status, 201);
  const file = await left.json();
  assert.match(file.url, /^https:\/\/pony\.test\/files\/[0-9a-f]{32}\/The-Shire--1-\.png$/, "the name is made safe and the link cannot be guessed");
  assert.deepEqual([file.name, file.type, file.bytes, file.room], ["The-Shire--1-.png", "image/png", 7, "shire"]);
  assert.equal([...kept.values()][0].customMetadata.by, "sam");

  const served = await open(file.url, samKey);
  assert.equal(served.status, 200);
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), picture);
  assert.equal(served.headers.get("content-type"), "image/png");
  assert.equal(served.headers.get("content-disposition"), 'inline; filename="The-Shire--1-.png"');
  assert.equal(served.headers.get("x-content-type-options"), "nosniff");
  assert.equal(served.headers.get("content-security-policy"), "default-src 'none'; sandbox");

  const page = await (await send(samKey, new TextEncoder().encode("<script>alert(1)</script>"), { name: "hello.html", type: "text/html; charset=utf-8" })).json();
  const asked = await open(page.url, samKey);
  assert.equal(asked.headers.get("content-disposition"), 'attachment; filename="hello.html"', "anything that could run in a browser is handed over as a download, never shown");

  assert.equal((await open("https://pony.test/files/" + "0".repeat(32) + "/nothing.png", samKey)).status, 404);
  assert.equal((await open("https://pony.test/files/not-an-id/a.png", samKey)).status, 404);
});

test("files have a size, a daily allowance, and are not for guests", async () => {
  const { call, send } = await innWithACupboard({ OPEN_DOOR: "true" });
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  assert.equal((await send(null, new Uint8Array([1]))).status, 403, "guests cannot leave files");
  assert.equal((await send("pony_not-a-key", new Uint8Array([1]))).status, 401);
  assert.equal((await send(samKey, new Uint8Array(0))).status, 400);
  assert.equal((await send(samKey, new Uint8Array(10 * 1024 * 1024 + 1))).status, 413);
  const tenMegabytes = new Uint8Array(10 * 1024 * 1024);
  for (let n = 1; n <= 10; n++) assert.equal((await send(samKey, tenMegabytes, { type: "application/zip" })).status, 201);
  assert.equal((await send(samKey, new Uint8Array([1]))).status, 429, "a key may leave 100 MB a day");
  assert.equal((await send(OWNER, new Uint8Array([1]), { type: "not a type" })).status, 201, "the allowance is each key's own");
});

test("an inn without a cupboard keeps no files", async () => {
  const env = makeEnv();
  const call = serverOn(env);
  assert.equal((await call("GET", "/api/rooms", OWNER)).data.files, false);
  assert.equal((await worker.fetch(new Request("https://pony.test/api/files", { method: "POST", body: "x", headers: { authorization: "Bearer " + OWNER } }), env)).status, 404);
  assert.equal((await worker.fetch(new Request("https://pony.test/files/" + "0".repeat(32) + "/a.png", { headers: { authorization: "Bearer " + OWNER } }), env)).status, 404);
});

test("a file is removed by the key that left it or by the innkeeper, and by nobody else", async () => {
  const { call, send, open, kept } = await innWithACupboard({ OPEN_DOOR: "true" });
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const pipKey = (await call("POST", "/api/keys", OWNER, { label: "pip" })).data.key;
  const leave = async (key) => (await (await send(key, new Uint8Array([1, 2, 3]), { name: "note.png" })).json()).url;
  const mine = await leave(samKey);
  const another = await leave(samKey);

  assert.equal((await call("POST", "/api/files/remove", pipKey, { url: mine })).status, 403, "another key");
  assert.equal((await call("POST", "/api/files/remove", null, { url: mine })).status, 403, "a guest");
  assert.equal((await call("POST", "/api/files/remove", samKey, { url: "https://pony.test/files/" + "0".repeat(32) + "/note.png" })).status, 404);
  assert.equal((await call("POST", "/api/files/remove", samKey, { url: "not a link" })).status, 404);
  assert.equal(kept.size, 2);

  assert.equal((await call("POST", "/api/files/remove", samKey, { url: mine })).status, 200);
  assert.equal((await open(mine, samKey)).status, 404, "a removed file is gone from its link");
  assert.equal((await call("POST", "/api/files/remove", samKey, { url: mine })).status, 404);
  assert.deepEqual((await call("POST", "/api/files/remove", OWNER, { url: new URL(another).pathname })).data, { removed: new URL(another).pathname }, "the innkeeper removes anyone's, by link or by path");
  assert.equal(kept.size, 0);
});
