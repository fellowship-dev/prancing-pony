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
const out = resolve(process.env.PONY_ROOM_OUT ?? "room-handoff-evidence");
const legacy = process.env.PONY_ROOM_BUILD === "legacy";
const expiredLegacy = process.env.PONY_ROOM_BUILD === "expired-legacy";
const draftLegacy = process.env.PONY_ROOM_BUILD === "draft-legacy";
const helpLegacy = process.env.PONY_ROOM_BUILD === "help-legacy";
const refreshLegacy = process.env.PONY_ROOM_BUILD === "refresh-legacy";
const cacheDraftHelp = helpLegacy || process.env.PONY_ROOM_BUILD === "help-cached";
const width = Number(process.env.PONY_ROOM_WIDTH);
assert.ok([360, 390, 1280].includes(width));
const height = width === 390 ? 844 : 800;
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

const { edge, signIn, call, letters } = homeServiceFixture({ origin: stage });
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
const draftMarker = "private unsent room draft";
let draftRequests = 0;
let proxyError;
const routes = new Map([[new URL(stage).host, (request) => connector.fetch(request, edge)], [new URL(east).host, uplink]]);
const server = createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, async (asked, sent) => {
  const handler = routes.get(asked.headers.host);
  if (!handler || asked.url.startsWith("/__walk/")) { sent.writeHead(404).end(); return; }
  try {
    const chunks = [];
    for await (const chunk of asked) chunks.push(chunk);
    const payload = chunks.length ? Buffer.concat(chunks) : undefined;
    if (asked.url.includes(encodeURIComponent(draftMarker)) ||
        asked.url.includes(draftMarker.replaceAll(" ", "+")) ||
        payload?.includes(draftMarker)) draftRequests++;
    const headers = new Headers(asked.headers);
    headers.set("cf-connecting-ip", "203.0.113.60");
    headers.set("accept-encoding", "identity");
    if (asked.headers.host === new URL(east).host) assert.doesNotMatch(headers.get("cookie") ?? "", /__Host-pony-home=/);
    const request = new Request("https://" + asked.headers.host + asked.url, {
      method: asked.method, headers, body: payload,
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
  await entered("/api/rooms", { name: "control", visibility: "private" }, keeper);
  const { key: writer } = await entered("/api/keys", { label: "walk-writer", rooms: ["review"] }, keeper);
  const { as } = await entered("/api/hello", { name: "walk-writer" }, writer, 200);
  for (let count = 1; count <= 16; count++) {
    await entered("/api/rooms/review/messages", { as, body: "Package room history " + count }, writer);
  }
  const invitation = await entered("/api/invites", { only: "review", uses: 1 }, keeper);
  const ordinary = await entered("/api/invites", { only: "control", uses: 1 }, keeper);
  const invitationHTML = await local("/join/" + invitation.code, { headers: { accept: "text/html" } });
  assert.match(invitationHTML.headers.get("content-type"), /text\/html/);
  assert.match(await invitationHTML.text(), /id="homeInvite"/);
  const agentInvitation = await entered("/api/invites", { rooms: ["review"], uses: 1 }, keeper);
  const owner = await signIn("room-walk@example.test");
  assert.equal((await call("account/profile", owner.cookie, { handle: "room-walk-owner" })).status, 200);
  const store = edge.DIRECTORY.get("directory");
  const installation = "app-" + "4".repeat(20);
  const inventory = (origin) => connector.fetch(new Request(stage + "/workspaces/agents", {
    headers: { cookie: owner.cookie, accept: "application/json", ...(origin && { origin }) },
  }), edge);
  const emptyInventory = await inventory();
  assert.equal(emptyInventory.status, 200);
  assert.deepEqual((await emptyInventory.json()).connections, []);
  const roomInventory = await inventory(east);
  assert.equal(roomInventory.status, 403);
  assert.equal(roomInventory.headers.get("access-control-allow-origin"), null);

  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const destination = "127.0.0.1:" + server.address().port;
  const backCache = cacheDraftHelp ? "--enable-features=BackForwardCache" : "--disable-back-forward-cache";
  chrome = await openChrome(() => {}, ["--ignore-certificate-errors", "--no-proxy-server", backCache,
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
      press: async (selector) => {
        const { x, y } = await run(`(() => {
          const button = document.querySelector(${JSON.stringify(selector)});
          button.scrollIntoView({ block: "nearest", inline: "nearest" });
          const rect = button.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        })()`);
        await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
        await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      },
      go: (url) => cdp("Page.navigate", { url }),
      size: (h = height) => cdp("Emulation.setDeviceMetricsOverride", { width, height: h, mobile: width < 800, deviceScaleFactor: 1 }),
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
  const targets = async () => (await (await fetch("http://127.0.0.1:" + chrome.port + "/json")).json())
    .filter(({ type }) => type === "page");
  const roomsOpen = async () => (await targets()).filter(({ url }) => url.startsWith(east + "/"));
  const homeOpen = async () => (await targets()).filter(({ url }) => url.startsWith(stage + "/"));
  const bridgeLink = 'a[href="/workspaces/owner-review/room"]';
  const returnLink = 'a[href="' + east + '/?room=review"]';
  const inRoom = 'document.querySelector("#roomTitle")?.textContent.includes("review") && document.querySelector("#log")?.innerText.includes("Package room history 16")';
  const inviteVisible = 'document.querySelector("#homeInvite")?.hidden === false';
  const barHidden = '!document.querySelector("#agentInvite")?.offsetParent && !document.body.innerText.includes("Bring your agent to the conversation")';
  const readyToJoin = 'document.querySelector("#comeIn")?.offsetParent && !document.querySelector("#comeIn").disabled';
  async function openHome() {
    await inn.click("#openInviteHome");
    tab = await tabOpenedAt(chrome.port, (url) => url.startsWith(stage + "/home"));
    const home = driver(tab.cdp);
    await home.size();
    return home;
  }
  async function signInFromBrowser(visitor, email) {
    await visitor.see('!!document.querySelector("#home-sign-in-email")', phase);
    await visitor.fill("#home-sign-in-email", email);
    await visitor.click('form:has(#home-sign-in-email) button[type="submit"]');
    await visitor.see('!!document.querySelector("#home-sign-in-code")', phase);
    const code = /\b\d{6}\b/.exec(letters.at(-1).text)[0];
    await visitor.fill("#home-sign-in-code", code);
    await visitor.click('form:has(#home-sign-in-code) button[type="submit"]');
  }
  async function reloadOriginal() {
    const before = await inn.run("performance.timeOrigin");
    await inn.cdp("Page.reload");
    await inn.see("performance.timeOrigin > " + before + " && " + inRoom + " && " + inviteVisible, phase);
  }
  async function singleRoom() {
    await wait(async () => (await targets()).length === 1 && (await roomsOpen())[0]?.id === originalTab, phase);
    await inn.see(inRoom + " && " + inviteVisible, phase);
    tab?.leave();
    tab = undefined;
  }

  await inn.size();
  phase = "clean control: opening an ordinary room deep link";
  await inn.go(east + "/join/" + ordinary.code + "?room=control");
  await inn.see(readyToJoin, phase);
  await inn.fill("#splashName", "ordinary-walker");
  await inn.click("#comeIn");
  await inn.see('document.querySelector("#roomTitle")?.textContent.includes("control")', phase);
  assert.equal(await inn.run(inviteVisible), false);
  const ordinaryDoor = await inn.run('({ key: localStorage.getItem("pony.key"), base: localStorage.getItem("pony.base") })');
  await inn.shot("00-ordinary-room");
  await inn.cdp("Storage.clearDataForOrigin", { origin: east, storageTypes: "all" });

  phase = "redeeming a keeper-issued invitation in Chrome";
  await inn.go(east + "/join/" + invitation.code);
  await inn.see(readyToJoin, phase);
  await inn.fill("#splashName", "room-walker");
  await inn.click("#comeIn");
  await inn.see(inRoom + " && " + inviteVisible, phase);
  assert.equal(await inn.run(barHidden), true);
  const [{ id: originalTab }] = await roomsOpen();
  await inn.shot("01-invited-room");

  phase = "checking the focused room composer and its history";
  await inn.fill("#text", "unsent draft");
  if (width < 800) await inn.size(510);
  assert.equal(await inn.run('document.activeElement.id'), "text");
  assert.equal(await inn.run('document.querySelector("#text").value'), "unsent draft");
  assert.equal(await inn.run('document.documentElement.scrollWidth <= innerWidth'), true);
  await inn.shot("02-focused-composer");
  await inn.size();

  phase = "signing in to Home with zero agents";
  let home = await openHome();
  await signInFromBrowser(home, "room-walk@example.test");
  await home.see('!!document.querySelector(' + JSON.stringify(bridgeLink) + ')', phase);
  await home.see('document.body.innerText.includes("Connect your first agent")', phase);
  assert.equal(await inn.run(barHidden), true);
  await home.shot("03-home-agents");

  phase = "returning from room review with zero agents";
  await home.click(bridgeLink);
  await home.see('document.body.innerText.includes("There are no connected management agents.")', phase);
  await home.click(returnLink);
  if (legacy) {
    await home.see(inRoom, phase);
    assert.equal(await home.run(inviteVisible), false);
    await inn.click("#openInviteHome");
    assert.equal((await roomsOpen()).length, 2, "the original opener still focuses the duplicate room");
    assert.equal((await homeOpen()).length, 0, "Continue cannot get to Home while the duplicate is open");
    await home.shot("04-legacy-duplicate");
    writeJSON(join(out, "receipt.json"), { width, legacy: true, roomTabs: 2, homeTabs: 0, oldFailureReproduced: true });
  } else {
    await singleRoom();
    await inn.shot("04-return-after-review");
    phase = "reloading the original room and opening Home again";
    await reloadOriginal();
    home = await openHome();
    await home.see('!!document.querySelector(' + JSON.stringify(bridgeLink) + ')', phase);
    assert.equal((await roomsOpen()).length, 1);
    assert.equal((await homeOpen()).length, 1);
    await home.shot("05-home-after-room-reload");
    phase = "returning from the existing Home popup after the opener reloads";
    await reloadOriginal();
    await home.click(bridgeLink);
    await home.see('!!document.querySelector(' + JSON.stringify(returnLink) + ')', phase);
    await home.click(returnLink);
    await singleRoom();
    home = await openHome();

    // The hosted regression above uses the empty account. Consent tests below
    // use a provisioned synthetic management agent and a separate invitation.
    const now = Date.now(), expires = now + 600_000;
    store.keepGrant({ label: installation, clientId: "https://agent.example.test/client.json", resource: stage + "/mcp", now });
    store.issueGrantTokens({ label: installation, accessHash: "fixture-access", refreshHash: "fixture-refresh",
      accessExpiresAt: expires, refreshExpiresAt: expires, now });
    store.sql.exec("INSERT INTO connector_installations VALUES (?, ?, ?, ?)", installation, "fixture-browser", "Fixture agent", expires);
    store.sql.exec(`INSERT INTO connector_agent_signins
      (request, browser, installation, app, back, expires, account, choice, approved, firstCheckInAt)
      VALUES ('fixture', 'fixture-browser', ?, 'Fixture agent', ?, ?, ?, ?, 1, ?)`,
    installation, stage, expires, owner.accountId, JSON.stringify({ agent: "room-walk-agent", name: "Room walk agent" }), now);

    const approvalForm = 'form[action="/workspaces/owner-review/room"] button';
    const continueButton = 'a[href^="/workspaces/callback?"]';
    const clickIfContinuation = async (popup) => {
      if (await popup.run('!!document.querySelector(' + JSON.stringify(continueButton) + ')')) {
        await popup.click(continueButton);
      }
    };
    phase = "cancelling real inn consent and reopening the original room";
    await home.go(stage + "/workspaces/owner-review/room");
    await home.see('!!document.querySelector(' + JSON.stringify(approvalForm) + ')', phase);
    await home.click(approvalForm);
    await home.see('!!document.querySelector("#cancel")', phase);
    await home.click("#cancel");
    await home.see('!!document.querySelector(' + JSON.stringify(returnLink + ", " + continueButton) + ')', phase);
    await clickIfContinuation(home);
    await home.see('document.body.innerText.includes("Workspace consent was cancelled")', phase);
    await home.shot("06-cancelled");
    await home.click(returnLink);
    await singleRoom();
    assert.equal(store.sql.exec("SELECT count(*) AS n FROM connector_links").one().n, 0);

    phase = "approving on retry and returning to the only room tab";
    home = await openHome();
    await home.see('!!document.querySelector(' + JSON.stringify(bridgeLink) + ')', phase);
    await home.click(bridgeLink);
    await home.see('!!document.querySelector(' + JSON.stringify(approvalForm) + ')', phase);
    await home.click(approvalForm);
    await home.see('!!document.querySelector("#approve")', phase);
    await home.fill("#invitation", agentInvitation.code);
    await home.fill("#name", "walk-linked-agent");
    await home.click("#approve");
    await wait(async () => (await targets()).length === 1 ||
      await home.run('!!document.querySelector(' + JSON.stringify(continueButton) + ')').catch(() => false), phase);
    if ((await homeOpen()).length) await clickIfContinuation(home);
    await singleRoom();
    await inn.shot("07-return-after-approval");
    const linked = store.sql.exec("SELECT workspace, origin, nick FROM connector_links").toArray()
      .map(({ workspace, origin, nick }) => ({ workspace, origin, nick }));
    assert.deepEqual(linked, [{ workspace: "east", origin: east, nick: "walk-linked-agent" }]);
    assert.ok(bridgeCalls.some(({ method }) => method === "consumeRoom") && bridgeCalls.some(({ method }) => method === "resumeRoom"));
    assert.equal(proxyError, undefined);
    const activeInventory = await inventory();
    assert.equal(activeInventory.status, 200);
    assert.equal((await activeInventory.json()).connections.some((one) => one.installation === installation && one.status === "Connected"), true);
    assert.equal(await inn.run(barHidden), true);

    phase = "opening My Agents after receipt cleanup and a reload of the review seat";
    await entered("/__walk/expire", {}, null, 204);
    assert.deepEqual(await (await call("invite", owner.cookie)).json(), { selection: null });
    if (helpLegacy) {
      // Only the old clear/Back replay controls incidental room-list responses.
      await inn.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
        if (location.origin === ${JSON.stringify(east)}) {
          const send = fetch.bind(window);
          window.fetch = async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input, location.href);
            if (url.origin !== location.origin || url.pathname !== "/api/rooms" || init?.method !== "GET") return send(input, init);
            const requested = window.walkRequestedRoomRefresh;
            const ignoreIncidentalRead = () => {
              if (window.walkControlsRoomRefresh && !requested) throw new DOMException("The walk controls room refresh", "AbortError");
            };
            ignoreIncidentalRead();
            const response = await send(input, init);
            await response.clone().arrayBuffer();
            ignoreIncidentalRead();
            return response;
          };
        }
      ` });
    }
    await reloadOriginal();
    await inn.see(inRoom + ' && document.querySelector("#openInviteHome")?.textContent === "Open My Agents"', phase);
    assert.equal(await inn.run(barHidden), true);
    await inn.shot("08-expired-review-seat");

    phase = "opening an expired review seat with saved Codex setup from a previous visit";
    const email = "expired-room-walk@example.test";
    const expiredOwner = await signIn(email, "203.0.113.61");
    assert.equal((await call("account/profile", expiredOwner.cookie, { handle: "expired-room-owner" })).status, 200);
    const started = await call("agents/start", expiredOwner.cookie, { runtime: "codex", name: "Expired Codex" });
    assert.equal(started.status, 200);
    const connectorCookie = started.headers.get("set-cookie").split(";")[0];
    store.sql.exec("UPDATE connector_home_starts SET expires = ? WHERE accountId = ?", Date.now() - 1000, expiredOwner.accountId);
    await inn.cdp("Network.deleteCookies", { name: "__Host-pony-home", url: stage });
    const installedCookie = await inn.cdp("Network.setCookie", {
      name: "__Host-pony-connector", value: connectorCookie.split("=")[1],
      url: stage, secure: true, httpOnly: true, sameSite: "Lax",
    });
    assert.equal(installedCookie.success, true);

    const onMyAgents = 'location.origin === ' + JSON.stringify(stage) + ' && document.body.innerText.includes("My Agents")';
    const expiredDialog = 'document.querySelector("dialog[open]")?.innerText.includes("Approval link expired.")';
    const findButton = (label) => `[...document.querySelectorAll('main button')].find(button =>
      (button.getAttribute("aria-label") || button.textContent.trim()) === ${JSON.stringify(label)})`;
    const connect = findButton("Connect an agent");
    const resume = findButton("Resume setup for Expired Codex");
    const expiredList = `!!(${connect}) && !!(${resume}) && !document.querySelector("dialog[open]")`;
    await inn.click("#openInviteHome");
    await signInFromBrowser(inn, email);
    await inn.see(onMyAgents, phase);
    assert.deepEqual((await targets()).map(({ id }) => id), [originalTab]);
    assert.equal(await inn.run("location.search"), "?pane=agents");
    if (expiredLegacy) {
      await inn.see(expiredDialog, phase);
      await inn.shot("09-old-home-auto-opens-expired");
    } else {
      await inn.see(expiredList, phase);
      await inn.shot("09-home-after-expiry");
      await inn.run(`(${resume}).click()`);
      await inn.see(expiredDialog, phase);
      await inn.shot("10-explicit-resume-expired");
    }
    await inn.click('dialog[open] button[aria-label="Close setup"]');
    await inn.see(expiredList, phase);
    const backInReview = inRoom + ' && document.querySelector("#openInviteHome")?.textContent === "Open My Agents"';
    async function backToReview() {
      const history = await inn.cdp("Page.getNavigationHistory");
      await inn.cdp("Page.navigateToHistoryEntry", { entryId: history.entries[history.currentIndex - 1].id });
      await inn.see(backInReview, phase);
    }
    await backToReview();
    await inn.click("#openInviteHome");
    await inn.see(onMyAgents, phase);
    await inn.see(expiredLegacy ? expiredDialog : expiredList, phase);
    assert.deepEqual((await targets()).map(({ id }) => id), [originalTab]);
    await inn.shot(expiredLegacy ? "11-old-home-reopens-expired" : "11-home-after-close-back-reentry");

    if (!expiredLegacy) {
      phase = "valid Codex setup still resumes after reload";
      const fresh = await call("agents/start", expiredOwner.cookie + "; " + connectorCookie, { runtime: "codex", name: "Valid Codex" });
      assert.equal(fresh.status, 200);
      const before = await inn.run("performance.timeOrigin");
      await inn.cdp("Page.reload");
      await inn.see(`performance.timeOrigin > ${before} && document.querySelector("dialog[open]")?.innerText.includes("Waiting for the agent app")`, phase);
      assert.equal(await inn.run(expiredDialog), false);
      await inn.shot("12-valid-setup-resumes");

      phase = "returning from valid setup to the original review room";
      await backToReview();
      const value = 'document.querySelector("#text").value';
      const homeHelp = 'document.querySelector("#homeInviteWhat").textContent';
      const liveHelp = 'document.querySelector("#homeInviteWhat").getAttribute("aria-live")';
      const normalHelp = "Manage your agents in Pony Home.";
      const draftWarning = "Finish or clear your draft before opening My Agents.";
      const backspace = async () => {
        for (const type of ["keyDown", "keyUp"]) {
          await inn.cdp("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
        }
      };
      assert.equal(await inn.run(value), "");
      assert.equal(await inn.run(homeHelp), normalHelp);
      const draftReturns = [];
      const helpAfterRefresh = [];
      if (helpLegacy) await inn.run("window.walkControlsRoomRefresh = true");
      const refreshRoom = () => inn.run(`new Promise((done) => {
        const button = document.querySelector("#openInviteHome");
        const updated = new MutationObserver(() => {
          updated.disconnect();
          done(${homeHelp});
        });
        updated.observe(button, { childList: true });
        window.walkRequestedRoomRefresh = true;
        try {
          document.dispatchEvent(new Event("visibilitychange"));
        } finally {
          window.walkRequestedRoomRefresh = false;
        }
      })`);
      const emptyBox = 'const box = document.querySelector("#text"); box.value = ""; box.dispatchEvent(new InputEvent("input", { bubbles: true }));';
      const legacyDraft = draftMarker + " for both returns";
      if (draftLegacy) await inn.fill("#text", legacyDraft);
      for (let trip = 1; trip <= 2; trip++) {
        const draft = draftLegacy ? legacyDraft : draftMarker + " " + trip;
        phase = "typing a draft before Open My Agents, attempt " + trip;
        if (!draftLegacy) {
          await inn.cdp("Page.bringToFront");
          assert.equal(await refreshRoom(), normalHelp);
          await inn.fill("#text", draft);
        }
        assert.equal(await inn.run(value), draft);
        await inn.run('document.querySelector("#text").focus()');
        assert.equal(await inn.run('document.activeElement.id'), "text");
        const roomDocument = await inn.run("performance.timeOrigin");
        let immediateHelp;
        if (helpLegacy) immediateHelp = await inn.run(`document.querySelector("#openInviteHome").click(); ${homeHelp}`, true);
        else await inn.press("#openInviteHome");

        if (draftLegacy) {
          phase = "returning with Back after the old route left with a draft, attempt " + trip;
          await inn.see(onMyAgents, phase);
          await backToReview();
          assert.ok(await inn.run("performance.timeOrigin") > roomDocument, "Back must load a fresh room document");
          draftReturns.push({ preserved: await inn.run(value) === draft, focus: await inn.run('document.activeElement.id') || "body" });
          await inn.shot("13-old-back-with-draft-" + trip);
        } else {
          assert.equal(await inn.run(backInReview), true);
          assert.equal(await inn.run(value), draft);
          assert.equal(await inn.run('document.activeElement.id'), "text");
          assert.equal(await inn.run("performance.timeOrigin"), roomDocument);
          assert.equal(helpLegacy ? immediateHelp : await inn.run(homeHelp), draftWarning);
          assert.equal(await inn.run(liveHelp), "polite");
          assert.equal(await inn.run(barHidden), true);
          assert.equal(await inn.run(`JSON.stringify({ history: history.state, local: { ...localStorage }, session: { ...sessionStorage } }).includes(${JSON.stringify(draftMarker)})`), false);
          phase = "refreshing the room with the blocked draft still present, attempt " + trip;
          const afterRefresh = await refreshRoom();
          assert.equal(afterRefresh, helpLegacy || refreshLegacy ? normalHelp : draftWarning);
          assert.equal(await inn.run(value), draft);
          assert.equal(await inn.run('document.activeElement.id'), "text");
          helpAfterRefresh.push(afterRefresh);
          const recordCachedReturn = `window.draftHelpOnBack = undefined; addEventListener("pageshow", (event) => {
            window.draftHelpOnBack = { persisted: event.persisted, help: ${homeHelp} };
          }, { once: true });`;
          if (helpLegacy) {
            phase = "replaying the archived clear-and-Back warning after a controlled refresh, attempt " + trip;
            const oldHelp = await inn.run(`(() => {
              const button = document.querySelector("#openInviteHome");
              const box = document.querySelector("#text");
              button.click();
              const blocked = ${homeHelp};
              box.setRangeText("", 1, box.value.length, "end");
              box.dispatchEvent(new InputEvent("input", { bubbles: true }));
              const partial = { value: box.value, help: ${homeHelp} };
              box.setRangeText("", 0, 1, "end");
              box.dispatchEvent(new InputEvent("input", { bubbles: true }));
              const cleared = { value: box.value, help: ${homeHelp}, live: ${liveHelp} };
              ${recordCachedReturn}
              button.click();
              return { blocked, partial, cleared };
            })()`, true);
            assert.deepEqual(oldHelp, {
              blocked: draftWarning,
              partial: { value: draft[0], help: draftWarning },
              cleared: { value: "", help: draftWarning, live: "polite" },
            });
          } else {
            if (refreshLegacy) {
              await inn.press("#openInviteHome");
              assert.equal(await inn.run(homeHelp), draftWarning);
            }
            await inn.shot("13-draft-kept-" + trip);
            phase = "deleting the last draft character before opening My Agents, attempt " + trip;
            await inn.run('(() => { const box = document.querySelector("#text"); box.setSelectionRange(1, box.value.length); })()');
            await backspace();
            assert.equal(await inn.run(value), draft[0]);
            assert.equal(await inn.run(homeHelp), draftWarning);
            await backspace();
            assert.equal(await inn.run(value), "");
            assert.equal(await inn.run(homeHelp), normalHelp);
            assert.equal(await inn.run(liveHelp), "polite");
            await inn.shot("14-help-before-navigation-" + trip);
            if (cacheDraftHelp) await inn.run(recordCachedReturn);
            phase = "returning to the original review room with an empty composer, attempt " + trip;
            await inn.click("#openInviteHome");
          }
          await inn.see(onMyAgents, phase);
          assert.deepEqual((await targets()).map(({ id }) => id), [originalTab]);
          await backToReview();
          if (cacheDraftHelp) {
            await inn.see("!!window.draftHelpOnBack", phase);
            assert.equal(await inn.run("performance.timeOrigin"), roomDocument);
            assert.deepEqual(await inn.run("window.draftHelpOnBack"), { persisted: true, help: helpLegacy ? draftWarning : normalHelp });
          } else {
            assert.ok(await inn.run("performance.timeOrigin") > roomDocument, "Back must load a fresh room document");
          }
          assert.equal(await inn.run(value), "");
          if (!helpLegacy) assert.equal(await inn.run(homeHelp), normalHelp);
          await inn.shot("15-back-with-empty-composer-" + trip);
        }
      }
      assert.equal(draftRequests, 0, "a draft must never leave the composer");
      if (!draftLegacy) {
        writeJSON(join(out, "draft-refresh.json"), { width, helpAfterRefresh, draftRequests });
        console.log("Draft help through room refresh " + JSON.stringify({ width, helpAfterRefresh }));
      }
      if (cacheDraftHelp) {
        const result = { width, cachedReturns: 2, emptyHelp: helpLegacy ? draftWarning : normalHelp, draftRequests };
        writeJSON(join(out, "draft-help.json"), result);
        console.log("Cached draft help " + JSON.stringify(result));
      } else {
        if (draftLegacy) {
          assert.deepEqual(draftReturns, [
            { preserved: true, focus: "text" },
            { preserved: true, focus: "text" },
          ]);
        } else {
          phase = "keeping a fresh draft in review before switching seats";
          await inn.fill("#text", draftMarker + " before seat change");
          await inn.press("#openInviteHome");
          assert.equal(await inn.run(value), draftMarker + " before seat change");
          await inn.run(emptyBox);
        }
        phase = "checking Back with the ordinary seat selected while Home is open";
        await inn.press("#openInviteHome");
        await inn.see(onMyAgents, phase);
        const seatStorage = east + "/api/info";
        const { targetId } = await inn.cdp("Target.createTarget", { url: seatStorage });
        tab = await tabOpenedAt(chrome.port, (url) => url === seatStorage);
        const other = driver(tab.cdp);
        await other.see('location.href === ' + JSON.stringify(seatStorage), phase);
        assert.equal(await other.run(`(() => {
          const door = ${JSON.stringify(ordinaryDoor)};
          localStorage.setItem("pony.key", door.key);
          localStorage.setItem("pony.base", door.base);
          return localStorage.getItem("pony.key") === door.key && localStorage.getItem("pony.base") === door.base;
        })()`), true);
        await inn.cdp("Target.closeTarget", { targetId });
        tab.leave();
        tab = undefined;
        const history = await inn.cdp("Page.getNavigationHistory");
        await inn.cdp("Page.navigateToHistoryEntry", { entryId: history.entries[history.currentIndex - 1].id });
        await inn.see('document.querySelector("#roomTitle")?.textContent.includes("control") && document.querySelector("#me")?.textContent.includes("ordinary-walker")', phase);
        assert.equal(await inn.run(value), draftLegacy ? legacyDraft : "");
        assert.equal(await inn.run(inviteVisible), false);
        assert.equal(await inn.run(barHidden), true);
        assert.equal(draftRequests, 0);
        await inn.shot(draftLegacy ? "15-old-back-as-other-seat" : "15-other-seat-empty");
        const result = { width, draftReturns, ordinarySeatReceivedDraft: draftLegacy, draftRequests };
        writeJSON(join(out, "draft-replay.json"), result);
        console.log((draftLegacy ? "Old draft results " : "Fixed draft results ") + JSON.stringify(result));
      }
    }

    writeJSON(join(out, "receipt.json"), {
      width, source: readFileSync(join(packageDir, "source-sha"), "utf8").trim(), original: east + "/?room=review",
      ordinaryRoomHidden: true, roomTabsAfterReturn: 1, homeAfterReload: true, zeroAgentReview: true,
      cancelled: true, approved: true, linked, bridgeCalls, expiredRouteInOriginalTab: true,
      expiredSetup: expiredLegacy ? "auto-open reproduced at sign-in and after reentry" : "explicit Resume only, valid setup still resumes",
      inventory: { verifiedZeroOnHome: true, verifiedActiveOnHome: true, crossOriginDenied: true, roomBarHidden: true },
      draft: expiredLegacy ? "not exercised" : draftLegacy ? "restored on both returns and exposed to the other seat" : cacheDraftHelp ? "see draft-help.json" : "kept in room twice, empty composer returned uncached twice, no request or ordinary-seat leak",
      keyboard: width < 800 ? "reduced viewport simulation" : "desktop",
    });
  }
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
