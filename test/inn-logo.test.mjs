import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

const OWNER_ONLY = "owner only";
const NO_FILES = "this inn keeps no files";
const NO_LOGO = "this inn has no logo";
const PAUSED = "this inn is paused: it can be read, and nothing can be said or changed until its host resumes it";
const LOGO_ASKED = "send the logo as the body of the request: a PNG, JPEG or WebP image, with content-type image/png, image/jpeg or image/webp to match its bytes";
const MEGABYTE = 1024 * 1024;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const pngOf = (bytes) => {
  const whole = new Uint8Array(bytes);
  whole.set(PNG);
  return whole;
};

function aBucket() {
  const kept = new Map();
  return {
    kept,
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata } : null),
    delete: async (key) => { kept.delete(key); },
  };
}

async function anInn(settings = {}, { files = true } = {}) {
  const env = makeEnv(settings);
  if (files) env.FILES = aBucket();
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, ...me };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const answered = async (response) => ({ status: response.status, data: await response.json().catch(() => null) });
  const put = async (who, bytes, type = "image/png") => answered(await worker.fetch(new Request("https://pony.test/api/inn/logo", {
    method: "PUT", body: bytes, headers: { "content-type": type, ...(who.key ? { authorization: "Bearer " + who.key } : {}) },
  }), env));
  const clear = async (who) => answered(await worker.fetch(new Request("https://pony.test/api/inn/logo", {
    method: "DELETE", headers: who.key ? { authorization: "Bearer " + who.key } : {},
  }), env));
  const open = (address = "https://pony.test/api/inn/logo", headers = {}) => worker.fetch(new Request(address, { headers }), env);
  const logo = async () => (await call("GET", "/api/info")).data.logo;
  return { env, call, max, nob, sam, put, clear, open, logo };
}

test("the innkeeper puts a PNG as the inn's logo: the answer and GET /api/info give its versioned address, and anyone with no key is served the same bytes, safely", async () => {
  const { max, put, open, logo } = await anInn();
  assert.equal(await logo(), null, "an inn with no logo says null");
  const set = await put(max, PNG);
  assert.equal(set.status, 200);
  assert.match(set.data.logo, /^https:\/\/pony\.test\/api\/inn\/logo\?v=[0-9a-f]{12}$/);
  assert.deepEqual(Object.keys(set.data), ["logo"]);
  assert.equal(await logo(), set.data.logo, "GET /api/info carries the same address");

  const served = await open(set.data.logo);
  assert.equal(served.status, 200);
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), PNG);
  assert.equal(served.headers.get("content-type"), "image/png");
  assert.equal(served.headers.get("x-content-type-options"), "nosniff");
  assert.equal(served.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(served.headers.get("cache-control"), "public, max-age=31536000, immutable", "the versioned address is kept for good: a new logo has a new address");
  const version = new URL(set.data.logo).searchParams.get("v");
  assert.equal(served.headers.get("etag"), `"${version}"`);

  const plain = await open();
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get("cache-control"), "public, no-cache", "the plain address may be kept, and is asked again before it is shown");
  const unchanged = await open("https://pony.test/api/inn/logo", { "if-none-match": `"${version}"` });
  assert.equal(unchanged.status, 304, "asked again with the version it holds, a browser is told it is unchanged");
});

test("a new logo has a new address, and JPEG and WebP are taken as well as PNG", async () => {
  const { max, put, open, logo } = await anInn();
  const first = (await put(max, PNG)).data.logo;
  for (const [bytes, type] of [[JPEG, "image/jpeg"], [WEBP, "image/webp"]]) {
    const set = await put(max, bytes, type);
    assert.equal(set.status, 200, type);
    assert.notEqual(set.data.logo, first, `${type}: a changed logo changes its address`);
    assert.equal(await logo(), set.data.logo);
    const served = await open(set.data.logo);
    assert.equal(served.headers.get("content-type"), type);
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), bytes);
  }
  const stale = await open(first);
  assert.equal(stale.headers.get("cache-control"), "public, no-cache", "an old version's address serves the logo in force and is not kept for good");
  assert.deepEqual(new Uint8Array(await stale.arrayBuffer()), WEBP);
});

