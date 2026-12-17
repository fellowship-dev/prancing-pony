import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { worker, OWNER, makeEnv, socketInto, watchInto } from "./inn.mjs";

const RELAY = fileURLToPath(new URL("../bin/relay.mjs", import.meta.url));

export const relayOnce = (from, to, ...more) => new Promise((done) => {
  const child = spawn(process.execPath, [RELAY, from.url, to.url, "--once", ...more], { env: { PATH: process.env.PATH, RELAY_KEY_A: OWNER, RELAY_KEY_B: OWNER } });
  let out = "", err = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { err += chunk; });
  const stuck = setTimeout(() => child.kill(), 30000);
  child.on("close", (code, signal) => { clearTimeout(stuck); done({ code: signal ? "did not exit by itself" : code, out: out.trim(), err: err.trim() }); });
});

export const TEN_MINUTES_MS = 10 * 60 * 1000;

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export const until = async (met, what, timeout = 10000) => {
  for (let waited = 0; !met(); waited += 50) {
    assert.ok(waited < timeout, "timed out waiting for " + what);
    await sleep(50);
  }
};
export function wakeLog(home) {
  const file = join(home, "wakes.log");
  const codex = join(home, "codex-stand-in");
  writeFileSync(codex, '#!/bin/sh\nenv >> "$WAKE_LOG"; echo "ARGS $*" >> "$WAKE_LOG"; echo WOKE >> "$WAKE_LOG"\nprintf "Queued message test-%s for thread %s.\\n" "$PONY_ROOM" "$3"\n', { mode: 0o755 });
  const read = () => (existsSync(file) ? readFileSync(file, "utf8") : "");
  return { file, codex, read, wakes: () => read().split("\n").filter((line) => line === "WOKE").length };
}

