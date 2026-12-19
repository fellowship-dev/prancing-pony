import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connectorOrigin, foreignCookie, innOrigin, installation, localAccess, oldOrigin, ownerCookie } from "./fixtures/d90-alarm-values.ts";

assert.equal(process.env.GITHUB_ACTIONS, "true", "Run this proof on a GitHub runner.");
const preQueue = process.env.D90_PRE_QUEUE_DIR;
const baseline = "af6cfb9d04f31039ddbcc3c30d44a7f9ac4f6566";
const fixture = await mkdtemp(join(process.env.RUNNER_TEMP, "d90-workerd-"));
const saved = JSON.parse(await readFile("connector/wrangler.jsonc", "utf8"));
const { name, compatibility_date, compatibility_flags, durable_objects, migrations } = saved;
const save = (file, data) => writeFile(join(fixture, file), JSON.stringify(data));
const fixtureName = "d90-revoke-fixture";
const port = 18793;
const hour = 60 * 60_000;
let runner;
let log = "";

async function start({ retired = true, pints = true, mode = "enabled" } = {}) {
  const legacy = mode === "legacy";
  const flags = {
    enabled: { D90_OWNER_PROOF: true },
    legacy: {},
    absent: {},
    false: { D90_OWNER_PROOF: false },
    "false-string": { D90_OWNER_PROOF: "false" },
  };
  assert.ok(Object.hasOwn(flags, mode));
  if (legacy) {
    assert.ok(preQueue);
    // Only timestamp the inherited alarm and read retained rows. The old code owns all behaviour.
    await writeFile(join(fixture, "legacy.ts"), `
      import connector, { ConnectorDirectory as Legacy } from ${JSON.stringify(join(preQueue, "connector/src/index.ts"))};
      export class ConnectorDirectory extends Legacy {
        async alarm() {
          await super.alarm();
          this.sql.exec("INSERT INTO clock(name, at) VALUES ('fixture-legacy-wake', ?)", Date.now());
        }
        async fixtureLegacyState() {
          return {
            alarmAt: await this.ctx.storage.getAlarm(),
            firedAt: this.sql.exec("SELECT at FROM clock WHERE name = 'fixture-legacy-wake'").toArray()[0]?.at ?? null,
            pending: this.sql.exec("SELECT installation, attempts, retry_at FROM connector_agent_revocations ORDER BY installation").toArray(),
          };
        }
      }
      export default {
        async fetch(request, env, context) {
          if (new URL(request.url).pathname === "/fixture/legacy-state") {
            const store = env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
            return Response.json(await store.fixtureLegacyState());
          }
          return connector.fetch(request, env, context);
        }
      };
    `);
  }
  await save("services.json", {
    name: fixtureName, main: resolve("test/fixtures/d90-alarm-services.ts"), compatibility_date, workers_dev: false,
    durable_objects: { bindings: [{ name: "REVOKES", class_name: "FixtureInn" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["FixtureInn"] }],
    vars: { FIXTURE_ROLLBACK: !!preQueue },
    services: [{ binding: "CONNECTOR", service: name }],
  });
  await save("connector.json", {
    name, main: legacy ? join(fixture, "legacy.ts") : resolve("test/fixtures/d90-alarm-connector.ts"), compatibility_date, compatibility_flags,
    durable_objects, migrations, workers_dev: false,
    vars: {
      CONNECTOR_ORIGIN: connectorOrigin,
      CONNECTOR_WORKSPACES: {
        fixture: { name: "Fixture inn", binding: "INN_FIXTURE", origin: innOrigin },
        ...(retired ? { retired: { name: "Retiring inn", binding: "INN_FIXTURE", origin: oldOrigin } } : {}),
      },
      ...flags[mode], HOME_PLUGIN_CONNECT: "true", HOME_ENABLED: "true",
      PINTS: String(pints), SOBER_EVERY_HOURS: "1",
    },
    services: [{ binding: "INN_FIXTURE", service: fixtureName }, { binding: "HOME_BROWSER", service: fixtureName, entrypoint: "FixtureOwner" }],
  });
  runner = spawn(resolve("node_modules/.bin/wrangler"), [
    "dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--persist-to", join(fixture, "state"),
    "--config", join(fixture, "services.json"), "--config", join(fixture, "connector.json"),
  ], { cwd: fixture, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: fixture, CI: "true", WRANGLER_SEND_METRICS: "false" } });
  for (const stream of [runner.stdout, runner.stderr]) stream.on("data", (part) => { log = (log + part).slice(-12_000); });
  await until(async () => {
    assert.equal(runner.exitCode, null, "Wrangler exited before ready");
    return (await request("/ready").catch(() => null))?.status === 204;
  }, 30_000, "Wrangler ready");
}