test("only the innkeeper's token sets or clears the logo: a moderator, a key with no tag and a guest are refused with 403, and the logo stays", async () => {
  const { max, nob, sam, put, clear, logo } = await anInn({ OPEN_DOOR: "true" });
  const kept = (await put(max, PNG)).data.logo;
  for (const [who, what] of [[nob, "a moderator"], [sam, "a key with no tag"], [{ key: null }, "a guest"]]) {
    assert.deepEqual(await put(who, JPEG, "image/jpeg"), { status: 403, data: { error: OWNER_ONLY } }, `${what} sets no logo`);
    assert.deepEqual(await clear(who), { status: 403, data: { error: OWNER_ONLY } }, `${what} clears no logo`);
  }
  assert.equal(await logo(), kept);
});

test("with no key at a private inn setting and clearing answer 401, and the logo is still served", async () => {
  const { max, put, clear, open } = await anInn();
  await put(max, PNG);
  assert.equal((await put({ key: null }, JPEG, "image/jpeg")).status, 401);
  assert.equal((await clear({ key: null })).status, 401);
  assert.equal((await open()).status, 200);
});

test("an SVG, another type, bytes that are not the type they are sent as and an empty body are refused with 400, and the logo in force stays", async () => {
  const { max, put, logo } = await anInn();
  const kept = (await put(max, PNG)).data.logo;
  const refused = async (bytes, type, what) => assert.deepEqual(await put(max, bytes, type), { status: 400, data: { error: LOGO_ASKED } }, what);
  await refused(SVG, "image/svg+xml", "an SVG, which can carry script");
  await refused(SVG, "image/png", "an SVG sent as a PNG");
  await refused(JPEG, "image/png", "a JPEG sent as a PNG");
  await refused(PNG, "image/webp", "a PNG sent as a WebP");
  await refused(new Uint8Array([0x52, 0x49, 0x46, 0x46, 24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]), "image/webp", "a RIFF file that is not a WebP");
  await refused(PNG, "image/gif", "a type a logo is not");
  await refused(PNG, "application/octet-stream", "bytes with no image type");
  await refused(new Uint8Array(0), "image/png", "an empty body");
  assert.equal(await logo(), kept);
});

test("a logo is at most 1 MB: one byte more is refused with 413", async () => {
  const { max, put, logo } = await anInn();
  assert.deepEqual(await put(max, pngOf(MEGABYTE + 1)), { status: 413, data: { error: "a logo is at most 1 MB" } });
  assert.equal(await logo(), null);
  assert.equal((await put(max, pngOf(MEGABYTE))).status, 200, "exactly 1 MB is taken");
});

test("the innkeeper clears the logo with DELETE: the answer and GET /api/info say null, and the address answers 404", async () => {
  const { max, put, clear, open, logo } = await anInn();
  const was = (await put(max, PNG)).data.logo;
  assert.deepEqual(await clear(max), { status: 200, data: { logo: null } });
  assert.equal(await logo(), null);
  for (const address of [was, "https://pony.test/api/inn/logo"]) {
    const gone = await open(address);
    assert.deepEqual([gone.status, (await gone.json()).error], [404, NO_LOGO]);
  }
  assert.deepEqual(await clear(max), { status: 200, data: { logo: null } }, "clearing an inn with no logo changes nothing");
});

test("an inn with no FILES bucket keeps no logo: setting, clearing and the address answer 404, and GET /api/info says null", async () => {
  const { max, put, clear, open, logo } = await anInn({}, { files: false });
  assert.deepEqual(await put(max, PNG), { status: 404, data: { error: NO_FILES } });
  assert.deepEqual(await clear(max), { status: 404, data: { error: NO_FILES } });
  const asked = await open();
  assert.deepEqual([asked.status, (await asked.json()).error], [404, NO_FILES]);
  assert.equal(await logo(), null);
});

test("a paused inn shuts the logo's writing doors to every key but the innkeeper's, and still serves it", async () => {
  const { max, nob, put, clear, open, call } = await anInn();
  await call("POST", "/api/inn", OWNER, { paused: true });
  assert.deepEqual(await put(nob, PNG), { status: 402, data: { error: PAUSED } });
  assert.deepEqual(await clear(nob), { status: 402, data: { error: PAUSED } });
  assert.equal((await put(max, PNG)).status, 200, "the innkeeper's token still sets it");
  assert.equal((await open()).status, 200, "and anyone is served it");
});
