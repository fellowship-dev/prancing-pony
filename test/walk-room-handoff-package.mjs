import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { STAGING_CLIENT } from "../connector/src/workspaces.ts";
import { openChrome, tabOpenedAt, withBrowserCommandDeadline } from "./browser.mjs";
import { homeServiceFixture } from "./fixtures/home-service.mjs";
import { assetsFrom, namespace } from "./inn.mjs";

assert.equal(process.env.GITHUB_ACTIONS, "true");
const stage = "https://app-stage.prancingpony.chat";
const east = "https://review-east.pony.test";
const out = resolve("room-handoff-evidence");
const width = Number(process.env.PONY_ROOM_WIDTH);
assert.ok(width === 360 || width === 390);
const height = width === 360 ? 800 : 844;
const fixture = mkdtempSync(join(process.env.RUNNER_TEMP, "pony-room-walk-"));
const packageDir = join(fixture, "inn");
cpSync(process.env.PONY_ROOM_PACKAGE, packageDir, { recursive: true });
const localURL = "http://127.0.0.1:18794";
const keeper = "synthetic-package-keeper";
const innName = "pony-room-handoff-fixture";
const gatewaySource = resolve("test/fixtures/room-handoff-package-gateway.mjs");
const runnerSource = resolve("test/fixtures/room-handoff-package-inn.mjs");
const writeJSON = (name, data) => writeFileSync(name, JSON.stringify(data));
const compatibility_date = "2026-11-01";
mkdirSync(out, { recursive: true });
writeFileSync(join(packageDir, "walk.mjs"), readFileSync(runnerSource));
const connectorConfig = join(fixture, "gateway.json");
const innConfig = join(packageDir, "walk.json");
writeJSON(connectorConfig, {
  name: "pony-room-handoff-gateway", main: gatewaySource, compatibility_date,
  vars: { INN_ORIGIN: east },
  services: [{ binding: "INN", service: innName }, { binding: "INVITES", service: innName, entrypoint: "WorkspaceHomeInvites" }],
});
writeJSON(innConfig, {
  name: innName, main: "walk.mjs", compatibility_date, workers_dev: false,
  assets: { directory: "site", binding: "ASSETS", run_worker_first: true },
  durable_objects: { bindings: Object.entries({ DIRECTORY: "Directory", ROOMS: "Room", WATCHES: "NameWatch" })
    .map(([name, class_name]) => ({ name, class_name })) },
  migrations: [{ tag: "v1", new_sqlite_classes: ["Directory", "Room", "NameWatch"] }],
  vars: {
    PAGE: "true", ROOM_INVITES: "true", OAUTH: "true", OPEN_DOOR: "false", SOCKETS: "false",
    HOME_INVITE_ORIGIN: stage, OWNER_TOKEN: keeper, INN_KEY: "1".repeat(64),
  },
});
const runtime = spawn(resolve("node_modules/.bin/wrangler"), [
  "dev", "--local", "--ip", "127.0.0.1", "--port", "18794",
  "--config", connectorConfig, "--config", innConfig, "--persist-to", join(fixture, "state"),
], { cwd: fixture, detached: true, env: { PATH: process.env.PATH, HOME: fixture, CI: "true", WRANGLER_SEND_METRICS: "false" } });
let runtimeLog = "";
for (const stream of [runtime.stdout, runtime.stderr]) stream.on("data", (chunk) => { runtimeLog = (runtimeLog + chunk).slice(-12000); });
const running = once(runtime, "exit");
const local = (path, init) => fetch(localURL + path, { ...init, redirect: "manual", signal: AbortSignal.timeout(8000) });
async function wait(check, description, count = 150) {
  for (let i = 0; i < count; i++) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  assert.fail(description);
}
function body(payload, authorization) {
  return { method: "POST", headers: { "content-type": "application/json", ...(authorization && { authorization: "Bearer " + authorization }) },
    body: JSON.stringify(payload) };
}
async function entered(path, payload, authorization, status = 201) {
  const response = await local(path, body(payload, authorization));
  assert.equal(response.status, status, path + " " + (response.ok ? "" : await response.clone().text()));
  return status !== 204 && response.json();
}