async function stop() {
  const child = runner;
  runner = null;
  if (!child || child.exitCode !== null) return;
  const exit = once(child, "exit");
  process.kill(-child.pid, "SIGTERM");
  const kill = setTimeout(() => {
    try { process.kill(-child.pid, "SIGKILL"); }
    catch (error) { if (error.code !== "ESRCH") throw error; }
  }, 4000);
  try { await exit; } finally { clearTimeout(kill); }
}

function request(path, init = {}) {
  return fetch("http://127.0.0.1:" + port + path, { ...init, redirect: "error", signal: AbortSignal.timeout(5000) });
}

async function until(check, timeout, message) {
  const end = Date.now() + timeout;
  do {
    const answer = await check();
    if (answer) return answer;
    await delay(250);
  } while (Date.now() < end);
  assert.fail(message);
}

async function read(path, headers) {
  const response = await request(path, { headers });
  assert.equal(response.status, 200, path);
  return response.json();
}

const ownerHeaders = { cookie: ownerCookie, accept: "application/json", origin: connectorOrigin };
const state = () => read("/fixture/state");
const history = () => read("/history");
const ownerInventory = () => read("/workspaces/agents", ownerHeaders);
const counts = async (headers = ownerHeaders) => (await read("/workspaces/agents", headers)).remoteRevocations;
const unverified = (nick) => ({ id: "fixture", origin: innOrigin, name: "Fixture inn", nick, status: "unverified", rooms: null });
const forCase = (rows, which) => rows.find(({ installation: id }) => id === installation(which));
async function mcp(which) {
  const response = await request("/mcp", { method: "POST", headers: {
    authorization: "Bearer " + localAccess(which), "content-type": "application/json",
  }, body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }) });
  if (response.ok) return { status: response.status, tools: (await response.json()).result.tools.map(({ name }) => name) };
  return { status: response.status };
}

async function disconnect(which) {
  const response = await request("/workspaces/agents", { method: "POST", headers: ownerHeaders,
    body: new URLSearchParams({ installation: installation(which) }) });
  assert.equal(response.status, 204, which);
  assert.equal(await response.text(), "");
  assert.deepEqual(await mcp(which), { status: 401 });
}

