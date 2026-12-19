import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import {
  connectedAgent, east, ownerCookie, pendingAgent, stage, standaloneClient, standaloneReturn,
} from "./fixtures/owner-workspace-rollback-values.mjs";

assert.equal(process.env.GITHUB_ACTIONS, "true", "Run this replay on a GitHub runner.");
const legacy = "8bd0084f4f3e3502db3dd9e9516c6ed52b2725ce";
const rejected = "77c18f988b8feef8b724e58b03b975be3439e42c";
const oldSource = process.env.PONY_ROLLBACK_CHECKOUT;
assert.equal(execFileSync("git", ["-C", oldSource, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), legacy);
const temp = await mkdtemp(join(process.env.RUNNER_TEMP, "pony-owner-rollback-"));
const { name, compatibility_date, compatibility_flags, durable_objects, migrations } =
  JSON.parse(await readFile("connector/wrangler.jsonc", "utf8"));
const fixture = resolve("test/fixtures/owner-workspace-rollback-services.ts");
const values = resolve("test/fixtures/owner-workspace-rollback-values.mjs");
const services = "owner-workspace-rollback-services";
const port = 18793;
const review = "/workspaces/owner-review";
const workspace = "east";
const ownerHeaders = { origin: stage, cookie: ownerCookie };
const columns = ["state", "browser", "installation", "workspace", "origin", "request", "verifier", "expires"];
let child;
let log = "";

async function start(root, rollback = false) {
  await writeFile(join(temp, "connector.ts"), `
    import connector, { ConnectorDirectory as Directory } from ${JSON.stringify(join(root, "connector/src/index.ts"))};
    import { connectedAgent, east, fixtureRefresh, owner, pendingAgent, stage, standaloneClient, standaloneReturn } from ${JSON.stringify(values)};

    export class ConnectorDirectory extends Directory {
      async alarm() {
        await super.alarm();
        if (${rollback}) this.sql.exec("INSERT OR REPLACE INTO clock VALUES ('fixture-legacy-alarm', ?)", Date.now());
      }
      seed() {
        const now = Date.now(), expires = now + 600_000;
        this.keepClient({ clientId: standaloneClient, name: "Standalone fixture", redirectUris: [standaloneReturn], freshUntil: expires, now });
        for (const [installation, nick] of [[pendingAgent, "pending-agent"], [connectedAgent, "linked-agent"]]) {
          this.keepGrant({ label: installation, clientId: standaloneClient, resource: stage + "/mcp", now });
          this.issueGrantTokens({ label: installation, accessHash: nick, refreshHash: nick + "-refresh",
            accessExpiresAt: expires, refreshExpiresAt: expires, now });
          this.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", installation, "seed-browser", "Fixture", expires);
          this.sql.exec(\`INSERT INTO connector_agent_signins
            (request, browser, installation, app, back, expires, account, choice, approved, firstCheckInAt)
            VALUES (?, 'seed-browser', ?, 'Fixture', ?, ?, ?, ?, 1, ?)\`,
            nick, installation, stage, expires, owner, JSON.stringify({ agent: nick, name: nick }), now);
        }
        this.sql.exec("INSERT INTO connector_links VALUES (?, 'east', ?, 'linked-agent', 'fixture-access', ?, ?)",
          connectedAgent, east, fixtureRefresh, expires);
      }
      async snapshot() {
        const rows = (sql: string) => this.sql.exec(sql).toArray();
        return {
          columns: rows("PRAGMA table_info(connector_pending)").map(({ name }) => name),
          standalone: rows("SELECT workspace, origin FROM connector_pending"),
          owner: rows("SELECT installation, workspace, origin FROM connector_owner_pending"),
          links: rows("SELECT installation, workspace, origin FROM connector_links"),
          queue: rows("SELECT installation, workspace, origin, attempts, retry_at FROM connector_agent_revocations"),
          failures: rows("SELECT installation, last_status FROM connector_agent_revocation_failures"),
          alarm: await this.ctx.storage.getAlarm(),
          legacyWake: rows("SELECT at FROM clock WHERE name = 'fixture-legacy-alarm'")[0]?.at ?? null,
        };
      }
    }
    export default {
      async fetch(request, env, context) {
        const path = new URL(request.url).pathname;
        if (path === "/fixture/seed" || path === "/fixture/snapshot") {
          const store = env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
          if (path.endsWith("seed")) {
            await store.seed();
            return new Response(null, { status: 204 });
          }
          return Response.json(await store.snapshot());
        }
        return connector.fetch(request, env, context);
      }
    };
  `);
  const save = (file, data) => writeFile(join(temp, file), JSON.stringify(data));
  await save("connector.json", {
    name, main: "./connector.ts", compatibility_date, compatibility_flags, durable_objects, migrations, workers_dev: false,
    vars: {
      CONNECTOR_ORIGIN: stage, HOME_ENABLED: "true", HOME_PLUGIN_CONNECT: "true",
      CONNECTOR_WORKSPACES: { east: { name: "East fixture inn", binding: "INN_EAST", origin: east } },
    },
    services: [{ binding: "INN_EAST", service: services }, { binding: "HOME_BROWSER", service: services, entrypoint: "FixtureHome" }],
  });
  await save("services.json", {
    name: services, main: fixture, compatibility_date, workers_dev: false,
    durable_objects: { bindings: [{ name: "INN", class_name: "FixtureInn" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["FixtureInn"] }],
    services: [{ binding: "CONNECTOR", service: name }],
  });
  child = spawn(resolve("node_modules/.bin/wrangler"), [
    "dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--persist-to", join(temp, "state"),
    "--config", join(temp, "services.json"), "--config", join(temp, "connector.json"),
  ], { cwd: temp, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: temp, CI: "true", WRANGLER_SEND_METRICS: "false" } });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => { log = (log + part).slice(-16000); });
  await until(async () => {
    assert.equal(child.exitCode, null, "Wrangler exited before ready");
    return (await request("/ready").catch(() => null))?.status === 204;
  }, 30_000, "Wrangler ready");
}