const { edge, signIn, call } = homeServiceFixture({ origin: stage });
edge.HOME_PLUGIN_CONNECT = "true";
edge.HOME_ASSETS = assetsFrom(resolve("connector/site"));
edge.DIRECTORY = namespace(ConnectorDirectory, edge);
const uplink = (request) => local(new URL(request.url).pathname + new URL(request.url).search, {
  method: request.method, headers: request.headers, body: request.body, ...(request.body && { duplex: "half" }),
});
const bridgeCalls = [];
const handoffResponses = [];
const invites = Object.fromEntries(["consume", "consumeRoom", "resume", "resumeRoom"].map((method) => [
  method, async (...args) => {
    // The service sees two opaque values and the two configured origins.
    assert.equal(args.length, 4);
    assert.ok(args.slice(0, 2).every((value) => /^[a-f0-9]{64}$/.test(value)));
    assert.deepEqual(args.slice(2), [stage, east]);
    const response = await local("/__walk/invite", body({ method, args }));
    assert.equal(response.status, 200, method);
    const result = await response.json();
    bridgeCalls.push({ method, result });
    return result;
  },
]));
edge.CONNECTOR_WORKSPACES = { east: { name: "Review inn", origin: east, binding: "INN_EAST", home_invite_binding: "INN_EAST_HOME" } };
edge.INN_EAST = { fetch: uplink };
edge.INN_EAST_HOME = invites;

const keyFile = join(fixture, "walk.key");
const certFile = join(fixture, "walk.pem");
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1",
  "-subj", "/CN=review-east.pony.test", "-addext", "subjectAltName=DNS:review-east.pony.test,DNS:app-stage.prancingpony.chat"], { stdio: "ignore" });