async function rollbackProof() {
  await start();
  const seed = await read("/fixture/seed");
  await disconnect("recovering");
  const waiting = await until(async () => {
    const checked = await state();
    return forCase(checked.pending, "recovering")?.attempts === 1 && checked.soberedAt && checked;
  }, 15_000, "first retry and existing sobriety alarm recorded before rollback");
  const beforeRollback = await history();
  assert.deepEqual(beforeRollback.map(({ status }) => status), [503]);
  assert.ok(waiting.soberedAt >= seed.sobrietyDue);
  assert.equal(waiting.scheduledAt, forCase(waiting.pending, "recovering").retry_at);
  await stop();

  // Use the actual old connector with the same SQLite namespace and alarm storage.
  await start({ mode: "legacy", pints: false });
  const legacyRead = () => read("/fixture/legacy-state");
  const rolledBack = await legacyRead();
  assert.equal(rolledBack.alarmAt, waiting.scheduledAt);
  assert.deepEqual(rolledBack.pending, waiting.pending);
  assert.deepEqual(await mcp("recovering"), { status: 401 });
  const consumed = await until(async () => {
    const current = await legacyRead();
    return current.firedAt && current.alarmAt === null && current;
  }, 75_000, "the pre-queue code consumed the due alarm");
  assert.ok(consumed.firedAt >= waiting.scheduledAt);
  assert.deepEqual(consumed.pending, waiting.pending);
  assert.deepEqual(await history(), beforeRollback);
  await stop();

  const off = [];
  for (const mode of ["absent", "false", "false-string"]) {
    await start({ mode });
    const inventory = await ownerInventory();
    assert.equal(Object.hasOwn(inventory, "remoteRevocations"), false);
    assert.ok(inventory.connections.every((one) => !Object.hasOwn(one, "workspaces")));
    assert.deepEqual(await mcp("terminal-only"), { status: 200, tools: ["connection_status"] });
    assert.deepEqual(await mcp("recovering"), { status: 401 });
    const dormant = await state();
    assert.equal(dormant.scheduledAt, null);
    assert.deepEqual(dormant.pending, waiting.pending);
    assert.equal(dormant.sobrietyDue, waiting.sobrietyDue);
    assert.deepEqual(await history(), beforeRollback);
    off.push({ mode, alarmAt: dormant.scheduledAt, pending: dormant.pending.length });
    await stop();
  }

  await start();
  // Neither readiness nor fixture history reaches the connector Durable Object.
  await delay(2500);
  const beforeConnectorWake = await history();
  assert.deepEqual(beforeConnectorWake, beforeRollback);
  const wokeAt = Date.now();
  assert.deepEqual(await mcp("recovering"), { status: 401 });
  const armed = await state();
  assert.deepEqual(armed.pending, waiting.pending);
  assert.ok(armed.scheduledAt >= wokeAt && armed.scheduledAt < wokeAt + 5000, "startup rearmed the overdue row");
  const drained = await until(async () => {
    const current = await state();
    return current.pending.length === 0 && current.scheduledAt === waiting.sobrietyDue && current;
  }, 12_000, "startup recovery completes without another disconnect");
  assert.equal(drained.soberedAt, waiting.soberedAt);
  assert.equal(drained.scheduledAt, drained.soberedAt + hour);
  assert.deepEqual(drained.failed, []);
  assert.deepEqual(await counts(), { pending: 0, failed: 0 });
  assert.equal(forCase((await ownerInventory()).connections, "recovering"), undefined);
  assert.deepEqual(await mcp("recovering"), { status: 401 });
  assert.deepEqual(await mcp("unrelated"), { status: 200, tools: ["connection_status"] });
  await delay(2200);
  const calls = await history();
  assert.deepEqual(calls.map(({ status }) => status), [503, 200]);
  const evidence = { legacySHA: baseline, queuedBeforeRollback: waiting.pending, scheduledBeforeRollback: waiting.scheduledAt,
    legacyAlarmConsumedAt: consumed.firedAt, queuedAfterLegacyAlarm: consumed.pending, off, idleAfterRollForwardMilliseconds: 2500,
    idleRemoteCalls: beforeConnectorWake, firstConnectorWake: "normal MCP request with the disconnected installation",
    firstConnectorWakeAt: wokeAt, startupAlarmAt: armed.scheduledAt, calls, terminal: drained };
  await writeFile(process.env.D90_EVIDENCE, JSON.stringify(evidence, null, 2) + "\n");
  console.log("Observed pre-queue Workerd consume the alarm and roll-forward startup rearm the retained row.");
}