async function stop() {
  if (!child || child.exitCode !== null) return;
  const runner = child;
  const exited = once(runner, "exit");
  process.kill(-runner.pid, "SIGTERM");
  const kill = setTimeout(() => {
    try { process.kill(-runner.pid, "SIGKILL"); }
    catch (error) { if (error.code !== "ESRCH") throw error; }
  }, 4000);
  try { await exited; } finally { clearTimeout(kill); }
}

function request(path, init = {}) {
  return fetch("http://127.0.0.1:" + port + path, { ...init, redirect: "manual", signal: AbortSignal.timeout(5000) });
}

async function until(check, timeout, description) {
  const end = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await delay(250);
  } while (Date.now() < end);
  assert.fail(description);
}

async function json(path) {
  const response = await request(path);
  assert.equal(response.status, 200, path);
  return response.json();
}

const snapshot = () => json("/fixture/snapshot");
const history = () => json("/history");
const post = (path, fields, headers = ownerHeaders) =>
  request(path, { method: "POST", headers, body: new URLSearchParams(fields) });
const cookie = (response) => response.headers.get("set-cookie").split(";")[0];
const location = (response) => new URL(response.headers.get("location"), stage);
const callback = (state, decision) => "/workspaces/callback?" + new URLSearchParams({ state, iss: east, ...decision });
const denied = { error: "access_denied" };

async function legacyInsertRegression() {
  const path = "connector/src/directory.ts";
  const sourceAt = (revision) => execFileSync("git", ["show", revision + ":" + path], { encoding: "utf8" });
  const original = sourceAt(legacy);
  const insert = original.match(/"([^"]*INSERT INTO connector_pending VALUES \([^"]+\))"/)?.[1];
  assert.ok(insert, "read the legacy chooser's positional SQL from the pinned code");
  const results = [];
  for (const [revision, source] of [[legacy, original], [rejected, sourceAt(rejected)], ["candidate", await readFile(path, "utf8")]]) {
    const create = source.match(/"(CREATE TABLE IF NOT EXISTS connector_pending \([^"]+\))"/)?.[1];
    assert.ok(create, revision + " defines the standalone table");
    const grow = source.match(/"(ALTER TABLE connector_pending ADD COLUMN [^"]+)"/)?.[1];
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(create);
      if (grow) db.exec(grow);
      const count = db.prepare("PRAGMA table_info(connector_pending)").all().length;
      const write = () => db.prepare(insert).run("state", "browser", "", workspace, east, "request", "verifier", 1);
      if (revision === rejected) {
        assert.equal(count, 9);
        assert.throws(write, /has 9 columns but 8 values were supplied/);
        results.push({ revision, columns: count, standaloneInsert: "rejected with nine columns and eight values" });
      } else {
        assert.equal(count, 8);
        assert.equal(write().changes, 1);
        results.push({ revision, columns: count, standaloneInsert: "accepted" });
      }
    } finally {
      db.close();
    }
  }
  return results;
}

