import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.env.GITHUB_ACTIONS, "true", "Run the Home smoke on a GitHub runner.");

const origin = "https://home.example.test";
const session = origin + "/api/home/account/session";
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
  await writeFile(join(fixture, "probe.js"), `
    export default {
      fetch(request, env) {
        const path = new URL(request.url).pathname.slice(1);
        if (path === "ready") return new Response(null, { status: 204 });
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
    ],
  });
  await save("connector.json", {
    ...localConfig(connector, "connector"),
    vars: { CONNECTOR_ORIGIN: origin, CONNECTOR_WORKSPACES: {}, HOME_ENABLED: "true" },
    services: [binding("HOME_BROWSER", home.name, entrypoint)],
  });
  await save("home.json", {
    ...localConfig(home, "home"),
    vars: {
      HOME_ENABLED: "true",
      HOME_STORAGE: "true",
      HOME_ORIGIN: origin,
      HOME_ACCOUNT_KEY: "21".repeat(32),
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

  const probe = (path, timeout, headers) => fetch(`http://127.0.0.1:${port}/${path}`, {
    headers,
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
  console.log("Home RPC and SQLite session lookup answered 401. Both Home HTTP handlers answered 404.");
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