async function scheduledRecoveryProof() {
  await start();
  const { sobrietyDue } = await read("/fixture/seed");
  assert.ok((await mcp("recovering")).tools.includes("read"));
  assert.deepEqual(await mcp("unrelated"), { status: 200, tools: ["connection_status"] });
  const beforeDisconnect = await ownerInventory();
  assert.deepEqual(forCase(beforeDisconnect.connections, "recovering").workspaces, [unverified("recovering")]);
  assert.deepEqual(forCase(beforeDisconnect.connections, "terminal-only").workspaces, [unverified("terminal-only")]);
  await disconnect("recovering");
  assert.deepEqual(await history(), [], "the 204 and old-token denial precede the first remote attempt");
  const afterDisconnect = await ownerInventory();
  assert.deepEqual(afterDisconnect.remoteRevocations, { pending: 1, failed: 0 });
  assert.equal(forCase(afterDisconnect.connections, "recovering"), undefined);
  assert.deepEqual(forCase(afterDisconnect.connections, "terminal-only").workspaces, [unverified("terminal-only")]);

  await disconnect("permanent");
  const first = await until(async () => {
    const checked = await state();
    return forCase(checked.pending, "recovering")?.attempts === 1 &&
      forCase(checked.failed, "permanent") && checked.soberedAt && checked;
  }, 15_000, "first actual retry, terminal 400 and sobriety wake");
  assert.ok(first.soberedAt >= sobrietyDue);
  assert.equal(forCase(first.failed, "permanent").attempts, 1);
  assert.equal(forCase(first.failed, "permanent").last_status, "400");
  assert.equal(Object.hasOwn(forCase(first.failed, "permanent"), "refresh"), false);
  assert.deepEqual(await counts(), { pending: 1, failed: 1 });

  const second = await until(async () => {
    const checked = await state();
    return forCase(checked.pending, "recovering")?.attempts === 2 && checked;
  }, 80_000, "second real alarm after the one-minute retry");
  const beforeRestart = (await history()).filter(({ which }) => which === "recovering");
  assert.deepEqual(beforeRestart.map(({ status }) => status), [503, 429]);
  assert.ok(beforeRestart[1].at - beforeRestart[0].at >= 60_000);
  assert.equal(second.scheduledAt, forCase(second.pending, "recovering").retry_at);
  await stop();

  await start({ retired: false });
  const restarted = await state();
  assert.equal(restarted.scheduledAt, second.scheduledAt, "the same deadline survives process restart");
  assert.deepEqual(restarted.pending, second.pending);
  assert.deepEqual(await mcp("recovering"), { status: 401 });
  assert.deepEqual(await mcp("unrelated"), { status: 200, tools: ["connection_status"] });
  await disconnect("missing");
  await disconnect("exhausted");
  assert.equal((await request("/fixture/exhaust")).status, 204);

  const drained = await until(async () => {
    const checked = await state();
    return checked.pending.length === 0 && checked.failed.length === 3 && checked;
  }, 140_000, "persisted retry clears via a real alarm and missing/exhausted rows terminate");
  assert.equal(drained.scheduledAt, drained.sobrietyDue);
  assert.equal(drained.sobrietyDue, drained.soberedAt + hour);
  assert.equal(forCase(drained.failed, "exhausted").attempts, 10);
  assert.equal(forCase(drained.failed, "exhausted").last_status, "503");
  assert.equal(forCase(drained.failed, "missing").last_status, "missing-route");
  assert.equal(forCase(drained.failed, "missing").attempts, 0);
  assert.equal(drained.retainedRemoteTokens, 1, "only the still-connected terminal-only fixture retains a workspace token");
  const afterRecovery = await ownerInventory();
  assert.deepEqual(afterRecovery.remoteRevocations, { pending: 0, failed: 3 });
  assert.equal(forCase(afterRecovery.connections, "recovering"), undefined);
  assert.deepEqual(forCase(afterRecovery.connections, "terminal-only").workspaces,
    [{ ...unverified("terminal-only"), status: "confirmed", rooms: ["stable"] }]);
  assert.deepEqual(await counts({ ...ownerHeaders, cookie: foreignCookie }), { pending: 0, failed: 0 });
  assert.deepEqual(await mcp("recovering"), { status: 401 });

  await stop();
  await start({ retired: false, pints: false });
  await disconnect("terminal-only");
  const terminal = await until(async () => {
    const checked = await state();
    return checked.failed.length === 4 && checked.scheduledAt === null && checked;
  }, 15_000, "terminal-only queue leaves no scheduled retry");
  assert.equal(terminal.retainedRemoteTokens, 0);
  assert.ok(terminal.failed.every((row) => !Object.hasOwn(row, "refresh")));
  assert.deepEqual(await counts(), { pending: 0, failed: 4 });
  assert.deepEqual(await mcp("unrelated"), { status: 200, tools: ["connection_status"] });
  const calls = await history();
  assert.deepEqual(calls.filter(({ which }) => which === "recovering").map(({ status }) => status), [503, 429, 200]);
  assert.deepEqual(calls.filter(({ which }) => which === "permanent").map(({ status }) => status), [400]);
  assert.deepEqual(calls.filter(({ which }) => which === "missing"), []);
  assert.ok(calls.find(({ which, status }) => which === "recovering" && status === 200).at >= second.scheduledAt);
  const proof = { localDisconnectStatus: 204, oldLocalMcpStatus: 401, unrelatedMcpStatus: 200,
    ownerReadback: { beforeDisconnect, afterDisconnect, afterRecovery },
    remoteCalls: calls, retryAtBeforeRestart: second.scheduledAt, retryAtAfterRestart: restarted.scheduledAt,
    sobrietyFiredAt: drained.soberedAt, nextSobrietyAt: drained.scheduledAt, terminal };
  await writeFile(process.env.D90_EVIDENCE, JSON.stringify(proof, null, 2) + "\n");
  console.log("Observed real Workerd alarm retries and restart, sobriety scheduling, and token-free terminal state.");
}

try {
  if (preQueue) await rollbackProof();
  else await scheduledRecoveryProof();
} catch (error) {
  console.error(log);
  throw error;
} finally {
  await stop();
  await rm(fixture, { recursive: true, force: true });
}