try {
  const insertRegression = await legacyInsertRegression();
  const current = resolve(".");
  await start(current);
  assert.equal((await request("/fixture/seed")).status, 204);
  const began = await post(review, { installation: pendingAgent, workspace, origin: east });
  assert.equal(began.status, 303);
  assert.equal(location(began).origin, east);
  const ownerState = location(began).searchParams.get("state");
  const ownerBrowser = cookie(began) + "; " + ownerCookie;
  const removed = await post(review, { installation: connectedAgent, workspace, origin: east, action: "remove" });
  assert.equal(removed.status, 202);
  assert.match(await removed.text(), /The inn may still list the agent’s seat/);
  const before = await until(async () => {
    const state = await snapshot();
    return state.queue[0]?.attempts === 1 && state;
  }, 12_000, "remote cleanup failed once and persisted");
  assert.deepEqual(before.columns, columns);
  assert.deepEqual(before.owner, [{ installation: pendingAgent, workspace, origin: east }]);
  assert.deepEqual(before.standalone, []);
  assert.deepEqual(before.links, []);
  assert.equal(before.alarm, before.queue[0].retry_at);
  await stop();

  await start(oldSource, true);
  assert.equal((await request(review, { headers: { cookie: ownerBrowser } })).status, 404);
  const oldOwnerReturn = await request(callback(ownerState, { code: "pony_ac_" + "1".repeat(64) }), {
    headers: { cookie: ownerBrowser },
  });
  assert.equal(oldOwnerReturn.status, 400, "the legacy callback cannot consume owner consent");
  const chooser = await request("/oauth/authorize?" + new URLSearchParams({
    client_id: standaloneClient, redirect_uri: standaloneReturn, state: "standalone-roundtrip",
    response_type: "code", resource: stage + "/mcp", scope: "inn", code_challenge_method: "S256",
    code_challenge: "A".repeat(43),
  }));
  assert.equal(chooser.status, 200);
  const standaloneBrowser = cookie(chooser);
  const html = await chooser.text();
  assert.match(html, /Choose the first workspace to approve[\s\S]*East fixture inn/);
  const pendingRequest = html.match(/name="request" value="([^"]+)"/)?.[1];
  assert.ok(pendingRequest);
  const selected = await post("/workspaces/connect", { workspace, request: pendingRequest }, { origin: stage, cookie: standaloneBrowser });
  assert.equal(selected.status, 303, "the real legacy positional insert succeeded");
  assert.equal(location(selected).origin, east);
  assert.equal(location(selected).pathname, "/oauth/authorize");
  const standaloneState = location(selected).searchParams.get("state");
  const rolledBack = await until(async () => {
    const state = await snapshot();
    return state.legacyWake && state.alarm === null && state;
  }, 75_000, "legacy Workerd consumed the persisted alarm without draining new cleanup");
  assert.ok(rolledBack.legacyWake >= before.alarm);
  assert.deepEqual(rolledBack.columns, columns);
  assert.deepEqual(rolledBack.owner, before.owner);
  assert.deepEqual(rolledBack.queue, before.queue);
  assert.deepEqual(rolledBack.standalone, [{ workspace, origin: east }]);
  assert.deepEqual((await history()).map(({ status }) => status), [503]);
  await stop();

  await start(current);
  assert.deepEqual((await history()).map(({ status }) => status), [503], "only the fixture service has woken");
  assert.equal((await request(callback(ownerState, denied), { headers: { cookie: standaloneBrowser } })).status, 400);
  const cancelled = await request(callback(ownerState, denied), { headers: { cookie: ownerBrowser } });
  assert.equal(cancelled.status, 200);
  assert.match(await cancelled.text(), /Workspace consent was cancelled/);
  assert.equal((await request(callback(ownerState, denied), { headers: { cookie: ownerBrowser } })).status, 400);
  assert.equal((await request(callback(standaloneState, denied), { headers: { cookie: ownerBrowser } })).status, 400);
  const standaloneCancelled = await request(callback(standaloneState, denied), { headers: { cookie: standaloneBrowser } });
  assert.equal(standaloneCancelled.status, 303);
  assert.equal(location(standaloneCancelled).origin + location(standaloneCancelled).pathname, standaloneReturn);
  assert.equal(location(standaloneCancelled).searchParams.get("error"), "access_denied");
  assert.equal(location(standaloneCancelled).searchParams.get("state"), "standalone-roundtrip");
  const after = await until(async () => {
    const state = await snapshot();
    return state.queue.length === 0 && state.alarm === null && state;
  }, 12_000, "first connector wake rearmed and drained the existing queue");
  assert.deepEqual(after, { ...rolledBack, owner: [], standalone: [], queue: [] });
  const upstream = await history();
  assert.deepEqual(upstream.map(({ path, status }) => [path, status]), [["/oauth/revoke", 503], ["/oauth/revoke", 200]]);
  console.log(JSON.stringify({ legacy, insertRegression, before, rolledBack, after, upstream }, null, 2));
} catch (error) {
  console.error(log);
  throw error;
} finally {
  await stop();
  await rm(temp, { recursive: true, force: true });
}
