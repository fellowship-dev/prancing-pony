import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { worker, OWNER, makeEnv, socketInto } from "./inn.mjs";

// The loop guard on wakes: pony on --wake --chain N. Helpers are kept in this
// file so the test stands alone; they follow the other client tests.
const NODE_CLIENT = [process.execPath, fileURLToPath(new URL("../bin/pony.mjs", import.meta.url))];
const PONY = process.env.PONY_BIN ? [process.env.PONY_BIN] : NODE_CLIENT;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (met, what) => {
  for (let waited = 0; !met(); waited += 50) {
    assert.ok(waited < 10000, "timed out waiting for " + what);
    await sleep(50);
  }
};

function wakeLog(home) {
  const file = join(home, "wakes.log");
  const codex = join(home, "codex-stand-in");
  writeFileSync(codex, '#!/bin/sh\necho WOKE >> "$WAKE_LOG"\n', { mode: 0o755 });
  const wakes = () => (existsSync(file) ? readFileSync(file, "utf8") : "").split("\n").filter((line) => line === "WOKE").length;
  return { file, codex, wakes };
}

async function openInn(t) {
  const env = makeEnv();
  let url;
  const listening = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const headers = { "cf-connecting-ip": "203.0.113.1" };
    for (const name of ["authorization", "content-type"]) if (req.headers[name]) headers[name] = req.headers[name];
    const response = await worker.fetch(new Request(url + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
    res.writeHead(response.status, { "content-type": response.headers.get("content-type") || "text/plain" });
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  server.on("upgrade", async (req, wire) => {
    const asking = new URL(url + req.url);
    const offered = String(req.headers["sec-websocket-protocol"] || "").split(",").map((name) => name.trim());
    const key = (offered.find((name) => name.startsWith("pony.key.")) || "").slice("pony.key.".length);
    const room = decodeURIComponent((asking.pathname.match(/^\/api\/rooms\/([^/]+)\/ws$/) || [])[1] || "");
    const as = asking.searchParams.get("as") || "";
    const allowed = room && (await worker.fetch(new Request(`${url}/api/rooms/${encodeURIComponent(room)}/messages?limit=1&as=${encodeURIComponent(as)}`, { headers: { authorization: "Bearer " + key, "cf-connecting-ip": "203.0.113.1" } }), env)).ok;
    if (!allowed) { wire.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n"); return; }
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    wire.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: pony.v1\r\n\r\n`);
    const frame = (text) => {
      const body = Buffer.from(text);
      const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
      wire.write(Buffer.concat([head, body]));
    };
    const leave = socketInto(env, room, as.slice(0, as.lastIndexOf(".")), frame, key ? createHash("sha256").update(key).digest("hex") : "");
    const listener = { drop: () => wire.destroy() };
    listening.push(listener);
    wire.on("data", (bytes) => { if ((bytes[0] & 15) === 8) wire.end(); });
    wire.on("error", () => {});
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
  // Someone with a key and a name of their own, who can speak in a room.
  const speaker = async (name, { human = false } = {}) => {
    const { key } = await asOwner("POST", "/api/keys", { label: name });
    const headers = { authorization: "Bearer " + key, "content-type": "application/json" };
    const seat = await (await fetch(url + "/api/hello", { method: "POST", headers, body: JSON.stringify({ name }) })).json();
    if (human) await asOwner("POST", "/api/tags", { name, tag: "human" });
    return async (room, body) => {
      const said = await fetch(`${url}/api/rooms/${room}/messages`, { method: "POST", headers, body: JSON.stringify({ as: seat.as, body }) });
      assert.ok(said.ok, `${name} could not speak: ${said.status}`);
    };
  };
  return { url, asOwner, speaker };
}

function machine(t) {
  const home = mkdtempSync(join(tmpdir(), "pony-client-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const start = (args, extra = {}) => spawn(PONY[0], [...PONY.slice(1), ...args], { env: { PATH: process.env.PATH, PONY_HOME: home, ...extra } });
  const pony = (args, { session, stdin = "" } = {}) => new Promise((done) => {
    const child = start(args, session ? { PONY_SESSION: session } : {});
    let out = "", err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    const stuck = setTimeout(() => child.kill(), 15000);
    child.on("close", (code, signal) => { clearTimeout(stuck); done({ code: signal ? "did not exit by itself" : code, out: out.trim(), err: err.trim() }); });
    child.stdin.on("error", (error) => { if (error.code !== "EPIPE") throw error; });
    child.stdin.end(stdin);
  });
  return { home, pony, start };
}

async function seatInRoom(t, wakeArgs) {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const orcA = await inn.speaker("orc-a");
  const orcB = await inn.speaker("orc-b");
  const dana = await inn.speaker("dana", { human: true });
  const { home, pony, start } = machine(t);
  const log = wakeLog(home);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  await orcA("common-room", "chatter before the watcher started");
  await orcB("common-room", "more chatter, nobody named");
  const watcher = start(["wake", "common-room", "--harness", "codex", ...wakeArgs], { WAKE_LOG: log.file, PONY_CODEX: log.codex });
  let announced = "";
  watcher.stdout.on("data", (chunk) => { announced += chunk; });
  t.after(() => watcher.kill());
  await until(() => /waking frodo for #common-room/.test(announced), "the watcher to start");
  return { inn, orcA, orcB, dana, wakes: log.wakes, pony };
}

test("--chain N: two seats that mention each other do not wake a session, a person's mention always does", async (t) => {
  const { orcA, orcB, dana, wakes } = await seatInRoom(t, ["--chain", "2"]);

  await orcA("common-room", "@frodo @orc-b are you there?");
  await orcB("common-room", "@frodo @orc-a yes, are you?");
  await sleep(3500);
  assert.equal(wakes(), 0, "the last 2 lines are all from names without the human tag, so a mention from one of them does not wake the seat");

  await dana("common-room", "@frodo please look at this");
  await until(() => wakes() === 1, "the wake for a person's mention");

  await orcA("common-room", "@frodo and @orc-b, one more");
  await until(() => wakes() === 2, "the wake once a person's line is among the last 2");
});

test("--chain N: a person's mention wakes even when the last N lines before it came from names without the human tag", async (t) => {
  const { orcA, orcB, dana, wakes } = await seatInRoom(t, ["--chain", "2"]);

  await orcA("common-room", "@frodo @orc-b still talking");
  await orcB("common-room", "@frodo @orc-a still talking too");
  await dana("common-room", "@frodo stop, wake up");
  await until(() => wakes() === 1, "the wake for a person's mention");
  await sleep(3500);
  assert.equal(wakes(), 1, "the two names without the tag woke nothing, and the person's mention woke once");
});

test("without --chain a mention from a name without the human tag wakes as before", async (t) => {
  const { orcA, wakes } = await seatInRoom(t, []);

  await orcA("common-room", "@frodo no guard here");
  await until(() => wakes() === 1, "the wake with no guard set");
});

test("pony on --wake --chain N keeps the guard on disk and says so", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  const session = { session: "frodo-session" };

  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"], session)).code, 0);
  assert.equal((await pony(["hook", "start", "--harness", "codex"], { ...session, stdin: JSON.stringify({ session_id: "frodo-session" }) })).code, 0);
  const on = await pony(["on", "--wake", "--chain", "3"], session);
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /unless the last 3 lines are all from names without the human tag/, "the conditions are told back to the session");
  assert.doesNotMatch((await pony(["on", "--wake"], session)).out, /unless the last/, "running it again without --chain clears the guard, like the other conditions");
  await pony(["off"], session);
});
