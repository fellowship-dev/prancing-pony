import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { openChrome, tabOpenedAt } from "./browser.mjs";
import { namespace } from "./inn.mjs";
import { codexCallback, codexClient, codexMetadata } from "./fixtures/codex-cimd.mjs";
import { homeServiceFixture, origin as homeOrigin } from "./fixtures/home-service.mjs";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";

const CLIENT = "https://client.pony.test/metadata";
const INN = "https://east.pony.test";
const nativeFetch = globalThis.fetch;
const productionHome = "https://app.prancingpony.chat";
const stagingHome = "https://app-stage.prancingpony.chat";
const productionStart = "https://prancingpony.chat/start";
const homeHosts = [stagingHome, productionHome];
let fixtureHomeCookie;
const reached = [];
const callbacks = [];
const agentPosts = [];
const privateHomeRequests = [];
const workspaceReviews = [];
let launch;
let clientProof;
let checkedIn;
const server = createServer(async (request, outgoing) => {
  try {
    const address = new URL(env.CONNECTOR_ORIGIN + request.url);
    if (address.pathname.startsWith("/api/home/") && !address.pathname.startsWith("/api/home/account/")) {
      privateHomeRequests.push(address.pathname);
    }
    if (address.pathname === "/api/home/account/workspaces/review") workspaceReviews.push(request.headers.origin);
    if (address.pathname === "/fixture-plugin") {
      outgoing.writeHead(200, { "content-type": "text/html" });
      outgoing.end(`<button>Authenticate</button><script>document.querySelector('button').onclick =
        () => location.assign(${JSON.stringify(launch)});</script>`);
      return;
    }
    if (address.pathname === "/callback") {
      const authCode = address.searchParams.get("code");
      callbacks.push({ host: request.headers.host, state: address.searchParams.get("state"), issuer: address.searchParams.get("iss"),
        code: /^pony_ac_[a-f0-9]{64}$/.test(authCode) });
      const exchange = await connector.fetch(new Request(env.CONNECTOR_ORIGIN + "/oauth/token", {
        method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: codexClient,
          redirect_uri: clientProof.callback, code_verifier: clientProof.verifier, resource: env.CONNECTOR_ORIGIN + "/mcp", code: authCode }),
      }), env);
      assert.equal(exchange.status, 200);
      const { access_token: access } = await exchange.json();
      const checked = await connector.fetch(new Request(env.CONNECTOR_ORIGIN + "/mcp", {
        method: "POST", headers: { authorization: "Bearer " + access, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "connection_status", arguments: {} } }),
      }), env);
      const { result } = await checked.json();
      assert.equal(result.isError, undefined);
      checkedIn = JSON.parse(result.content[0].text);
      outgoing.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      outgoing.end("<h1>Runtime callback received</h1>");
      return;
    }
    const body = [];
    for await (const part of request) body.push(part);
    const headers = new Headers(request.headers);
    headers.set("cf-connecting-ip", "203.0.113.9");
    const answer = await connector.fetch(new Request(env.CONNECTOR_ORIGIN + request.url, {
      method: request.method, headers, body: body.length ? Buffer.concat(body) : undefined,
    }), env);
    if (request.url === "/workspaces/connect") reached.push({
      origin: request.headers.origin, status: answer.status, location: answer.headers.get("location"),
    });
    if (request.method === "POST" && address.pathname === "/workspaces/agent") agentPosts.push(answer.status);
    outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
    outgoing.end(Buffer.from(await answer.arrayBuffer()));
  } catch {
    outgoing.writeHead(500);
    outgoing.end();
  }
});