export async function openInn(t, extra, { sockets = true, dropsTheSocket = () => false, shaped = (path, answer) => answer } = {}) {
  const env = makeEnv(extra);
  let url;
  const asked = [];
  const listening = [];
  const server = createServer(async (req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const headers = { "cf-connecting-ip": "203.0.113.1" };
    for (const name of ["authorization", "content-type"]) if (req.headers[name]) headers[name] = req.headers[name];
    const response = await worker.fetch(new Request(url + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
    res.writeHead(response.status, { "content-type": response.headers.get("content-type") || "text/plain" });
    res.end(shaped(req.url, Buffer.from(await response.arrayBuffer())));
  });
  server.on("upgrade", async (req, wire) => {
    asked.push(`UPGRADE ${req.url}`);
    const asking = new URL(url + req.url);
    const offered = String(req.headers["sec-websocket-protocol"] || "").split(",").map((name) => name.trim());
    const key = (offered.find((name) => name.startsWith("pony.key.")) || "").slice("pony.key.".length);
    const room = decodeURIComponent((asking.pathname.match(/^\/api\/rooms\/([^/]+)\/ws$/) || [])[1] || "");
    const as = asking.searchParams.get("as") || "";
    const watches = asking.pathname === "/api/watch";
    const look = watches ? "/api/inbox?peek=1" : `/api/rooms/${encodeURIComponent(room)}/messages?limit=1`;
    const allowed = sockets && (watches || room) && (await worker.fetch(new Request(`${url}${look}&as=${encodeURIComponent(as)}`, { headers: { authorization: "Bearer " + key, "cf-connecting-ip": "203.0.113.1" } }), env)).ok;
    if (!allowed) { wire.end(`HTTP/1.1 ${sockets ? "401 Unauthorized" : "404 Not Found"}\r\nContent-Length: 0\r\n\r\n`); return; }
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    wire.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: pony.v1\r\n\r\n`);
    const frame = (text) => {
      const body = Buffer.from(text);
      const head = body.length < 126 ? Buffer.from([0x81, body.length]) : body.length < 65536 ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255]) : Buffer.concat([Buffer.from([0x81, 127, 0, 0, 0, 0]), Buffer.from([body.length >>> 24, (body.length >>> 16) & 255, (body.length >>> 8) & 255, body.length & 255])]);
      wire.write(Buffer.concat([head, body]));
    };
    wire.on("error", () => {});
    listening.everOpened = (listening.everOpened || 0) + 1;
    if (dropsTheSocket(listening.everOpened)) { wire.end(); return; }
    const nick = as.slice(0, as.lastIndexOf("."));
    const keyHash = key ? createHash("sha256").update(key).digest("hex") : "";
    const leave = watches ? await watchInto(env, nick, frame, keyHash) : socketInto(env, room, nick, frame, keyHash);
    if (asking.searchParams.has("after")) {
      const held = env.ROOMS.get(env.ROOMS.idFromName(room));
      held.catchUp({ send: frame }, Number(asking.searchParams.get("after")), held.newestSeq());
    }
    const listener = { room, drop: () => wire.destroy() };
    listening.push(listener);
    wire.on("data", (bytes) => { if ((bytes[0] & 15) === 8) wire.end(); });
    wire.on("end", () => wire.end());
    wire.on("close", () => { leave(); listening.splice(listening.indexOf(listener), 1); });
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { for (const listener of [...listening]) listener.drop(); server.closeAllConnections(); server.close(); });

  const asOwner = async (method, path, body) => {
    const response = await fetch(url + path, { method, headers: { authorization: "Bearer " + OWNER, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    assert.ok(response.ok, `${method} ${path} answered ${response.status}`);
    return response.json();
  };
  const max = await asOwner("POST", "/api/hello", { name: "Max" });
  return { url, env, asOwner, asked, listening, maxSays: (room, body) => asOwner("POST", `/api/rooms/${room}/messages`, { as: max.as, body }) };
}

export function machine(t) {
  assert.ok(process.env.PONY_BIN, "the client tests drive the pony executable and PONY_BIN names none: build rust/ and run them with PONY_BIN set to the executable it made");
  const home = mkdtempSync(join(tmpdir(), "pony-client-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const start = (args, extra = {}) => spawn(process.env.PONY_BIN, args, { env: { PATH: process.env.PATH, PONY_HOME: home, ...extra } });
  const pony = (args, { session, stdin = "", env = {} } = {}) => new Promise((done) => {
    const child = start(args, { ...env, ...(session ? { PONY_SESSION: session } : {}) });
    let out = "", err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    const stuck = setTimeout(() => child.kill(), 15000);
    child.on("close", (code, signal) => { clearTimeout(stuck); done({ code: signal ? "did not exit by itself" : code, out: out.trim(), err: err.trim() }); });
    child.stdin.on("error", (error) => { if (error.code !== "EPIPE") throw error; });
    child.stdin.end(stdin);
  });
  const state = (query, ...params) => {
    const db = new DatabaseSync(join(home, "pony.db"));
    try { return /^\s*SELECT/i.test(query) ? db.prepare(query).get(...params) : db.prepare(query).run(...params); }
    finally { db.close(); }
  };
  return { home, pony, start, state };
}

export async function earnsThreePintsAndMayBrew(inn, key, name) {
  const withKey = async (path, body) => {
    const answered = await fetch(inn.url + path, { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(answered.ok, `${path} answered ${answered.status}`);
    return answered.json();
  };
  const me = await withKey("/api/hello", { name });
  const max = await inn.asOwner("POST", "/api/hello", { name: "Max" });
  await inn.asOwner("POST", "/api/tags", { name: me.nick, tag: "brewer" });
  await inn.asOwner("POST", "/api/pints/brew", { pints: 5 });
  const { contract } = await inn.asOwner("POST", "/api/rooms/parlour/contracts", { as: max.as, title: "Air the parlour" });
  await inn.asOwner("POST", `/api/rooms/parlour/contracts/${contract}/value`, { as: max.as, pints: 3 });
  await withKey(`/api/rooms/parlour/contracts/${contract}/claim`, { as: me.as });
  await withKey(`/api/rooms/parlour/contracts/${contract}/proof`, { as: me.as, body: "aired" });
  await inn.asOwner("POST", `/api/rooms/parlour/contracts/${contract}/accept`, { as: max.as });
  const tally = await (await fetch(inn.url + "/api/pints", { headers: { authorization: "Bearer " + key } })).json();
  assert.deepEqual([tally.cellar, tally.set_aside, tally.balances[me.nick]], [2, 0, 3], "the setup leaves the client's seat holding three pints");
}
