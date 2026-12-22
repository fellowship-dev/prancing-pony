import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.env.GITHUB_ACTIONS, "true", "Run the Home smoke on a GitHub runner.");

const origin = "https://home.example.test";
const session = origin + "/api/home/account/session";
const conversations = origin + "/api/home/conversations/";
const returningCookie = "__Host-pony-home=" + "cd".repeat(32);
const entrypoint = "HomeBrowserService";
const port = 18787;
const connector = JSON.parse(await readFile("connector/wrangler.jsonc", "utf8"));
const home = JSON.parse(await readFile("home/wrangler.jsonc", "utf8"));
assert.equal(home.workers_dev, false);
assert.equal(home.preview_urls, false);
assert.equal(home.route, undefined);
assert.equal(home.routes?.length ?? 0, 0);
assert.equal(home.vars.HOME_ENABLED, "false");
assert.equal(home.vars.HOME_STORAGE, "false");

const fixture = await mkdtemp(join(process.env.RUNNER_TEMP, "pony-home-"));
const save = (file, data) => writeFile(join(fixture, file), JSON.stringify(data));
const binding = (name, service, entrypoint) => ({ binding: name, service, entrypoint });

function localConfig(config, folder) {
  const { name, main, compatibility_date, compatibility_flags, rules, durable_objects, migrations } = config;
  return { name, main: resolve(folder, main), compatibility_date, compatibility_flags, rules, durable_objects, migrations };
}