server.on("upgrade", (request, socket) => {
  privateHomeRequests.push(new URL(request.url, "http://localhost").pathname + " (upgrade)");
  socket.destroy();
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const local = "http://127.0.0.1:" + server.address().port;
const env = {
  CONNECTOR_ORIGIN: local, INN_NAME: "Pony",
  CONNECTOR_WORKSPACES: { east: { name: "East test inn", origin: INN, binding: "INN_EAST" } },
  INN_EAST: { fetch() { throw new Error("This browser check stops at the inn’s authorization page."); } },
};
env.DIRECTORY = namespace(ConnectorDirectory, env);
globalThis.fetch = (address, options) => String(address) === CLIENT
  ? Promise.resolve(Response.json({ client_id: CLIENT, client_name: "Fixture app", redirect_uris: [local + "/return"] }))
  : String(address) === codexClient ? Promise.resolve(Response.json(codexMetadata)) : nativeFetch(address, options);

const HANDOFF = { type: "pony-home-invite", receipt: "c".repeat(64), attempt: "d".repeat(64) };
const workspaceTabFixture = () => `<!doctype html><title>East test inn</title><button>Continue to The Prancing Pony</button><script>
  let opened;
  addEventListener("message", (event) => {
    if (location.pathname === "/join/fixture" && event.source === opened && event.origin === ${JSON.stringify(local)} && event.data?.type === "pony-home-ready") opened.postMessage(${JSON.stringify(HANDOFF)}, event.origin);
  });
  document.querySelector("button").onclick = () => { opened = window.open(${JSON.stringify(local + "/home?workspace=")} + encodeURIComponent(location.origin), "_blank"); };
</script>`;
const { cdp, close, port } = await openChrome(async (message, tell) => {
  if (message.method !== "Fetch.requestPaused") return;
  const { requestId, request } = message.params;
  const address = new URL(request.url);
  if (homeHosts.includes(address.origin)) {
    const fixture = request.method === "GET" && fixtureHomeCookie
      ? await nativeFetch(local + address.pathname + address.search, {
          headers: { cookie: fixtureHomeCookie, accept: request.headers.Accept ?? "*/*" }, redirect: "manual",
        }).catch(() => null)
      : null;
    tell("Fetch.fulfillRequest", {
      requestId, responseCode: fixture?.status ?? 403,
      ...(fixture ? {
        responseHeaders: [...fixture.headers].filter(([name]) => !["connection", "transfer-encoding"].includes(name))
          .map(([name, value]) => ({ name, value })),
        body: Buffer.from(await fixture.arrayBuffer()).toString("base64"),
      } : {}),
    });
    return;
  }
  if (address.origin === new URL(productionStart).origin) {
    tell("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    return;
  }
  const fixture = [INN + "/join/fixture", INN + "/join/silent"].includes(message.params.request.url);
  tell("Fetch.fulfillRequest", { requestId: message.params.requestId, responseCode: 200,
    ...(fixture ? { responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }] } : {}),
    body: Buffer.from(fixture ? workspaceTabFixture() : "Inn reached").toString("base64") });
}, [`--host-resolver-rules=${[...homeHosts, new URL(productionStart).origin].map(origin => "MAP " + new URL(origin).hostname + " ~NOTFOUND").join(", ")}`]);
try {
  await cdp("Fetch.enable", { patterns: [INN, ...homeHosts, new URL(productionStart).origin].map(origin => ({ urlPattern: origin + "/*" })) });
  const evaluate = async (tab, expression) => {
    try {
      return (await tab("Runtime.evaluate", { expression, returnByValue: true })).result.value;
    } catch (error) {
      if (!/Inspected target navigated|Cannot find context|Execution context was destroyed/.test(error.message)) throw error;
      return undefined;
    }
  };
  const call = (expression) => evaluate(cdp, expression);
  for (const [name, width, height] of [["desktop", 1280, 800], ["phone", 390, 844]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: name === "phone" });
    const params = new URLSearchParams({
      client_id: CLIENT, redirect_uri: local + "/return", response_type: "code", code_challenge_method: "S256",
      code_challenge: "A".repeat(43), resource: local + "/mcp", scope: "inn",
    });
    await cdp("Page.navigate", { url: local + "/oauth/authorize?" + params });
    let ready = false;
    for (let attempt = 0; attempt < 100 && !ready; attempt++) {
      ready = await call("document.querySelector('form button')?.textContent === 'East test inn'");
      if (!ready) await wait(50);
    }
    assert.ok(ready, name + " opens the workspace chooser");
    assert.equal(await call("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.match(await call("document.body.textContent"), /Fixture app.*Approval returns you to 127\.0\.0\.1/s);
    const screenshot = await cdp("Page.captureScreenshot");
    writeFileSync("release/approval-" + name + ".png", Buffer.from(screenshot.data, "base64"));
    await call("document.querySelector('form button').click()");
    for (let attempt = 0; attempt < 100 && reached.length === (name === "desktop" ? 0 : 1); attempt++) await wait(50);
    const evidence = reached.at(-1);
    assert.equal(reached.length, name === "desktop" ? 1 : 2);
    assert.equal(evidence?.origin, local, name + " preserves the same-origin form");
    assert.equal(evidence?.status, 303);
    assert.equal(new URL(evidence.location).origin, INN);
    console.log(name + " approval form reached the selected inn with the correct browser Origin");
  }
  env.HOME_PLUGIN_CONNECT = env.HOME_SIGNUP_ONLY = "true";
  const { edge, env: homeEnv, signIn, call: homeCall, letters, directory } = homeServiceFixture();
  const other = await signIn("other@example.test");
  const returning = await signIn("returning@example.test");
  assert.equal((await homeCall("account/profile", other.cookie, { handle: "other" })).status, 200);
  assert.equal((await homeCall("account/profile", returning.cookie, { handle: "returning" })).status, 200);
  directory.registerHomeAgent(other.accountId, "other-fixture", "agent-other", "Other account’s agent", "other");
  directory.registerHomeAgent(returning.accountId, "returning-fixture", "agent-returning", "Returning agent", "other");
  let afterVerification;
  let failSessionOnce = false;
  const toHome = (request) => {
    const url = new URL(request.url);
    const forwarded = new Request(homeOrigin + url.pathname + url.search, request);
    if (forwarded.headers.get("origin") === local) forwarded.headers.set("origin", homeOrigin);
    return forwarded;
  };
  env.HOME_BROWSER = {
    async browser(request, network) {
      const action = new URL(request.url).pathname.split("/").at(-1);
      if (action === "session" && afterVerification) await afterVerification;
      if (action === "session" && failSessionOnce) {
        failSessionOnce = false;
        return new Response(null, { status: 503 });
      }
      return edge.HOME_BROWSER.browser(toHome(request), network);
    },
    agentInventory: (request) => edge.HOME_BROWSER.agentInventory(toHome(request)),
    connectOwner: (request, installation) => edge.HOME_BROWSER.connectOwner(toHome(request), installation),
    retainConnectAgent: (binding) => edge.HOME_BROWSER.retainConnectAgent(binding),
    releaseSeatLink: (account, installation) => edge.HOME_BROWSER.releaseSeatLink(account, installation),
    workspaceAccountHashes: (request, origins) => edge.HOME_BROWSER.workspaceAccountHashes(toHome(request), origins),
    workspaceLinkAttempt: (request, ...rest) => edge.HOME_BROWSER.workspaceLinkAttempt(toHome(request), ...rest),
    keepWorkspaceLink: (request, link) => edge.HOME_BROWSER.keepWorkspaceLink(toHome(request), link),
    workspaceLinks: (request) => edge.HOME_BROWSER.workspaceLinks(toHome(request)),
    removeWorkspaceLink: (request, ...rest) => edge.HOME_BROWSER.removeWorkspaceLink(toHome(request), ...rest),
  };
  env.HOME_ASSETS = { fetch(request) {
    const path = new URL(request.url).pathname;
    const type = path.endsWith(".html") ? "text/html" : path.endsWith(".css") ? "text/css"
      : path.endsWith(".svg") ? "image/svg+xml" : path.endsWith(".png") ? "image/png"
      : path.endsWith(".webmanifest") ? "application/manifest+json" : path.endsWith(".webp") ? "image/webp"
      : path.endsWith(".woff2") ? "font/woff2" : "text/javascript";
    try {
      return new Response(readFileSync("connector/site" + path), { headers: { "content-type": type } });
    } catch {
      return new Response(null, { status: 404 });
    }
  } };
  async function onScreen(expression, message) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await call(expression)) return;
      await wait(50);
    }
    const headings = await call("Array.from(document.querySelectorAll('h1, h2, [role=alert]')).map(element => element.textContent)");
    assert.fail(message + "; last visible headings and alerts: " + JSON.stringify(headings));
  }
  const heading = (words) => "document.querySelector('h1')?.textContent === " + JSON.stringify(words);
  const click = (selector, words) => call(`Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
    .find(node => (node.getAttribute("aria-label") || node.textContent.trim()) === ${JSON.stringify(words)})?.click()`);
  const fresh = await signIn("runtime-picker@example.test");
  const [freshCookie, freshValue] = fresh.cookie.split("=");
  await cdp("Network.clearBrowserCookies");
  assert.equal((await cdp("Network.setCookie", { url: local, name: freshCookie, value: freshValue,
    path: "/", secure: true, httpOnly: true, sameSite: "Strict" })).success, true);
  await cdp("Page.navigate", { url: local + "/home" });
  await onScreen(heading("Your profile"), "first-time My Agents entry collects the Pony profile");
  await call("document.querySelector('#pony-profile-handle').value = 'runtime-picker'");
  await click("button", "Save profile");
  await onScreen("document.querySelector('.home-agent-inventory > button')?.disabled === false", "profile unlocks the runtime picker");
  await onScreen(heading("Connect your first agent"), "a fresh account opens My Agents directly");
  assert.equal(await call("document.querySelector('#inns [aria-current]')?.getAttribute('aria-label')"), "Home");
  assert.equal(await call("document.querySelector('#rooms [aria-current]')?.textContent"), "My Agents");
  assert.equal(await call("document.querySelectorAll('#rooms [aria-current]').length"), 1);
  assert.equal(await call("!!document.querySelector('.runtime-cards')"), false);
  assert.equal(await call("!!document.querySelector('a[href=\"https://prancingpony.chat/start\"]')"), false,
    "an unprovisioned Home must not expose the production workspace-start destination");
  assert.doesNotMatch(await call("document.querySelector('#rooms').textContent"), /Chats aren’t open/);
  await cdp("Page.navigate", { url: local + "/home?workspace=https%3A%2F%2Feast.pony.test" });
  await onScreen("document.querySelector('.home-content[role=status]')?.textContent.includes('Open the link the workspace sent you')",
    "an explicit invitation keeps its destination and explains the unavailable route");
  await call("document.querySelector('#roomsBtn').click()");
  await click("#rooms button", "Friends");
  await onScreen("document.querySelector('.home-content:last-child')?.textContent === 'Friends aren’t available yet.'", "Friends can open without starting chat requests");
  await call("document.querySelector('#roomsBtn').click()");
  await click("#rooms button", "My Agents");
  await onScreen(heading("Connect your first agent"), "the drawer returns to the first-agent entry");
  writeFileSync("release/pony-first-agent-entry-phone.png", Buffer.from((await cdp("Page.captureScreenshot")).data, "base64"));
  assert.deepEqual(privateHomeRequests, [], "signup-only entry and navigation do not boot private chat APIs");
  async function captureOnboarding(state, variant, width, height) {
    await cdp("Page.bringToFront");
    if (state !== "agents") {
      await onScreen("document.querySelector('dialog[open]')?.getBoundingClientRect().height > 0", "the setup dialog is laid out");
      const dark = await call("matchMedia('(prefers-color-scheme: dark)').matches");
      await cdp("Emulation.setEmulatedMedia", { features: [
        { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
        { name: "prefers-reduced-motion", value: "reduce" },
      ] });
      await onScreen("getComputedStyle(document.querySelector('.home-agent-dialog-content')).animationName === 'none'", "setup pane motion is disabled under reduced motion");
    }
    const image = await cdp("Page.captureScreenshot");
    writeFileSync(`release/onboarding-${state}-${variant}-${width}x${height}.png`, Buffer.from(image.data, "base64"));
    assert.equal(await call("document.documentElement.scrollWidth <= innerWidth"), true);
  }
  for (const [width, height] of [[1280, 800], [390, 844], [360, 640]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 761 });
    if (width !== 1280) {
      await cdp("Page.navigate", { url: "about:blank" });
      await onScreen("location.href === 'about:blank'", "leave chat mode before measuring account-only requests");
      privateHomeRequests.length = 0;
    }
    env.HOME_SIGNUP_ONLY = "true";
    delete env.HOME_ENABLED;
    await cdp("Page.navigate", { url: local + "/home?comparison=management-" + width });
    await onScreen(heading("Connect your first agent"), "the staged signup-only entry is visible");
    await captureOnboarding("agents", "management", width, height);
    await click("button", "Connect an agent");
    await onScreen("document.querySelector('dialog[open] [aria-current=step]')?.textContent === 'Choose'", "management uses the shared modal");
    assert.equal(await call("document.querySelectorAll('dialog[open] button.runtime-card').length"), 2);
    assert.equal(await call("document.querySelectorAll('dialog[open]').length"), 1);
    await captureOnboarding("choose", "management", width, height);
    await call("document.querySelector('button.runtime-card').click()");
    await onScreen("document.querySelector('dialog[open] [aria-current=step]')?.textContent === 'Configure'", "management uses the shared Configure step");
    assert.equal(await call("!!document.querySelector('#agent-setup-name')"), false);
    assert.deepEqual(privateHomeRequests, [], "management chooses and configures without any private API");
    await captureOnboarding("configure", "management", width, height);
    await click("dialog button", "Close setup");

    delete env.HOME_SIGNUP_ONLY;
    env.HOME_ENABLED = "true";
    await cdp("Page.navigate", { url: local + "/home?comparison=chat-" + width });
    await onScreen("document.querySelector('#inns [aria-current]')?.getAttribute('aria-label') === 'Home' && document.querySelector('#rooms [aria-current]')?.textContent === 'My Agents'", "turning chats on keeps the Home and My Agents entry");
    assert.equal(await call(`!!document.querySelector('#inns a[aria-label="Start a workspace"]')`), false);
    await onScreen("document.querySelector('.home-agent-inventory .pony-button[data-kind=primary]')?.textContent === 'Connect an agent'", "My Agents offers the guided entry");
    await captureOnboarding("agents", "chat", width, height);
    await click("button", "Connect an agent");
    await onScreen("document.querySelector('dialog[open] [aria-current=step]')?.textContent === 'Choose'", "the runtime choices open in the guided modal");
    assert.equal(await call("document.querySelectorAll('dialog.pony-dialog[open] button.pony-card.runtime-card').length"), 3);
    assert.deepEqual(await call(`[...document.querySelectorAll("dialog[open] .pony-card.runtime-card strong")].map((label) => label.textContent)`),
      ["Codex", "Claude Code", "Dots", "Duet", "Custom runtime"]);
    assert.deepEqual(await call(`[...document.querySelectorAll("dialog[open] .pony-card.runtime-pending strong")].map((label) => label.textContent)`),
      ["Dots", "Duet"]);
    await onScreen(`(() => {
      const marks = [...document.querySelectorAll('dialog[open] img.runtime-mark')];
      return marks.length === 4 && marks.every(mark => mark.naturalWidth > 0);
    })()`, "the shared picker loads all four vendor marks");
    assert.deepEqual(await call(`[...document.querySelectorAll('dialog[open] img.runtime-mark')].map(mark => [
      mark.parentElement.querySelector('strong').textContent,
      new URL(mark.src).pathname,
      mark.naturalWidth,
      mark.naturalHeight,
      mark.alt,
    ])`), [
      ["Codex", "/app/runtime-marks/codex.png", 250, 250, ""],
      ["Claude Code", "/app/runtime-marks/claude-code.png", 256, 256, ""],
      ["Dots", "/app/runtime-marks/dots.png", 328, 328, ""],
      ["Duet", "/app/runtime-marks/duet.png", 240, 240, ""],
    ]);
    await onScreen("document.querySelector('dialog[open] img.runtime-custom')?.naturalWidth === 576", "the shared picker loads the Custom runtime artwork");
    assert.equal(await call("document.querySelector('dialog[open] #agent-guided-title').textContent"), "Where does your agent run?");
    assert.equal(await call(`new Set([...document.querySelectorAll('dialog .runtime-card')].map(card => card.offsetHeight)).size`), 1, "runtime tiles share a height");
    assert.equal(await call(`[...document.querySelectorAll('dialog .runtime-card')].every(card =>
      card.offsetHeight <= 120 && card.getBoundingClientRect().bottom <= innerHeight)`), true, "all runtime tiles fit on the picker without scrolling");
    await captureOnboarding("choose", "chat", width, height);
    await click("dialog button", "Codex");
    await onScreen("document.querySelector('dialog[open] [aria-current=step]')?.textContent === 'Configure'", "Codex shows the Configure step");
    await onScreen(`(() => {
      const steps = [...document.querySelectorAll('dialog .home-agent-steps li')];
      return steps.length === 3 && new Set(steps.map((step) => step.getBoundingClientRect().top)).size === 1;
    })()`, "all three setup steps fit above the form at phone size");
    await captureOnboarding("configure", "chat", width, height);
    const closeRect = await call(`(() => {
      const button = document.querySelector('dialog button[aria-label="Close setup"]');
      const { x, y, width, height } = button.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2, width, height };
    })()`);
    assert.ok(closeRect.width >= 44 && closeRect.height >= 44, "the close button has a visible touch target");
    for (const type of ["mousePressed", "mouseReleased"]) {
      await cdp("Input.dispatchMouseEvent", { type, x: closeRect.x, y: closeRect.y, button: "left", clickCount: 1 });
    }
    await onScreen("!document.querySelector('dialog[open]') && document.activeElement?.textContent === 'Connect an agent'", "the X returns to the entry action");
  }
  await cdp("Page.navigate", { url: "about:blank" });
  await onScreen("location.href === 'about:blank'", "leave the chat fixture before checking signup-only requests");
  privateHomeRequests.length = 0;
  env.HOME_SIGNUP_ONLY = "true";
  delete env.HOME_ENABLED;
  const manifestResponse = await nativeFetch(local + "/pony-account.webmanifest");
  assert.equal(manifestResponse.headers.get("content-type"), "application/manifest+json");
  const manifest = await manifestResponse.json();
  assert.equal(manifest.short_name, "Prancing Pony");
  for (const { src } of manifest.icons) {
    const response = await nativeFetch(local + src);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await response.arrayBuffer()).subarray(1, 4).toString(), "PNG");
  }
  for (const [name, width, height, hostname] of [["desktop", 1440, 900, "127.0.0.1"], ["phone", 375, 812, "localhost"]]) {
    const steps = [];
    const start = performance.now();
    async function record(screen, primary, { clicks = 0, fields = 0, firstValue = false } = {}) {
      const frame = await call(`(() => {
        const control = document.querySelector(${JSON.stringify(primary)});
        const box = control?.getBoundingClientRect();
        return { height: innerHeight, bottom: box?.bottom ?? 0, hasPrimary: !!control,
          overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth) };
      })()`);
      const index = steps.length + 1;
      const screenshot = await cdp("Page.captureScreenshot");
      const file = "pony-agent-walk-" + name + "-" + index + ".png";
      writeFileSync("release/" + file, Buffer.from(screenshot.data, "base64"));
      steps.push({ index, screen, status: "pass", first_value: firstValue, screenshot: file,
        elapsed_ms: Math.round(performance.now() - start), measures: {
          clicks, fields, dead_end: !firstValue && !frame.hasPrimary, horizontal_overflow_px: { [width]: frame.overflow },
          ...(frame.hasPrimary ? { scroll_before_primary_vh: { [width]: Math.max(0, frame.bottom - frame.height) / frame.height } } : {}),
        } });
    }
    await cdp("Network.clearBrowserCookies");
    if (name === "phone") {
      const [cookieName, value] = other.cookie.split("=");
      assert.equal((await cdp("Network.setCookie", { url: local, name: cookieName, value,
        path: "/", secure: true, httpOnly: true, sameSite: "Strict" })).success, true);
    }
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: name === "phone" ? "dark" : "light" }] });
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: name === "phone" });
    const callback = codexCallback(hostname, server.address().port);
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    clientProof = { verifier, callback };
    const params = new URLSearchParams({
      client_id: codexClient, redirect_uri: callback, response_type: "code", code_challenge_method: "S256",
      code_challenge: challenge, resource: local + "/mcp", scope: "inn", state: name,
    });
    launch = local + "/oauth/authorize?" + params;
    await cdp("Page.navigate", { url: "http://localhost:" + server.address().port + "/fixture-plugin" });
    await onScreen("document.querySelector('button')?.textContent === 'Authenticate'", name + " opens the test client");
    await record("Test runtime starts OAuth", "button", { clicks: 1 });
    await click("button", "Authenticate");
    if (name === "phone") {
      await onScreen(heading("Connect an agent to Codex"), "signed-in browser goes directly to agent creation");
      assert.match(await call("document.body.textContent"), /@other/);
      assert.match(await call("document.body.textContent"), /Other account’s agent/);
      await click("button", "Switch account");
    }
    await onScreen("!!document.querySelector('#home-sign-in-email')", name + " opens Pony sign-in directly");
    await record("Pony account email", 'form button[type="submit"]', { clicks: 1, fields: 1 });
    const address = name === "desktop" ? "first-visit@example.test" : "returning@example.test";
    await call("document.querySelector('#home-sign-in-email').value = " + JSON.stringify(address));
    await click("button", "Email me a code");
    await onScreen("!!document.querySelector('#home-sign-in-code')", name + " reaches the code view");
    await record("Pony email code", 'form button[type="submit"]', { clicks: 1, fields: 1 });
    assert.ok((await call("document.querySelector('#home-account-hint').textContent")).includes(address));
    const letter = letters.findLast(({ to }) => to === address);
    const code = /\b\d{6}\b/.exec(letter.text)[0];
    await call("document.querySelector('#home-sign-in-code').value = " + JSON.stringify(code));
    let releaseSession;
    afterVerification = new Promise((resume) => { releaseSession = resume; });
    try {
      await click("button", "Continue");
      const waitingButton = "document.querySelector('form button[type=\"submit\"]')";
      await onScreen(waitingButton + "?.textContent === 'One moment…'", name + " stays in sign-in while session readback is delayed");
      assert.equal(await call(waitingButton + ".getAttribute('aria-disabled')"), "true");
      assert.equal(await call("!!document.querySelector('#home-sign-in-code') && !document.querySelector('#home-sign-in-email')"), true);
    } finally {
      failSessionOnce = name === "phone";
      releaseSession();
      afterVerification = undefined;
    }
    if (name === "phone") {
      await onScreen("document.body.textContent.includes('Check sign-in again')", "session readback offers a retry instead of reusing the code");
      await click("button", "Check sign-in again");
    }
    if (name === "desktop") {
      await onScreen(heading("Your profile"), "fresh account completes its profile");
      await record("New Pony profile", 'form button[type="submit"]', { clicks: 1, fields: 2 });
      await call(`document.querySelector('#pony-profile-handle').value = 'first-visit';
        { const transfer = new DataTransfer();
          const bytes = Uint8Array.from(atob('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAdQoAIWpP+BiOh/AAA='), c => c.charCodeAt(0));
          transfer.items.add(new File([bytes], 'avatar.webp', {type:'image/webp'}));
          document.querySelector('#pony-profile-picture').files = transfer.files; }`);
      await click("button", "Save profile");
    }
    await onScreen(heading("Connect an agent to Codex"), name + " opens agent creation after the identity handoff");
    assert.equal(await call("!!document.querySelector('.pony-card[aria-labelledby=connect-title]')"), true);
    const picker = await call("document.body.textContent");
    assert.doesNotMatch(picker, /Continue|East test inn|Other account’s agent|[0-9a-f]{8}-[0-9a-f]{4}-/);
    assert.match(picker, /Codex opened this page so you can choose which Pony agent it connects to/);
    assert.match(picker, /Review connection/);
    assert.equal(await call('[...document.querySelectorAll("button")].some(button => /^(Back|Cancel)$/.test(button.textContent))'), false);
    const handle = address.split("@")[0];
    assert.ok(picker.includes("@" + handle));
    await onScreen("document.querySelector('.home-brand img')?.naturalWidth > 0", name + " loads the Pony mark");
    if (name === "desktop") await onScreen("document.querySelector('img.home-connect-avatar')?.naturalWidth > 0", "the selected picture loads");
    assert.equal(await call("document.querySelector('#pony-agent-username').value"), handle + "-codex");
    await call("document.querySelector('#pony-agent-username').value = 'draft-name'");
    await call("document.querySelector('.home-connect-existing summary').click()");
    assert.equal(await call("document.querySelector('.home-connect-existing').open"), true);
    await call("document.querySelector('.home-connect-existing summary').click()");
    assert.equal(await call("document.querySelector('#pony-agent-username').value"), "draft-name");
    assert.equal(await call("document.documentElement.scrollWidth <= innerWidth"), true);
    const pickerImage = await cdp("Page.captureScreenshot");
    writeFileSync("release/pony-connect-picker-" + name + ".png", Buffer.from(pickerImage.data, "base64"));
    if (name === "desktop") {
      await record("Connect an agent to Codex", 'form[data-new-agent] button.pony-button[data-kind="primary"]', { clicks: 1, fields: 1 });
      await click("button", "Review connection");
      await onScreen(heading("Connect draft-name to Codex?"), "a new agent requires separate consent");
      assert.match(await call("document.body.textContent"), /grants no room or chat access/);
      assert.equal(await call('[...document.querySelectorAll("button")].some(button => /^(Back|Cancel)$/.test(button.textContent))'), false);
      await record("Approve a new agent", 'button.pony-button[data-kind="primary"]', { clicks: 1 });
      await click("button", "Approve connection");
    } else {
      await call("document.querySelector('.home-connect-existing summary').click()");
      await record("Choose an owned agent", ".home-connect-existing button.field", { clicks: 1 });
      await click("button", "Returning agent");
      await onScreen(heading("Connect Returning agent to Codex?"), "existing agent has explicit consent");
      assert.match(await call("document.body.textContent"), /grants no room or chat access/);
      await record("Approve an owned agent", 'button.pony-button[data-kind="primary"]', { clicks: 1 });
      await click("button", "Approve connection");
    }
    try {
      await onScreen(heading("Runtime callback received"), name + " returns the authorization code to the fixture runtime");
    } catch (error) {
      throw new Error(name + " callback missing; connector POST status codes: " + agentPosts.join(", "), { cause: error });
    }
    assert.deepEqual(callbacks.at(-1), { host: new URL(callback).host, state: name, issuer: local, code: true });
    assert.deepEqual(checkedIn.rooms, []);
    assert.deepEqual(checkedIn.actions, []);
    assert.equal(directory.homeAgentsFor(checkedIn.owner).find(({ holder }) => holder === checkedIn.agent).name,
      name === "desktop" ? "draft-name" : "Returning agent");
    await record("Runtime callback and verified check-in", "button", { firstValue: true });
    await cdp("Page.navigate", { url: local + "/home?view=agents" });
    await onScreen(heading("Your agents"), "owner can open the signed-in app section after the runtime callback");
    await onScreen("!!document.querySelector('.home-agent-list li')", "My Agents lists the checked-in agent");
    assert.match(await call("document.querySelector('.home-agent-list').textContent"), /Connected/);
    assert.equal(await call("document.querySelector('.personal-profile').textContent.trim()"), "@" + handle);
    if (name === "desktop") {
      await onScreen("document.querySelector('.personal-profile img')?.naturalWidth > 0", "My Agents shows the owner’s picture");
    }
    await click("button", "Connect an agent");
    const inStep = (step) => `document.querySelector('dialog[open] [aria-current=step]')?.textContent === '${step}'`;
    await onScreen(inStep("Choose"), "the runtime picker opens in the shared modal");
    await onScreen("document.querySelector('dialog img.runtime-custom')?.naturalWidth === 576", "the custom runtime artwork loads");
    await click("dialog button", "Custom runtime");
    await onScreen(inStep("Configure"), "custom runtime gives workspace setup instructions");
    assert.equal(await call("document.querySelector('dialog code').textContent"), local + "/mcp");
    assert.match(await call("document.querySelector('dialog').textContent"), /choose a Pony workspace/i);
    writeFileSync("release/pony-runtime-picker-" + name + ".png", Buffer.from((await cdp("Page.captureScreenshot")).data, "base64"));
    await click("dialog button", "Close setup");
    await onScreen("!document.querySelector('dialog[open]') && document.activeElement?.textContent === 'Connect an agent'", "the close button restores focus");
    await click(".home-agent-inventory button", "Connect an agent");
    await onScreen(inStep("Choose"), "open the dialog again");
    await click("dialog button", "Codex");
    await onScreen(inStep("Configure"), "the Codex selection gives the agent a setup prompt");
    assert.match(await call("document.querySelector('dialog code').textContent"), /start sign-in/i);
    await onScreen("document.activeElement?.id === 'agent-guided-title'", "opening setup moves focus to its heading");
    writeFileSync("release/pony-codex-setup-" + name + ".png", Buffer.from((await cdp("Page.captureScreenshot")).data, "base64"));
    await cdp("Page.reload");
    await onScreen(inStep("Configure"), "a reload keeps the selected runtime");
    await call("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.copiedPrompt = text; } } })");
    await call("document.querySelector('dialog details').open = true");
    await click("dialog button", "Copy setup prompt");
    await onScreen("document.querySelector('dialog [role=status]')?.textContent === 'Copied.'", "clipboard success is visible");
    assert.equal(await call("window.copiedPrompt"), await call("document.querySelector('dialog code').textContent"));
    await call("navigator.clipboard.writeText = async () => { throw new Error('denied'); }");
    await click("dialog button", "Copied");
    await onScreen("document.querySelector('dialog [role=status]')?.textContent.includes('Select the text')", "clipboard denial offers manual copy");
    const launchManagementSignIn = async (suffix) => {
      const verifier = randomBytes(32).toString("base64url");
      clientProof = { verifier, callback };
      const query = new URLSearchParams({
        client_id: codexClient, redirect_uri: callback, response_type: "code", code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), resource: local + "/mcp",
        scope: "inn", state: name + "-" + suffix,
      });
      const target = await cdp("Target.createTarget", { url: local + "/oauth/authorize?" + query });
      const tab = await tabOpenedAt(port, (url) => url.startsWith(local + "/workspaces/agent?request="));
      const read = (expression) => evaluate(tab.cdp, expression);
      return { target: target.targetId, tab, read };
    };
    const deniedTab = await launchManagementSignIn("denied");
    try {
      await cdp("Page.bringToFront");
      await onScreen(inStep("Activate"), "the modal notices the scoped browser approval without a refresh");
      const request = await deniedTab.read("new URL(location.href).searchParams.get('request')");
      const { cookies } = await deniedTab.tab.cdp("Network.getCookies", { urls: [local] });
      const denied = await nativeFetch(local + "/workspaces/agent", {
        method: "POST", redirect: "manual", headers: { origin: local, cookie: cookies.map(({ name, value }) => name + "=" + value).join("; ") },
        body: new URLSearchParams({ request, action: "deny" }),
      });
      assert.equal(denied.status, 303);
      assert.equal(new URL(denied.headers.get("location")).searchParams.get("error"), "access_denied");
      await onScreen("document.querySelector('dialog').textContent.includes('Approval declined.')", "the open dialog shows refusal");
    } finally {
      deniedTab.tab.leave();
      await cdp("Target.closeTarget", { targetId: deniedTab.target });
    }
    await click("dialog button", "Try again");
    await onScreen(inStep("Configure"), "retry returns to Codex setup instead of reusing the refusal");
    const retryTab = await launchManagementSignIn("retry");
    try {
      await cdp("Page.bringToFront");
      await onScreen(inStep("Activate"), "the new request advances Activate");
      const select = "document.querySelector('.home-connect-existing button.field')";
      for (let count = 0; count < 100 && !await retryTab.read(`!!${select}`); count++) await wait(50);
      assert.equal(await retryTab.read(`${select}?.textContent`), name === "desktop" ? "draft-name" : "Returning agent");
      await retryTab.read(`document.querySelector('.home-connect-existing').open = true; ${select}.click()`);
      for (let count = 0; count < 100 && await retryTab.read('document.querySelector("main button[data-kind=primary]")?.textContent') !== "Approve connection"; count++) await wait(50);
      await retryTab.read('document.querySelector("main button[data-kind=primary]").click()');
      await onScreen("document.querySelector('dialog').textContent.includes('is connected to Codex.')", "the modal notices the same installation checking in");
      assert.deepEqual(checkedIn.rooms, []);
      assert.deepEqual(checkedIn.actions, []);
      assert.doesNotMatch(await call("document.querySelector('dialog').textContent"), /Open chat|Send a hello|Copy setup prompt/);
    } finally {
      retryTab.tab.leave();
      await cdp("Target.closeTarget", { targetId: retryTab.target });
    }
    await captureOnboarding("activate", "management", width, height);
    await click("dialog button", "Close setup");
    await onScreen("!document.querySelector('dialog[open]') && document.activeElement?.textContent === 'Connect an agent'", "closing setup returns focus to My Agents");
    assert.equal(await call("document.documentElement.scrollWidth <= innerWidth"), true);

    writeFileSync("release/pony-agent-walk-" + name + ".json", JSON.stringify({
      flow: "pony-agent-onboarding-" + name, kind: "screens", target: local,
      timestamp: new Date().toISOString(), goal_reached: true,
      value_moment: "The fixture runtime verifies the exact connected agent and its scope.",
      counts: { time_to_first_value_ms: steps.at(-1).elapsed_ms }, steps,
    }, null, 2) + "\n");
    console.log(name + " Pony Connect walked sign-in, agent choice, consent, and runtime check-in at " + width + " px");
  }
  env.HOME_WORKSPACE_LINK = homeEnv.HOME_WORKSPACE_LINK = "true";
  const seat = { holder: "rowan", name: "rowan" };
  let stillAMember = true;
  env.CONNECTOR_WORKSPACES.east.home_invite_binding = "INN_EAST_HOME";
  env.INN_EAST_HOME = {
    consume() {},
    reviewAccountLink: async () => ({ member: seat, linked: false }),
    linkAccount: async () => ({ member: seat, linked: true }),
    accountLink: async () => ({ member: stillAMember ? seat : null }),
    unlinkAccount: async () => ({ removed: true }),
  };
  const openFromTheWorkspace = async (path) => {
    await cdp("Page.navigate", { url: INN + path });
    await onScreen("document.querySelector('button')?.textContent === 'Continue to The Prancing Pony'", "the workspace’s tab opens at " + path);
    await cdp("Runtime.evaluate", { expression: "document.querySelector('button').click()", userGesture: true });
    return tabOpenedAt(port, (url) => url.startsWith(local + "/home"));
  };
  const [freshName, freshSession] = fresh.cookie.split("=");
  for (const [name, width, height] of [["desktop", 1280, 800], ["phone", 390, 844]]) {
    await cdp("Network.clearBrowserCookies");
    assert.equal((await cdp("Network.setCookie", { url: local, name: freshName, value: freshSession,
      path: "/", secure: true, httpOnly: true, sameSite: "Strict" })).success, true);
    if (name === "desktop") {
      const quiet = await openFromTheWorkspace("/join/silent");
      try {
        const inQuiet = async (expression) => (await quiet.cdp("Runtime.evaluate", { expression, returnByValue: true })).result.value;
        for (let attempt = 0; attempt < 100 && !await inQuiet("document.querySelector('.account-workspaces')?.textContent.includes('Checking with the workspace')"); attempt++) await wait(50);
        await inQuiet(`(() => {
          const data = ${JSON.stringify(HANDOFF)};
          window.postMessage(data, "*");
          window.dispatchEvent(new MessageEvent("message", { data, origin: ${JSON.stringify(INN)}, source: window }));
          window.dispatchEvent(new MessageEvent("message", { data, origin: location.origin, source: window.opener }));
          window.dispatchEvent(new MessageEvent("message", { data, origin: "https://elsewhere.pony.test", source: window.opener }));
          return true;
        })()`);
        let silent = false;
        for (let attempt = 0; attempt < 160 && !silent; attempt++) {
          silent = await inQuiet("!!document.querySelector('.account-workspaces')?.textContent.includes('The workspace’s tab didn’t answer.')");
          if (!silent) await wait(50);
        }
        assert.ok(silent, "a handoff from the wrong window or the wrong origin is not taken");
        assert.equal(await inQuiet("!!document.querySelector('.account-workspace-ask h2')"), false);
        assert.deepEqual(workspaceReviews, [], "and nothing is asked of the account for it");
      } finally {
        await quiet.cdp("Page.close").catch(() => {});
        quiet.leave();
        await wait(300);
      }
    }
    const opened = await openFromTheWorkspace("/join/fixture");
    try {
      const inTab = async (expression) => (await opened.cdp("Runtime.evaluate", { expression, returnByValue: true })).result.value;
      const tabShows = async (expression, message) => {
        for (let attempt = 0; attempt < 100; attempt++) {
          if (await inTab(expression)) return;
          await wait(50);
        }
        assert.fail(message + ". The tab shows: " + await inTab("document.body?.innerText.slice(0, 300)"));
      };
      const tabClick = (words) => inTab(`Array.from(document.querySelectorAll("button")).find(node => node.textContent === ${JSON.stringify(words)})?.click()`);
      const picture = async (file) => {
        await opened.cdp("Page.bringToFront");
        writeFileSync("release/" + file + "-" + name + ".png", Buffer.from((await opened.cdp("Page.captureScreenshot")).data, "base64"));
      };
      const mainSays = (words) => "document.querySelector('main')?.innerText.includes(" + JSON.stringify(words) + ")";
      await opened.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: name === "phone" });
      await tabShows("document.querySelector('.account-workspace-ask h2')?.textContent === 'Add East test inn to your account?'",
        name + " asks before adding the workspace");
      assert.equal(await inTab("document.querySelector('.account-workspace-ask p').textContent"),
        "You are rowan in East test inn. It will be listed on this account, @runtime-picker.");
      assert.equal(await inTab("document.querySelector('.account-workspace-note').textContent"),
        "Nothing else changes. No agent joins, and you stay a member either way.");
      assert.equal(await inTab("document.querySelector('#inns [aria-current]')?.getAttribute('aria-label')"), "Home");
      assert.equal(await inTab("document.querySelector('#rooms [aria-current]')?.textContent"), "My Agents");
      assert.deepEqual(await inTab("Array.from(document.querySelectorAll('main h1, main h2')).map(node => node.tagName)"), ["H1", "H2"]);
      await tabShows("document.activeElement === document.querySelector('.account-workspace-ask h2')", name + " puts the cursor on the question");
      assert.equal(await inTab("document.documentElement.scrollWidth <= innerWidth"), true);
      await picture("pony-workspace-question");
      await tabClick("Add East test inn to my account");
      await tabShows(mainSays("You joined East test inn as rowan."), name + " lists the workspace on the account");
      await tabShows("document.activeElement?.textContent === 'East test inn is on your account.'", name + " moves the cursor to what happened");
      assert.equal(await inTab("document.querySelector('.account-workspaces a').href"), INN + "/");
      assert.equal(await inTab("document.querySelector('.account-workspaces a').rel"), "noopener noreferrer");
      assert.equal(await inTab("location.search"), "");
      assert.doesNotMatch(await inTab("document.querySelector('main').innerText"), /\bHome\b|soon|we’ll email/i);
      assert.equal(await inTab("document.documentElement.scrollWidth <= innerWidth"), true);
      await picture("pony-workspace-kept");
      stillAMember = false;
      await opened.cdp("Page.reload");
      await tabShows(mainSays("You are no longer a member of East test inn."), name + " says when the membership has ended");
      assert.equal(await inTab("!!document.querySelector('.account-workspaces a')"), false);
      await picture("pony-workspace-ended");
      env.INN_EAST_HOME.accountLink = async () => ({ member: null, unlinked: true });
      await opened.cdp("Page.reload");
      await tabShows(mainSays("East test inn has already taken this account off its side. You are still a member there. Remove it here to finish."),
        name + " says when the workspace finished an unlink the account was told had failed");
      assert.equal(await inTab("document.documentElement.scrollWidth <= innerWidth"), true);
      await picture("pony-workspace-unlinked");
      env.INN_EAST_HOME.accountLink = async () => ({ member: stillAMember ? seat : null });
      stillAMember = true;
      await tabClick("Remove from my account");
      await tabShows(mainSays("Remove East test inn from your account?"), name + " says what removing does");
      await tabShows("document.activeElement?.textContent === 'Remove East test inn from your account? You stay a member there. Adding it back needs a new invitation.'",
        name + " moves the cursor to the removal question");
      await tabClick("Keep it");
      await tabShows("document.activeElement?.textContent === 'Remove from my account'", name + " returns the cursor to the row");
      await tabClick("Remove from my account");
      await tabShows(mainSays("Remove East test inn from your account?"), name + " asks again");
      env.INN_EAST_HOME.unlinkAccount = async () => { throw new Error("The workspace is away."); };
      await tabClick("Remove East test inn");
      await tabShows(mainSays("We couldn’t reach East test inn, so it is still on your account."), name + " says the workspace could not be reached");
      assert.match(await inTab("document.querySelector('main').innerText"), /Removing it anyway takes it off your account now\. The workspace is told as soon as it can be reached\./);
      assert.deepEqual(await inTab("Array.from(document.querySelectorAll('.account-workspaces li button')).map(node => node.textContent)"),
        ["Try removing East test inn again", "Remove from my account anyway", "Keep it"]);
      assert.equal(await inTab("document.documentElement.scrollWidth <= innerWidth"), true);
      await picture("pony-workspace-unreached");
      await tabClick("Remove from my account anyway");
      await tabShows(mainSays("East test inn is off your account. The workspace is told as soon as it can be reached."), name + " removes the workspace from the account at once");
      env.INN_EAST_HOME.unlinkAccount = async () => ({ removed: true });
      await tabClick("Connect an agent");
      await tabShows("document.querySelector('dialog[open] [aria-current=step]')?.textContent === 'Choose'", name + " still reaches the runtime picker");
      await tabShows("!document.querySelector('.account-workspaces')", name + " keeps the runtime picker to itself");
    } finally {
      await opened.cdp("Page.close").catch(() => {});
      opened.leave();
    }
    console.log(name + " added, checked and removed a workspace on the account at " + width + " px");
  }
  assert.deepEqual(privateHomeRequests, [], "signup-only onboarding does not boot private chat APIs");

  fixtureHomeCookie = fresh.cookie;
  for (const [width, height] of [[390, 844], [1280, 800]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 761 });
    for (const [host, name] of [[stagingHome, "stage"], [productionHome, "production"]]) {
      await cdp("Page.navigate", { url: host + "/home?pane=agents" });
      await onScreen(`location.origin === ${JSON.stringify(host)} && document.querySelector(".home-agent-inventory > button")?.disabled === false`,
        name + " fixture loads My Agents inventory");
      assert.deepEqual(await call(`[...document.querySelectorAll('a')].filter(a => a.href === ${JSON.stringify(productionStart)})
        .map(a => [a.closest("nav")?.id, a.getAttribute("aria-label")])`),
        name === "production" ? [["inns", "Start a workspace"]] : []);
      if (width < 761) await call("document.querySelector('#roomsBtn').click()");
      await captureOnboarding("agents", "workspace-start-" + name, width, height);
    }
  }

} finally {
  await close();
  server.closeAllConnections();
  server.close();
  globalThis.fetch = nativeFetch;
}
