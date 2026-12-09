import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { worker, OWNER, makeEnv } from "./inn.mjs";

const NODE_CLIENT = [process.execPath, fileURLToPath(new URL("../bin/pony.mjs", import.meta.url))];
const PONY = process.env.PONY_BIN ? [process.env.PONY_BIN] : NODE_CLIENT;

async function inn(t) {
  const env = makeEnv();
  let url;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const headers = { "cf-connecting-ip": "203.0.113.1" };
    for (const name of ["authorization", "content-type"]) if (req.headers[name]) headers[name] = req.headers[name];
    const response = await worker.fetch(new Request(url + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
    res.writeHead(response.status, { "content-type": response.headers.get("content-type") || "text/plain" });
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const asOwner = async (method, path, body) => {
    const response = await fetch(url + path, { method, headers: { authorization: "Bearer " + OWNER, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    assert.ok(response.ok, `${method} ${path} answered ${response.status}`);
    return response.json();
  };
  return { url, asOwner };
}

function machine(t) {
  const home = mkdtempSync(join(tmpdir(), "pony-close-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const pony = (args) => new Promise((done) => {
    const child = spawn(PONY[0], [...PONY.slice(1), ...args], { env: { PATH: process.env.PATH, PONY_HOME: home } });
    let out = "", err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    const stuck = setTimeout(() => child.kill(), 15000);
    child.on("close", (code, signal) => { clearTimeout(stuck); done({ code: signal ? "did not exit by itself" : code, out: out.trim(), err: err.trim() }); });
    child.stdin.end();
  });
  return { pony };
}

test("pony close ends a bounded room early for whoever opened it, and says how it is used", async (t) => {
  const hall = await inn(t);
  await hall.asOwner("POST", "/api/rooms", { name: "hunt", goal: "Feed the camp", minutes: 30, reward: "meat" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", hall.url, "--key", OWNER, "--inn", "shire", "--name", "chief"])).code, 0);

  const bare = await pony(["close"]);
  assert.deepEqual([bare.code, /^pony: usage: pony close /.test(bare.err)], [2, true], "pony close with no room says how it is used and asks the inn nothing");
  assert.equal((await hall.asOwner("GET", "/api/rooms/hunt/board")).closed, false, "a bare pony close closed nothing");

  const closed = await pony(["close", "#hunt"]);
  assert.deepEqual([closed.code, closed.out], [0, "closed #hunt"]);
  assert.equal((await hall.asOwner("GET", "/api/rooms/hunt/board")).closed, true, "the room the inn holds is closed now, well before its 30 minutes");

  const again = await pony(["close", "hunt"]);
  assert.deepEqual([again.code, /409/.test(again.err)], [2, true], "closing a closed room is refused, with the inn's own words");
});

test("pony close is refused to a key that did not open the room, and for a room that is not bounded", async (t) => {
  const hall = await inn(t);
  await hall.asOwner("POST", "/api/rooms", { name: "feast", goal: "Lay the long table", minutes: 30, reward: "ale" });
  await hall.asOwner("POST", "/api/rooms", { name: "parlour" });
  const { key } = await hall.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", hall.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);

  const refused = await pony(["close", "feast"]);
  assert.deepEqual([refused.code, /403/.test(refused.err)], [4, true], "a key that did not open the room cannot close it");
  assert.equal((await hall.asOwner("GET", "/api/rooms/feast/board")).closed, false, "and the room stays open");

  const ordinary = await pony(["close", "parlour"]);
  assert.deepEqual([ordinary.code, /409/.test(ordinary.err)], [2, true], "an ordinary room has no end to bring forward");
});