let proxyError;
const routes = new Map([[new URL(stage).host, (request) => connector.fetch(request, edge)], [new URL(east).host, uplink]]);
const server = createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, async (asked, sent) => {
  const handler = routes.get(asked.headers.host);
  if (!handler || asked.url.startsWith("/__walk/")) { sent.writeHead(404).end(); return; }
  try {
    const chunks = [];
    for await (const chunk of asked) chunks.push(chunk);
    const headers = new Headers(asked.headers);
    headers.set("cf-connecting-ip", "203.0.113.60");
    headers.set("accept-encoding", "identity");
    if (asked.headers.host === new URL(east).host) assert.doesNotMatch(headers.get("cookie") ?? "", /__Host-pony-home=/);
    const request = new Request("https://" + asked.headers.host + asked.url, {
      method: asked.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    const response = await handler(request);
    if (asked.headers.host === new URL(stage).host && asked.url === "/api/home/invite") {
      handoffResponses.push({ method: asked.method, status: response.status, data: await response.clone().json() });
    }
    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete("content-encoding");
    responseHeaders.delete("content-length");
    sent.writeHead(response.status, Object.fromEntries(responseHeaders));
    sent.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    proxyError = error.message;
    sent.writeHead(500).end();
  }
});
server.on("upgrade", (_request, socket) => socket.end("HTTP/1.1 404 Not Found\r\n\r\n"));
let chrome;
let phase = "starting the packaged Workerd inn";
let tab;

try {
  await wait(async () => {
    assert.equal(runtime.exitCode, null, phase);
    return (await local("/api/info").catch(() => null))?.ok;
  }, phase, 180);
  await entered("/__walk/client", { clientId: STAGING_CLIENT, name: "Pony staging",
    redirectUris: [stage + "/workspaces/callback"] }, null, 204);
  await entered("/api/rooms", { name: "review", visibility: "private" }, keeper);
  await entered("/api/rooms", { name: "control", visibility: "public" }, keeper);
  const { key: writer } = await entered("/api/keys", { label: "walk-writer", rooms: ["review"] }, keeper);
  const { as } = await entered("/api/hello", { name: "walk-writer" }, writer, 200);
  for (let count = 1; count <= 16; count++) {
    await entered("/api/rooms/review/messages", { as, body: "Package room history " + count }, writer);
  }
  const invitation = await entered("/api/invites", { only: "review", uses: 1 }, keeper);
  const invitationHTML = await local("/join/" + invitation.code, { headers: { accept: "text/html" } });
  assert.match(invitationHTML.headers.get("content-type"), /text\/html/);
  assert.match(await invitationHTML.text(), /id="homeInvite"/);
  const agentInvitation = await entered("/api/invites", { rooms: ["review"], uses: 1 }, keeper);
  const owner = await signIn("room-walk@example.test");
  assert.equal((await call("account/profile", owner.cookie, { handle: "room-walk-owner" })).status, 200);
  const store = edge.DIRECTORY.get("directory");
  const installation = "app-" + "4".repeat(20);
  const now = Date.now(), expires = now + 600_000;
  store.keepGrant({ label: installation, clientId: "https://agent.example.test/client.json", resource: stage + "/mcp", now });
  store.issueGrantTokens({ label: installation, accessHash: "fixture-access", refreshHash: "fixture-refresh",
    accessExpiresAt: expires, refreshExpiresAt: expires, now });
  store.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", installation, "fixture-browser", "Fixture agent", expires);
  store.sql.exec(`INSERT INTO connector_agent_signins
    (request, browser, installation, app, back, expires, account, choice, approved, firstCheckInAt)
    VALUES ('fixture', 'fixture-browser', ?, 'Fixture agent', ?, ?, ?, ?, 1, ?)`,
  installation, stage, expires, owner.accountId, JSON.stringify({ agent: "room-walk-agent", name: "Room walk agent" }), now);

  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const destination = "127.0.0.1:" + server.address().port;
  chrome = await openChrome(() => {}, ["--ignore-certificate-errors", "--no-proxy-server",
    "--host-resolver-rules=" + [...routes.keys()].map((host) => "MAP " + host + " " + destination).join(",")]);
  const driver = (send) => {
    const cdp = withBrowserCommandDeadline(send, 8000, () => phase);
    async function run(expression, userGesture = false) {
      const reply = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture });
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
      return reply.result.value;
    }
    return {
      cdp, run, click: (selector) => run("document.querySelector(" + JSON.stringify(selector) + ").click()", true),
      go: (url) => cdp("Page.navigate", { url }),
      size: (h = height) => cdp("Emulation.setDeviceMetricsOverride", { width, height: h, mobile: true, deviceScaleFactor: 1 }),
      fill: async (selector, value) => {
        await run("document.querySelector(" + JSON.stringify(selector) + ").focus()");
        await cdp("Input.insertText", { text: value });
      },
      see: async (expression, desc) => {
        try {
          return await wait(() => run(expression).catch(() => false), desc);
        } catch (error) {
          const visible = await run('document.body?.innerText.slice(0, 400) ?? ""').catch(() => "");
          throw new Error(desc + " – visible text: " + visible.replace(/[a-f0-9]{24,}/g, "[fixture id]"), { cause: error });
        }
      },
      shot: async (name) => {
        await cdp("Page.bringToFront");
        await run("document.fonts.ready.then(() => true)");
        const { data } = await cdp("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, name + ".png"), Buffer.from(data, "base64"));
      },
    };
  };
  const inn = driver(chrome.cdp);
  await inn.cdp("Network.setCookie", { name: "__Host-pony-home", value: owner.cookie.split("=")[1],
    url: stage, secure: true, httpOnly: true, sameSite: "Strict" });
  await inn.size();
  phase = "redeeming a keeper-issued invitation in Chrome";
  await inn.go(east + "/join/" + invitation.code);
  await inn.see('document.querySelector("#comeIn")?.offsetParent && !document.querySelector("#comeIn").disabled', phase);
  await inn.fill("#splashName", "room-walker");
  await inn.click("#comeIn");
  const inRoom = 'document.querySelector("#roomTitle")?.textContent.includes("review") && document.querySelector("#log")?.innerText.includes("Package room history 16")';
  await inn.see(inRoom + ' && document.querySelector("#homeInvite")?.hidden === false', phase);
  await inn.shot("01-invited-room");

  phase = "checking focused composer at a reduced viewport";
  await inn.fill("#text", "unsent draft");
  await inn.size(510);
  assert.equal(await inn.run('document.activeElement.id'), "text");
  assert.equal(await inn.run('document.querySelector("#text").value'), "unsent draft");
  assert.equal(await inn.run('document.documentElement.scrollWidth <= innerWidth'), true);
  await inn.shot("02-focused-reduced-viewport");
  await inn.size();
  phase = "opening My Agents with the real invitation handoff";
  await inn.click("#openInviteHome");
  tab = await tabOpenedAt(chrome.port, (url) => url.startsWith(stage + "/home"));
  const home = driver(tab.cdp);
  await home.size();
  await home.see('!!document.querySelector(\'a[href="/workspaces/owner-review/room"]\')', phase);
  await home.shot("03-home-agents");
  await home.click('a[href="/workspaces/owner-review/room"]');
  const approvalForm = 'form[action="/workspaces/owner-review/room"] button';
  const continueButton = 'a[href^="/workspaces/callback?"]';
  async function backFromConsent(target) {
    await home.see('!!document.querySelector(' + JSON.stringify(target + ", " + continueButton) + ')', phase);
    if (await home.run('!!document.querySelector(' + JSON.stringify(continueButton) + ')')) await home.click(continueButton);
  }
  phase = "cancelling real inn consent and reopening the original room";
  await home.see('!!document.querySelector(' + JSON.stringify(approvalForm) + ')', phase);
  await home.click(approvalForm);
  await home.see('!!document.querySelector("#cancel")', phase);
  await home.click("#cancel");
  const returnLink = 'a[href="' + east + '/?room=review"]';
  await backFromConsent(returnLink);
  await home.see('document.body.innerText.includes("Workspace consent was cancelled")', phase);
  await home.shot("04-cancelled");
  await home.click(returnLink);
  await home.see(inRoom, phase);
  await home.shot("05-return-after-cancel");
  assert.equal(store.sql.exec("SELECT count(*) AS n FROM connector_links").one().n, 0);

  phase = "retrying at the same workspace and approving with a second keeper invitation";
  await home.go(stage + "/workspaces/owner-review/room");
  await home.see('!!document.querySelector(' + JSON.stringify(approvalForm) + ')', phase);
  await home.click(approvalForm);
  await home.see('!!document.querySelector("#approve")', phase);
  await home.fill("#invitation", agentInvitation.code);
  await home.fill("#name", "walk-linked-agent");
  await home.click("#approve");
  await backFromConsent("#roomTitle");
  await home.see(inRoom, phase);
  await home.shot("06-return-after-approval");
  const linked = store.sql.exec("SELECT workspace, origin, nick FROM connector_links").toArray()
    .map(({ workspace, origin, nick }) => ({ workspace, origin, nick }));
  assert.deepEqual(linked, [{ workspace: "east", origin: east, nick: "walk-linked-agent" }]);
  assert.ok(bridgeCalls.some(({ method }) => method === "consumeRoom") && bridgeCalls.some(({ method }) => method === "resumeRoom"));
  assert.equal(proxyError, undefined);
  writeJSON(join(out, "receipt.json"), {
    width, source: readFileSync(join(packageDir, "source-sha"), "utf8").trim(), original: east + "/?room=review",
    cancelled: true, approved: true, linked, bridgeCalls, keyboard: "reduced viewport simulation", existingAgent: "synthetic",
  });
} catch (error) {
  console.error({ phase, proxyError, bridgeCalls, handoffResponses, workerd: runtimeLog.replace(/[a-f0-9]{24,}/g, "[fixture id]") });
  throw error;
} finally {
  tab?.leave();
  await chrome?.close();
  server.closeAllConnections();
  server.close();
  if (runtime.exitCode === null) {
    process.kill(-runtime.pid, "SIGTERM");
    const kill = setTimeout(() => {
      try { process.kill(-runtime.pid, "SIGKILL"); }
      catch (error) { if (error.code !== "ESRCH") throw error; }
    }, 4000);
    try { await running; } finally { clearTimeout(kill); }
  }
}