let wrangler;
let launchError;
try {
  await writeFile(join(fixture, "seed-home.ts"), `
    import { WorkerEntrypoint } from "cloudflare:workers";
    import { HomeAccountDirectory as Accounts, HomeBrowserService as Browser } from ${JSON.stringify(resolve("home/worker.ts"))};
    import { HomeStore } from ${JSON.stringify(resolve("home/src/store.ts"))};
    import { keyed } from ${JSON.stringify(resolve("start/src/secrets.ts"))};
    export { default, Directory, Room } from ${JSON.stringify(resolve("home/worker.ts"))};

    export class HomeBrowserService extends Browser {
      browser(request, ...args) {
        if (new URL(request.url).pathname === "/api/home/agents/start") throw new Error("Start used the streaming RPC");
        return super.browser(request, ...args);
      }

      agentStart(request, fields) {
        if (request.body !== null) throw new Error("Start streamed the request body to Home");
        return super.agentStart(request, fields);
      }
    }

    export class HomeAccountDirectory extends Accounts {
      async seedReturningSession() {
        const store = new HomeStore(this.ctx.storage);
        const now = Date.now();
        const returning = "00000000-0000-4000-8000-000000000001";
        const browser = await keyed(this.env.HOME_ACCOUNT_KEY, "pony-home:browser:" + "cd".repeat(32));
        store.issue("fixture-attempt", true, "fixture-challenge", "fixture-email", "fixture-code", "fixture-address", "fixture-network", now);
        store.markSent("fixture-attempt", "fixture-challenge", now);
        const result = store.redeem("fixture-attempt", "fixture-challenge", browser, returning, now, (value) => value === "fixture-code");
        if (result.accountId !== returning) throw new Error("The fixture session did not seed");
        const storeDirectory = this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName("directory"));
        if (!await storeDirectory.registerHomeAgent(returning, "app-disconnected", "agent-disconnected", "Returning agent", "codex")) throw new Error("The disconnected agent did not seed");
        if (!await storeDirectory.registerHomeAgent("00000000-0000-4000-8000-000000000002", "app-foreign", "agent-foreign", "Foreign agent", "codex")) throw new Error("The foreign agent did not seed");
        const linked = await storeDirectory.confirmHomeSeatLink("fixture-seat-attempt", {
          accountId: returning, installation: "app-management", clientId: "https://fixture.example/client", runtime: "codex",
        }, { inn: "fixture-inn", holder: "fixture-seat", name: "Management agent", approvedAt: now, expires: now + 60000 }, now + 60000);
        if (!linked) throw new Error("The management-only agent did not seed");
      }
    }

    export class FixtureHomeSeeds extends WorkerEntrypoint {
      seed() {
        const accounts = this.env.HOME_ACCOUNTS;
        return accounts.get(accounts.idFromName("home")).seedReturningSession();
      }
    }
  `);
  await writeFile(join(fixture, "probe.js"), `
    export default {
      async fetch(request, env) {
        const url = new URL(request.url);
        const path = url.pathname.slice(1);
        if (path === "ready") return new Response(null, { status: 204 });
        if (path === "seed") {
          await env.HOME_SEEDS.seed();
          return new Response(null, { status: 204 });
        }
        const conversation = new Map([
          ["hello", {}], ["workspace_members", {}], ["dm", { names: [url.searchParams.get("agent")] }],
        ]);
        if (conversation.has(path)) {
          const headers = new Headers({ origin: ${JSON.stringify(origin)}, "content-type": "application/json" });
          if (request.headers.has("cookie")) headers.set("cookie", request.headers.get("cookie"));
          return env.CONNECTOR.fetch(new Request(${JSON.stringify(conversations)} + path, {
            method: "POST", headers, body: JSON.stringify(conversation.get(path)),
          }));
        }
        if (["agents", "agents/start", "agents/setup"].includes(path)) {
          return env.CONNECTOR.fetch(new Request(${JSON.stringify(origin + "/api/home/")} + path, request));
        }
        if (!["CONNECTOR", "HOME_DEFAULT", "HOME_NAMED"].includes(path)) return new Response(null, { status: 404 });
        const headers = new Headers();
        if (request.headers.has("cookie")) headers.set("cookie", request.headers.get("cookie"));
        return env[path].fetch(new Request(${JSON.stringify(session)}, { headers }));
      }
    };
  `);
  await save("probe.json", {
    name: "pony-home-smoke",
    main: "probe.js",
    compatibility_date: home.compatibility_date,
    services: [
      binding("CONNECTOR", connector.name),
      binding("HOME_DEFAULT", home.name),
      binding("HOME_NAMED", home.name, entrypoint),
      binding("HOME_SEEDS", home.name, "FixtureHomeSeeds"),
    ],
  });
  await save("connector.json", {
    ...localConfig(connector, "connector"),
    vars: { CONNECTOR_ORIGIN: origin, CONNECTOR_WORKSPACES: {}, HOME_ENABLED: "true" },
    services: [binding("HOME_BROWSER", home.name, entrypoint)],
  });
  await save("home.json", {
    ...localConfig(home, "home"),
    main: "seed-home.ts",
    vars: {
      HOME_ENABLED: "true",
      HOME_STORAGE: "true",
      HOME_ORIGIN: origin,
      HOME_ACCOUNT_KEY: "21".repeat(32),
      INN_KEY: "11".repeat(32),
      HOME_MAIL_FROM: "codes@example.test",
      HOME_MAIL_REPLY_TO: "help@example.test",
    },
    send_email: [{ name: "HOME_EMAIL", remote: false }],
  });

  // Keep runner credentials, Wrangler logs and fixture state out of the smoke output.
  wrangler = spawn(resolve("node_modules/.bin/wrangler"), [
    "dev", "--local", "--ip", "127.0.0.1", "--port", String(port),
    "--persist-to", join(fixture, "state"),
    ...["probe.json", "connector.json", "home.json"].flatMap(file => ["--config", join(fixture, file)]),
  ], {
    cwd: fixture,
    detached: true,
    stdio: "ignore",
    env: { PATH: process.env.PATH, HOME: fixture, CI: "true", WRANGLER_SEND_METRICS: "false" },
  });
  wrangler.once("error", error => { launchError = error; });

  const probe = (path, timeout, headers, body) => fetch(`http://127.0.0.1:${port}/${path}`, {
    headers,
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (launchError) throw launchError;
    assert.equal(wrangler.exitCode, null, "Wrangler exited before the probe was ready.");
    const response = await probe("ready", 1000).catch(() => null);
    if (response?.status === 204) break;
    await response?.body?.cancel();
    assert.ok(Date.now() < deadline, "The Wrangler probe did not become ready.");
    await delay(200);
  }

  async function expect(path, status, error, headers) {
    const response = await probe(path, 5000, headers);
    assert.equal(response.status, status, path);
    const body = await response.json().catch(() => null);
    assert.ok(body?.error === error, `${path}: unexpected response body`);
  }

  await expect("CONNECTOR", 401, "Sign in to your account.");
  // A well-formed unknown cookie reaches the real SQLite session lookup.
  await expect("CONNECTOR", 401, "Sign in to your account.", { cookie: "__Host-pony-home=" + "ab".repeat(32) });
  await expect("HOME_DEFAULT", 404, "not found");
  await expect("HOME_NAMED", 404, "not found");
  assert.equal((await probe("seed", 5000)).status, 204);
  const headers = { cookie: returningCookie };
  const hello = await probe("hello", 5000, headers);
  assert.equal(hello.status, 200, "the returning owner can call hello before requesting the roster");
  const own = (await hello.json()).nick;
  const inventory = await probe("agents", 5000, headers);
  assert.equal(inventory.status, 200);
  const { agents } = await inventory.json();
  assert.deepEqual(agents.map(({ name, grants }) => [name, grants.map(({ id, status }) => [id, status])]).sort(), [
    ["Management agent", [["home-management", "disconnected"]]], ["Returning agent", []],
  ]);
  const roster = await probe("workspace_members", 5000, headers);
  assert.equal(roster.status, 200, "a returning account with no chat-eligible agent still has a valid roster");
  assert.deepEqual(await roster.json(), { members: [{ nick: own }] });
  const management = agents.find(({ name }) => name === "Management agent");
  assert.equal(management.connectionAction, "separate-chat");
  assert.equal(agents.find(({ name }) => name === "Returning agent").connectionAction, "enable-chats");
  for (const candidate of ["agent-disconnected", "agent-foreign", management.id]) {
    const dm = await probe("dm?" + new URLSearchParams({ agent: candidate }), 5000, headers);
    assert.equal(dm.status, 404, "a chat-ineligible installation cannot be added to a DM");
  }
  const startHeaders = { ...headers, origin, "content-type": "application/json", prefer: "return=minimal" };
  assert.equal((await probe("agents/start", 5000, startHeaders, { agentId: "agent-foreign" })).status, 404);
  const started = await probe("agents/start", 5000, startHeaders, { agentId: "agent-disconnected" });
  assert.equal(started.status, 204);
  assert.equal(started.headers.get("preference-applied"), "return=minimal");
  assert.equal(await started.text(), "");
  const saved = await probe("agents/setup", 5000, headers);
  assert.equal(saved.status, 200);
  const connectorCookie = saved.headers.get("set-cookie")?.split(";")[0];
  assert.match(connectorCookie, /^__Host-pony-connector=[a-f0-9]{64}$/);
  assert.equal(connectorCookie, started.headers.get("set-cookie").split(";")[0], "Home recovers the browser cookie if the start acknowledgement is lost");
  const both = { cookie: returningCookie + "; " + connectorCookie };
  const { setup } = await saved.json();
  assert.match(setup.id, /^[a-f0-9]{64}$/);
  assert.deepEqual([setup.name, setup.runtime, setup.endpoint, setup.phase, setup.restoreAgentId],
    ["Returning agent", "codex", origin + "/mcp", "install", "agent-disconnected"]);
  const repeated = await probe("agents/start", 5000, startHeaders, { agentId: "agent-disconnected" });
  assert.equal(repeated.status, 204);
  assert.equal((await (await probe("agents/setup", 5000, both)).json()).setup.id, setup.id, "retry reads the same setup");
  const replacement = { agentId: "agent-disconnected", replaceSetup: setup.id };
  assert.equal((await probe("agents/start", 5000, startHeaders, { ...replacement, agentId: "agent-foreign" })).status, 404);
  assert.equal((await probe("agents/start", 5000, startHeaders, replacement)).status, 204);
  const { setup: replaced } = await (await probe("agents/setup", 5000, both)).json();
  assert.notEqual(replaced.id, setup.id);
  assert.equal(replaced.restoreAgentId, setup.restoreAgentId);
  assert.equal((await probe("agents/start", 5000, startHeaders, replacement)).status, 409);
  assert.deepEqual((await (await probe("agents/setup", 5000, both)).json()).setup, replaced, "stale restart preserves the new setup and expiry");
  const unknown = await probe("agents/setup", 5000, { cookie: "__Host-pony-home=" + "ab".repeat(32) + "; " + connectorCookie });
  assert.equal(unknown.status, 401, "the connector cookie alone cannot read setup");
  const after = await probe("agents", 5000, both);
  assert.deepEqual((await after.json()).agents, agents, "starting setup does not alter inventory or grants");
  console.log("Home RPC starts and reads back an existing agent over separate Worker bindings with a bodyless response and no grant change.");
} finally {
  if (wrangler?.pid) {
    try {
      process.kill(-wrangler.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    if (wrangler.exitCode === null && wrangler.signalCode === null) {
      await new Promise(done => wrangler.once("exit", done));
    }
  }
  await rm(fixture, { recursive: true, force: true });
}
