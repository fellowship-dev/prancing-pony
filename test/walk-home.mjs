import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { sha256 } from "../src/records.ts";
import { assetsFrom, makeEnv, namespace, OWNER, serverOn } from "./inn.mjs";
import { WorkspaceHomeInvites } from "../src/index.ts";
import { homeServiceFixture, origin } from "./fixtures/home-service.mjs";
import { openChrome, servePage, tabOpenedAt } from "./browser.mjs";

const networkFetch = globalThis.fetch;
const { pkce } = await import("./sign-in.mjs");
const { codexClient, codexMetadata, codexCallback } = await import("./fixtures/codex-cimd.mjs");
globalThis.fetch = (address, options) => String(address) === codexClient
  ? Promise.resolve(Response.json(codexMetadata))
  : networkFetch(address, options);

const accountPath = "/api/home/account/";
const email = "rowan@example.test";
const code = "012345";
const account = "fixture-account";

let held = Promise.resolve();
const holdAnswers = () => {
  let answer;
  held = new Promise((free) => { answer = free; });
  return answer;
};

function accountFixture() {
  let signedIn = false;
  let issued = 0;
  let active = 0;
  let needsRestart = true;
  let revokeOnVerify = false;
  let refusal = null;
  const requests = [];
  async function route(request, response) {
    if (!request.url.startsWith(accountPath)) return false;
    const action = request.url.slice(accountPath.length);
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw && JSON.parse(raw);
    requests.push({ action, method: request.method, body, origin: request.headers.origin });
    active++;
    try {
      assert.equal(active, 1, "account mutations are serialized");
      await held;
      let status = 200;
      let result = { accountId: account };
      if (action === "session" && !signedIn) {
        status = 401;
        result = {};
      } else if (action === "code" && refusal) {
        [status, result] = refusal;
        refusal = null;
      } else if (action === "code" && issued === 2 && needsRestart) {
        needsRestart = false;
        status = 401;
        result = { restart: true };
      } else if (action === "code") {
        issued++;
        status = 202;
        result = { challengeId: "fixture-challenge-" + issued, expiresAt: Date.now() + (issued === 1 ? 0 : 60_000) };
      } else if (action === "verify" && (body.code !== code || body.challengeId !== "fixture-challenge-" + issued)) {
        status = 401;
        result = { error: "That code didn’t work. Type the code from the newest email, or ask for a new one." };
      } else if (action === "verify") {
        await new Promise((resolve) => setTimeout(resolve, 200));
        signedIn = !revokeOnVerify;
      } else if (action === "logout") {
        signedIn = false;
        status = 204;
      }
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(status === 204 ? undefined : JSON.stringify(result));
    } finally {
      active--;
    }
    return true;
  }
  return {
    route, requests,
    revokeNextVerification() { revokeOnVerify = true; },
    refuseNextCode(status, error) { refusal = [status, { error }]; },
    reset() { signedIn = false; issued = 0; needsRestart = true; revokeOnVerify = false; refusal = null; requests.length = 0; },
  };
}

const at = (path) => fileURLToPath(new URL("../" + path, import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "pony-home-"));
const out = resolve(process.argv[2] || "walk-home-out");
try {
  const imports = readFileSync(at("docs/index.html"), "utf8").match(/<script type="importmap">.*<\/script>/)[0];
  cpSync(at("web/vendor"), join(folder, "app/vendor"), { recursive: true });
  cpSync(at("docs/icon.svg"), join(folder, "icon.svg"));
  await build({
    entryPoints: { home: at("test/fixtures/home.tsx"), page: at("web/css/page.css") },
    bundle: true,
    format: "esm",
    jsx: "automatic",
    jsxImportSource: "preact",
    external: ["preact*", "/app/vendor/*"],
    outdir: join(folder, "app"),
  });
  const pagePath = join(folder, "index.html");
  writeFileSync(pagePath, `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Pony Home fixture</title><link rel="stylesheet" href="/app/page.css">
    ${imports}<body><script type="module" src="/app/home.js"></script></body></html>`);
  const mock = accountFixture();
  const page = await servePage(pagePath, mock.route);
  const service = homeServiceFixture();
  service.edge.CONNECTOR_WORKSPACES = {};
  service.edge.DIRECTORY = namespace(ConnectorDirectory, service.edge);
  let browserCookie = "";
  const provider = (path, { body, token } = {}) => connector.fetch(new Request(origin + path, {
    method: body ? "POST" : "GET",
    headers: {
      cookie: browserCookie,
      ...(body ? { origin } : {}),
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    body,
  }), service.edge);
  let walkNetwork = "203.0.113.9";
  let dropNextAccountAnswer = false;
  let heldChatList;
  const existingStarts = [];
  let maskExistingStart = false;
  let callbackLocation;
  let consentPolicy;
  const loopback = createServer((request, response) => {
    const received = new URL(request.url, callback);
    if (received.pathname !== "/callback") { response.writeHead(404).end(); return; }
    callbackLocation = received;
    response.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
    response.end("Authorization returned to the fixture app.");
  });
  await new Promise((ready) => loopback.listen(0, "127.0.0.1", ready));
  const callback = codexCallback("127.0.0.1", loopback.address().port);
  const built = at("connector/site");
  service.edge.HOME_ASSETS = assetsFrom(built);
  const canonical = await servePage(join(built, "home.html"), async (request, response) => {
    // Loopback HTTP for Chrome. The Worker and account objects still see their configured HTTPS origin.
    const headers = new Headers(request.headers);
    if (headers.has("cookie")) browserCookie = headers.get("cookie");
    if (headers.get("origin") === new URL(canonical.address).origin) headers.set("origin", origin);
    if (request.url.startsWith(accountPath)) await held;
    if (request.url === "/api/home/conversations/list_rooms" && heldChatList) await heldChatList;
    if (request.url.startsWith(accountPath) && dropNextAccountAnswer) {
      dropNextAccountAnswer = false;
      response.writeHead(302, { location: "/" });
      response.end();
      return true;
    }
    headers.set("cf-connecting-ip", walkNetwork);
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const result = await connector.fetch(new Request(origin + request.url, {
      method: request.method,
      headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    }), service.edge);
    if (request.url.startsWith("/oauth/authorize?")) consentPolicy = result.headers.get("content-security-policy");
    if (request.url === "/api/home/agents/start" && request.method === "POST") {
      existingStarts.push({ status: result.status, preference: result.headers.get("preference-applied") });
      if (maskExistingStart && result.status === 204) {
        maskExistingStart = false;
        response.writeHead(503, { "content-type": "text/html" });
        response.end("<h1>Temporarily unavailable</h1>");
        return true;
      }
    }
    const responseHeaders = Object.fromEntries(result.headers);
    if (result.status === 200 && /^\/api\/home\/agents\/(start|setup)$/.test(request.url)) {
      // Map only the configured fixture endpoint onto the browser's loopback origin.
      const payload = await result.json();
      const binding = payload.setup ?? payload;
      if (binding.endpoint === origin + "/mcp") binding.endpoint = new URL("/mcp", canonical.address).href;
      delete responseHeaders["content-length"];
      response.writeHead(result.status, responseHeaders);
      response.end(JSON.stringify(payload));
    } else {
      response.writeHead(result.status, responseHeaders);
      response.end(Buffer.from(await result.arrayBuffer()));
    }
    return true;
  });
  try {
    const { cdp, close, port } = await openChrome();
    try {
      await cdp("Page.enable");
      const run = async (expression) => {
        const reply = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
        return reply.result.value;
      };
      const frame = () => run("new Promise(requestAnimationFrame)");
      const key = async (name, code) => {
        for (const type of ["keyDown", "keyUp"]) {
          await cdp("Input.dispatchKeyEvent", {
            type, key: name, code: name === " " ? "Space" : name, windowsVirtualKeyCode: code,
            ...(name === "Enter" && type === "keyDown" ? { text: "\r", unmodifiedText: "\r" } : {}),
          });
        }
        await frame();
      };
      const pick = (scope, label) => `[...document.querySelectorAll("${scope} button")].find(button => (button.getAttribute("aria-label") || button.textContent.trim()) === ${JSON.stringify(label)})`;
      const click = async (scope, label) => {
        const hitTest = `(() => {
          const button = ${pick(scope, label)};
          if (!button) return null;
          button.scrollIntoView({ block: "nearest" });
          const box = button.getBoundingClientRect();
          const x = box.left + box.width / 2, y = box.top + box.height / 2;
          return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
        })()`;
        let point = await run(hitTest);
        for (let attempts = 0; !point && attempts < 30; attempts++) {
          await frame();
          point = await run(hitTest);
        }
        assert.ok(point, label + " is visible and tappable");
        for (const type of ["mousePressed", "mouseReleased"]) {
          await cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
        }
        await frame();
      };
      const until = async (expression) => {
        for (let tries = 0; tries < 100; tries++) {
          if (await run(expression)) return;
          await new Promise((done) => setTimeout(done, 50));
        }
        const shown = await run('document.body?.innerText.slice(0, 800) || ""');
        throw new Error("Home walk did not render: " + expression + ". Page: " + shown);
      };
      const load = async (query = "", ready = '!!document.querySelector("#inns button")') => {
        const prior = await run("performance.timeOrigin");
        await cdp("Page.navigate", { url: page.address + query });
        await until(`performance.timeOrigin !== ${prior} && location.search === ${JSON.stringify(query)} && (${ready})`);
      };
      const shot = async (name, tab = cdp) => {
        await tab("Runtime.evaluate", { expression: "document.fonts.ready.then(() => true)", awaitPromise: true });
        const { data } = await tab("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, name + ".png"), Buffer.from(data, "base64"));
      };

      mkdirSync(out, { recursive: true });
      for (const { width, height, mobile } of [
        { width: 1280, height: 800, mobile: false },
        { width: 390, height: 844, mobile: true },
      ]) {
        await cdp("Emulation.setDeviceMetricsOverride", { width, height, mobile, deviceScaleFactor: 1 });
        await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
        const showNavigation = async () => {
          if (!mobile) return;
          await click("main", "Menu");
          await until('document.querySelector("#rooms.open")?.getBoundingClientRect().left >= 0');
        };

        await load();
        assert.equal(await run('document.querySelector("main button.primary").textContent'), "Connect my agent");
        assert.match(await run('document.querySelector("main").innerText'), /private welcome chat/i);
        assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true);
        assert.equal(await run('document.querySelector("#inns img").decode().then(() => true, () => false)'), true);
        await shot(`home-welcome-${width}`);

        await showNavigation();
        assert.deepEqual(await run('[...document.querySelectorAll("#inns button")].map(button => button.getAttribute("aria-label"))'), ["The Prancing Pony", "Birch"]);
        assert.deepEqual(await run('[...document.querySelectorAll("#rooms button, #rooms h2")].map(item => item.textContent.trim())'), [
          "Friends", "My Agents", "Chats", "New chat", "Pony welcome", "Evening plans",
        ]);
        assert.equal(await run('document.querySelector("#rooms [aria-current]").textContent.trim()'), "Pony welcome");
        assert.equal(await run('document.querySelector("#rooms").getBoundingClientRect().left >= 0'), true);
        await shot(`home-navigation-${width}`);

        await run(`${pick("#rooms", "Friends")}.focus()`);
        await key("Tab", 9);
        assert.equal(await run("document.activeElement.textContent.trim()"), "My Agents");
        await key("Enter", 13);
        assert.equal(await run("document.querySelector('main h2').textContent"), "My Agents");
        await showNavigation();
        await run(`${pick("#rooms", "Pony welcome")}.focus()`);
        await key("Enter", 13);
        await click("main", "Connect my agent");
        assert.equal(await run("document.querySelector('main h2').textContent"), "My Agents");

        await showNavigation();
        await click("#rooms", "Evening plans, unread messages");
        assert.match(await run('document.querySelector("main").innerText'), /Evening plans with Rowan/);
        await showNavigation();
        await click("#rooms", "Friends");
        assert.equal(await run("document.querySelector('main h2').textContent"), "Friends");
        await showNavigation();
        await click("#inns", "The Prancing Pony");
        assert.match(await run('document.querySelector("main").innerText'), /Evening plans with Rowan/);
        await showNavigation();
        assert.equal(await run('document.querySelector("#rooms [aria-current]").textContent.trim()'), "Evening plans");
        await click("#inns", "Birch");
        assert.equal(await run("document.querySelector('main h2').textContent"), "Birch");

        await load("?empty");
        await showNavigation();
        assert.match(await run('document.querySelector("#rooms").innerText'), /No chats yet/);
        await click("#rooms", "New chat");
        assert.match(await run('document.querySelector("main").innerText'), /Choose participants/);
        await click("main", "Cancel");

        const fill = async (selector, value) => {
          await run(`document.querySelector(${JSON.stringify(selector)}).focus()`);
          await cdp("Input.insertText", { text: value });
        };
        await load("?group");
        await showNavigation();
        await click("#rooms", "Evening plans, unread messages");
        await showNavigation();
        await click("#rooms", "New chat");
        const checkboxes = 'document.querySelectorAll(".home-new-chat input[type=checkbox]")';
        await until(`${checkboxes}.length === 3 && document.activeElement.textContent === "Choose participants"`);
        assert.deepEqual(await run(`[...${checkboxes}].map(input => input.labels[0].textContent.trim())`),
          ["Aster Agent", "Birch agent Agent", "Rowan Friend"]);
        await key("Tab", 9);
        assert.equal(await run(`document.activeElement === ${checkboxes}[0]`), true);
        await key(" ", 32);
        assert.equal(await run(`${checkboxes}[0].checked`), true);
        await run(`${checkboxes}[1].labels[0].click(); true`);
        await frame();
        await run(`${checkboxes}[2].labels[0].click(); true`);
        await until('document.querySelector("#home-chat-recipients")?.textContent.includes("Aster, Birch agent, Rowan")');
        assert.equal(await run(`${pick(".home-new-chat", "Send message")}.disabled`), true);
        const firstMessage = "Aster, suggest a name. Birch agent, choose one and explain.";
        await fill("#home-first-message", firstMessage);
        await shot(`home-new-chat-${width}`);
        assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true);
        await click(".home-new-chat", "Send message");
        await until('document.querySelector(".home-new-chat [role=alert]")?.textContent.includes("couldn’t open")');
        assert.equal(await run("window.homeGroupRequests.sends.length"), 0);
        await click(".home-new-chat", "Send message");
        await until('document.querySelector(".home-new-chat [role=alert]")?.textContent.includes("couldn’t be confirmed")');
        assert.equal(await run('document.querySelector("#home-first-message").readOnly'), true);
        await click(".home-new-chat", "Back to Chats");
        assert.match(await run('document.querySelector("main").innerText'), /Evening plans with Rowan/);
        await showNavigation();
        await click("#rooms", "New chat");
        await until(`!!${pick(".home-new-chat", "Retry send")}`);
        // A second activation before the render commits must share the first in-flight request.
        await run(`(() => {
          const form = document.querySelector(".home-new-chat form");
          form.requestSubmit();
          form.requestSubmit();
        })()`);
        await until('document.querySelector("#rooms [aria-current]")?.textContent.includes("Aster, Birch agent, Rowan")');
        const groupRequests = await run("window.homeGroupRequests");
        const ids = ["agent-one", "agent-two", "contact-rowan"];
        assert.deepEqual(groupRequests.opens, [ids, ids]);
        assert.deepEqual(groupRequests.sends, Array(2).fill({
          room: "group-fixture", body: firstMessage, once: groupRequests.sends[0]?.once,
        }));
        assert.match(groupRequests.sends[0].once, /^[a-f0-9-]{36}$/);
        assert.deepEqual(await run("[...window.homeGroupDelivered.values()]"), [firstMessage]);
        const history = () => run('[...document.querySelectorAll(".home-history li p")].map(line => line.textContent)');
        await until('document.querySelector(".home-history")?.textContent.includes("Aster, suggest a name.")');
        assert.deepEqual(await history(), [firstMessage]);

        const messageField = "#home-chat-message";
        const followUp = "Tell me more about that choice.";
        await fill(messageField, followUp);
        await click('main section[aria-label]', "Send message");
        await until('document.querySelector(".home-history")?.textContent.includes("Tell me more")');
        assert.deepEqual(await history(), [firstMessage, followUp]);
        const followUpRequest = (await run("window.homeGroupRequests")).sends[2];
        assert.equal(followUpRequest.room, "group-fixture");
        assert.notEqual(followUpRequest.once, groupRequests.sends[0].once);

        const refused = "Fixture refusal";
        await fill(messageField, refused);
        await click('main section[aria-label]', "Send message");
        await until('document.querySelector(".home-composer [role=alert]")?.textContent.includes("couldn’t be confirmed")');
        await click('main section[aria-label]', "Retry send");
        await until('document.querySelector(".home-composer [role=alert]")?.textContent.includes("Check the conversation")');
        assert.equal(await run('document.querySelector("#home-chat-message").readOnly'), true);
        assert.equal(await run(`!!${pick("main section[aria-label]", "Send message")}`), false);
        assert.deepEqual((await run("window.homeGroupRequests")).sends.slice(3, 5),
          Array(2).fill({ room: "group-fixture", body: refused, once: (await run("window.homeGroupRequests")).sends[3].once }));
        await click('main section[aria-label]', "Refresh messages");
        await until('document.querySelector(".home-history")?.textContent.includes("Fixture refusal")');
        assert.deepEqual(await history(), [firstMessage, followUp, refused]);
        await click('main section[aria-label]', "Discard draft");
        const correction = "Corrected follow-up.";
        await fill(messageField, correction);
        await click('main section[aria-label]', "Send message");
        await until('document.querySelector(".home-history")?.textContent.includes("Corrected follow-up.")');
        assert.deepEqual(await history(), [firstMessage, followUp, refused, correction]);
        const correctedRequests = (await run("window.homeGroupRequests")).sends;
        assert.notEqual(correctedRequests[5].once, correctedRequests[3].once);
        assert.equal(correctedRequests[5].body, correction);

        await fill(messageField, "Immediate refusal");
        await click('main section[aria-label]', "Send message");
        await until('document.querySelector(".home-composer [role=alert]")?.textContent.includes("Shorten it")');
        assert.equal(await run('document.querySelector("#home-chat-message").readOnly'), false);
        await run('document.querySelector("#home-chat-message").select()');
        await fill(messageField, "Fixture lost on navigation");
        await click('main section[aria-label]', "Send message");
        await until('document.querySelector(".home-composer [role=alert]")?.textContent.includes("couldn’t be confirmed")');
        await showNavigation();
        await click("#rooms", "Pony welcome");
        await showNavigation();
        await click("#rooms", "Aster, Birch agent, Rowan");
        await until('document.querySelector(".home-history")?.textContent.includes("Fixture lost on navigation")');
        assert.equal(await run('document.querySelector("#home-chat-message").value'), "");
        assert.equal(await run("window.homeGroupRequests.sends.length"), 8);
        assert.deepEqual(await history(), [firstMessage, followUp, refused, correction, "Fixture lost on navigation"]);
        assert.match(await run('document.querySelector("#rooms [aria-current]").textContent'), /Aster, Birch agent, Rowan/);

        mock.reset();
        const emailReady = '!!document.querySelector("input[type=email]")';
        const codeReady = '!!document.querySelector("input[autocomplete=one-time-code]")';
        const storage = () => run("Object.values(sessionStorage)");
        const shown = () => run('document.querySelector("main").innerText');
        const pendingId = 'JSON.parse(sessionStorage.getItem("pony.home.challenge") || "{}").id';
        const fits = async () => assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true);
        const settled = `Promise.all([document.fonts.ready, document.readyState === "complete" || new Promise((done) => addEventListener("load", done, { once: true }))])
          .then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))`;
        const sameBoxes = (now, before, message) => {
          assert.equal(now.length, before.length, message);
          now.forEach((box, at) => {
            if (!box || !before[at]) return assert.equal(box, before[at], message);
            assert.equal(box[0], before[at][0], message);
            for (const side of [1, 2, 3, 4]) assert.ok(Math.abs(box[side] - before[at][side]) <= 0.5, `${message}: ${box} was ${before[at]}`);
          });
        };
        const places = () => run(`${settled}.then(() => [document.querySelector(".pony-card"), document.querySelector("main form"), window.pressed,
          ...document.querySelectorAll(".pony-card *:not(.home-account-said *, .home-wait > span)")].map((part) => {
            if (!part) return null;
            const { x, y, width, height } = part.getBoundingClientRect();
            return [part.tagName, x, y, width, height];
          }))`);
        const pressedIs = (state) => `document.activeElement === window.pressed && window.pressed.isConnected && (window.pressed.getAttribute("aria-disabled") === "true") === ${state}`;
        const saidInPlace = async (words) => {
          await until(`document.querySelector("main .home-account-error")?.textContent === ${JSON.stringify(words)}`);
          assert.equal(await run(`(() => {
            const [said, card, field] = ["main .home-account-error span", ".pony-card", "main input"].map((part) => document.querySelector(part).getBoundingClientRect());
            return said.height > 0 && said.top >= field.bottom && said.top - field.bottom < 24 && said.bottom <= card.bottom
              && said.left >= card.left && said.right <= card.right && said.top >= 0 && said.bottom <= innerHeight && said.left >= 0 && said.right <= innerWidth;
          })()`), true, words + " shows under its field, inside the card and the screen, at " + width);
        };
        const slotIs = (role, live) => run(`(() => {
          const slot = document.querySelector("main .home-account-said");
          return slot.getAttribute("role") === ${JSON.stringify(role)} && slot.getAttribute("aria-live") === ${JSON.stringify(live)};
        })()`);
        const slotSays = (words) => until(`!document.querySelector("main .home-account-error") && document.querySelector("main .home-account-said").textContent === ${JSON.stringify(words)}`);
        const spamNote = "Nothing yet? Look in your spam folder. If you asked more than once, use the newest email.";
        const pressSteady = async (label, waits, picture) => {
          const answer = holdAnswers();
          await run(`(window.pressed = ${pick("main", label)}).scrollIntoView({ block: "nearest" })`);
          const before = await places();
          await click("main", label);
          await until(pressedIs(true));
          assert.equal(await run("window.pressed.textContent"), waits);
          sameBoxes(await places(), before, label + " waits in place at " + width);
          await run("window.pressed.click(); document.querySelector('main form')?.requestSubmit(); true");
          await key("Enter", 13);
          assert.equal(await run("window.pressed.textContent"), waits);
          if (picture) await shot(`${picture}-${width}`);
          answer();
          return before;
        };
        await load("?account", emailReady);
        assert.equal(await run('document.querySelector("main h1").textContent'), "Sign in or create a free account");
        assert.match(await shown(), /^The Prancing Pony\n/);
        assert.match(await shown(), /We’ll email you a six-digit code\./);
        assert.deepEqual(await run('[...document.querySelectorAll("main a")].map(link => [link.textContent, link.href])'), [
          ["terms", "https://prancingpony.chat/terms"], ["privacy policy", "https://prancingpony.chat/privacy"],
          ["About The Prancing Pony", "https://prancingpony.chat/"],
        ]);
        assert.doesNotMatch(await shown(), /\bHome\b/);
        await slotSays("We’ll email you a six-digit code.");
        assert.equal(await slotIs(null, "off"), true, "the help text is not announced as news");
        await fits();
        await shot(`home-sign-in-${width}`);
        await fill("input[type=email]", email);
        const refusedEmail = "That email address can’t be used here. Check it and try again.";
        mock.refuseNextCode(400, refusedEmail);
        const beforeEmail = await pressSteady("Email me a code", "One moment…", "home-sign-in-waiting");
        await saidInPlace(refusedEmail);
        assert.equal(await slotIs("alert", null), true, "an error is an alert");
        assert.equal(await run('document.querySelector("#home-sign-in-email").getAttribute("aria-invalid")'), "true");
        assert.equal(await run('document.querySelector("#home-sign-in-email").getAttribute("aria-describedby")'), "home-account-said");
        sameBoxes(await places(), beforeEmail, "a refused email moves nothing at " + width);
        await fits();
        await shot(`home-email-refused-${width}`);
        const answerEmail = holdAnswers();
        await click("main", "Email me a code");
        await slotSays("We’ll email you a six-digit code.");
        assert.equal(await run('document.querySelector("#home-sign-in-email").getAttribute("aria-invalid")'), "false");
        const cleared = await places();
        answerEmail();
        sameBoxes(cleared, beforeEmail, "the help text comes back and nothing moves at " + width);
        await until('document.querySelector("main").innerText.includes("That code has run out. Ask for a new one.")');
        await pressSteady("Send a new code", "One moment…");
        await until(`${codeReady} && ${pendingId} === "fixture-challenge-2"`);
        assert.deepEqual((await storage()).map(kept => Object.keys(JSON.parse(kept)).sort()), [["email", "expiresAt", "id"]]);
        await load("?account", codeReady);
        assert.equal(await run('document.querySelector("main h1").textContent'), "Check your email");
        assert.match(await shown(), /We sent a six-digit code to rowan@example\.test\. It works for 10 minutes\./);
        assert.match(await shown(), /Look in your spam folder\. If you asked more than once, use the newest email\./);
        assert.doesNotMatch(await shown(), /\bHome\b/);
        await slotSays(spamNote);
        assert.equal(await run('document.querySelector("#home-sign-in-code").getAttribute("aria-describedby")'), "home-account-hint home-account-said");
        await fits();
        await shot(`home-enter-code-${width}`);
        await fill("input[autocomplete=one-time-code]", "654321");
        const beforeCode = await pressSteady("Continue", "One moment…", "home-enter-code-waiting");
        await saidInPlace("That code didn’t work. Type the code from the newest email, or ask for a new one.");
        sameBoxes(await places(), beforeCode, "a refused code moves nothing at " + width);
        assert.equal(await run('document.querySelector("#home-sign-in-code").getAttribute("aria-invalid")'), "true");
        assert.equal(await run('document.querySelector("#home-sign-in-code").value'), "");
        assert.equal(await run('document.activeElement === document.querySelector("#home-sign-in-code")'), true);
        await fits();
        await shot(`home-wrong-code-${width}`);
        await cdp("Emulation.setDeviceMetricsOverride", { width: width / 2, height, mobile, deviceScaleFactor: 2 });
        await run("window.pressed = null");
        await frame();
        const longestAtDouble = await places();
        await click("main", "Use a different email");
        await until(emailReady);
        await slotSays("We’ll email you a new code.");
        assert.equal(await run('document.querySelector("#home-sign-in-email").getAttribute("aria-invalid")'), "false", "a refused code leaves the email field unmarked");
        await click("main", "I already have a code");
        await until(codeReady);
        await slotSays(spamNote);
        assert.equal(await run('document.querySelector("#home-sign-in-code").getAttribute("aria-invalid")'), "false");
        sameBoxes(await places(), longestAtDouble, "the longest message and the help text take the same room at twice the size, at " + width);
        await shot(`home-enter-code-double-${width}`);
        await cdp("Emulation.setDeviceMetricsOverride", { width, height, mobile, deviceScaleFactor: 1 });
        await frame();
        const tooMany = "Too many codes for now. Wait a few minutes, then ask for a new one.";
        mock.refuseNextCode(429, tooMany);
        const beforeRefusal = await pressSteady("Send a new code", "One moment…");
        await saidInPlace(tooMany);
        assert.equal(await run(pressedIs(false)), true, "Send a new code keeps focus after a refusal");
        sameBoxes(await places(), beforeRefusal, "a refused new code moves nothing at " + width);
        await shot(`home-new-code-refused-${width}`);
        const beforeNewCode = await pressSteady("Send a new code", "One moment…");
        await until(`${codeReady} && ${pendingId} === "fixture-challenge-3"`);
        await slotSays("New code sent. The older one no longer works.");
        assert.equal(await slotIs(null, "polite"), true, "a notice is announced politely");
        assert.equal(await run(pressedIs(false)), true, "Send a new code keeps focus after its answer");
        assert.equal(await run("window.pressed.textContent"), "Send a new code");
        sameBoxes(await places(), beforeNewCode, "a new code moves nothing at " + width);
        await shot(`home-new-code-${width}`);
        await fill("input[autocomplete=one-time-code]", code);
        await run(`(() => {
          const form = document.querySelector("main form");
          form.requestSubmit();
          ${pick("main", "Send a new code")}.click();
          form.requestSubmit();
        })()`);
        await until('document.querySelector("main").innerText.includes("private welcome chat")');
        assert.deepEqual(await storage(), []);
        assert.equal(await run("Object.values(localStorage).length"), 0);
        assert.equal(await run("location.search"), "?account");
        await load("?account", '!!document.querySelector("#inns button")');
        await click("main", "Sign out");
        await until(emailReady);
        await slotSays("You’re signed out.");
        assert.deepEqual(mock.requests.map(({ action, method, body }) => [action, method, body]), [
          ["session", "GET", ""],
          ["code", "POST", { email }],
          ["code", "POST", { email }],
          ["code", "POST", { email }],
          ["session", "GET", ""],
          ["verify", "POST", { challengeId: "fixture-challenge-2", code: "654321" }],
          ["code", "POST", { email }],
          ["code", "POST", { email }],
          ["logout", "POST", ""],
          ["code", "POST", { email }],
          ["verify", "POST", { challengeId: "fixture-challenge-3", code }],
          ["session", "GET", ""],
          ["session", "GET", ""],
          ["logout", "POST", ""],
        ]);
        assert.ok(mock.requests.filter(({ method }) => method === "POST").every(({ origin }) => origin === new URL(page.address).origin));
        mock.revokeNextVerification();
        await fill("input[type=email]", email);
        await click("main", "Email me a code");
        await until(codeReady);
        await fill("input[autocomplete=one-time-code]", code);
        await click("main", "Continue");
        await until('document.querySelector("main .home-account-error")?.textContent === "That sign-in didn’t finish. Ask for a new code."');
        assert.equal(await run(emailReady), true);
        assert.equal(await run('!!document.querySelector("#inns button")'), false);
        assert.deepEqual(await storage(), []);
        console.log(`ok ${width}×${height} Home component fixture`);

        const homeUrl = new URL("/home", canonical.address).href;
        const visit = async (query, ready) => {
          const prior = await run("performance.timeOrigin");
          await cdp("Page.navigate", { url: homeUrl + query });
          await until(`performance.timeOrigin !== ${prior} && location.pathname === "/home" && (${ready})`);
        };
        const address = `home-${width}@example.test`;
        walkNetwork = "203.0.113." + (mobile ? 10 : 9);
        const ready = '!!document.querySelector("main .home-welcome")';
        service.edge.HOME_SIGNUP_ONLY = "true";
        service.env.HOME_SIGNUP_ONLY = "true";
        const go = async (path, ready) => {
          const prior = await run("performance.timeOrigin");
          await cdp("Page.navigate", { url: new URL(path, canonical.address).href });
          await until(`performance.timeOrigin !== ${prior} && (${ready})`);
        };
        const title = (words) => `document.querySelector("main h1")?.textContent === ${JSON.stringify(words)}`;
        const cardLook = () => run(`${settled}.then(() => {
          const card = getComputedStyle(document.querySelector(".pony-card")), page = getComputedStyle(document.querySelector("main"));
          return [card.backgroundColor, card.borderRadius, page.backgroundColor, getComputedStyle(document.querySelector("main h1")).fontFamily].join(" | ");
        })`);
        const follow = (words) => run(`[...document.querySelectorAll("main a")].find(link => link.textContent === ${JSON.stringify(words)}).click()`);
        await go("/", `location.pathname === "/home" && ${emailReady}`);
        const look = await cardLook();
        await go("/login", title("This page isn’t here"));
        assert.match(await shown(), /^The Prancing Pony\n/);
        assert.match(await shown(), /The address may be mistyped, or this part of The Prancing Pony isn’t open\./);
        assert.equal(await cardLook(), look);
        await fits();
        await shot(`home-closed-path-${width}`);
        await follow("Create an account or sign in");
        await until(`location.pathname === "/home" && ${emailReady}`);
        await fill("input[type=email]", address);
        await click("main", "Email me a code");
        await until(codeReady);
        assert.match(await shown(), new RegExp("We sent a six-digit code to " + address.replace(".", "\\.") + "\\. It works for 10 minutes\\."));
        const letter = service.letters.findLast(({ to }) => to === address);
        assert.equal(letter.subject, "Your Prancing Pony sign-in code");
        assert.match(letter.text, /^Welcome to The Prancing Pony! Here’s your code to get in\.\n\n\d{6}\n\nIt works for 10 minutes\./);
        assert.doesNotMatch(letter.subject + letter.text, /\bHome\b/);
        await fill("input[autocomplete=one-time-code]", /\b\d{6}\b/.exec(letter.text)[0]);
        await click("main", "Continue");
        const signedUp = title("You’re signed in");
        await until(signedUp);
        assert.equal(await run('!!document.querySelector("nav#inns a.inn")'), false, "the fixture offers no production workspace start");
        await fits();
        await shot(`home-signup-new-${width}`);
        const unreachable = "We couldn’t reach The Prancing Pony. Check your connection and try again.";
        dropNextAccountAnswer = true;
        await click("main", "Sign out");
        await until(`document.querySelector("main .home-account-error")?.textContent === ${JSON.stringify(unreachable)}`);
        assert.equal(await slotIs("alert", null), true);
        await click("main", "Sign out");
        await until(emailReady);
        await fill("input[type=email]", address);
        await click("main", "Email me a code");
        await until(codeReady);
        await fill("input[autocomplete=one-time-code]", /\b\d{6}\b/.exec(service.letters.findLast(({ to }) => to === address).text)[0]);
        await click("main", "Continue");
        await until(signedUp);
        await visit("?chat=private", signedUp);
        assert.equal(await run('!!document.querySelector("#rooms")'), true);
        assert.equal(await run('!!document.querySelector("#rooms button")'), false);
        assert.match(await shown(), /If someone sent you an invitation/);
        await fits();
        await shot(`home-signup-verified-${width}`);
        await go("/workspaces/agents", title("Agents aren’t open yet"));
        assert.match(await shown(), /Connecting your own agents to an account isn’t open yet\. There is nothing to set up here for now\./);
        assert.doesNotMatch(await shown(), /Sign in|\bHome\b/);
        assert.equal(await cardLook(), look);
        await fits();
        await shot(`home-agents-closed-${width}`);
        await follow("Back to your account");
        await until(`location.pathname === "/home" && ${signedUp}`);
        delete service.edge.HOME_SIGNUP_ONLY;
        delete service.env.HOME_SIGNUP_ONLY;
        await visit("", ready);
        assert.equal(await run('document.querySelectorAll("#rooms button").length'), 4);
        assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true);
        const teamOrigin = "https://pony.test";
        const team = makeEnv({ HOME_INVITE_ORIGIN: origin, ROOM_INVITES: "true" });
        const teamCall = serverOn(team);
        const { data: { code: inviteCode } } = await teamCall("POST", "/api/invites", OWNER, { uses: 1 });
        const { data: joined } = await teamCall("POST", "/api/invites/redeem", null, {
          code: inviteCode, name: "walk-member", continue_home: true,
        });
        service.edge.CONNECTOR_WORKSPACES.team = {
          name: "Fixture Team", origin: teamOrigin, binding: "INN_TEAM", home_invite_binding: "INN_TEAM_HOME",
        };
        service.edge.INN_TEAM = { fetch() { throw new Error("unexpected workspace HTTP request"); } };
        service.edge.INN_TEAM_HOME = new WorkspaceHomeInvites({}, team);
        assert.equal((await service.call("invite", browserCookie, {
          origin: teamOrigin, receipt: joined.home.receipt, attempt: "a".repeat(64),
        })).status, 200);
        const invitedWelcome = 'document.querySelector(".home-welcome")?.textContent.includes("You joined Fixture Team")';
        const wrongOrigin = "https://wrong.example";
        const inviteAlert = `[...document.querySelectorAll("main [role=alert]")].some((alert) =>
          alert.textContent.startsWith("The workspace invitation couldn’t open."))`;
        const openingChats = `[...document.querySelectorAll("main [role=status]")].some((status) =>
          status.textContent === "Opening your chats…")`;
        const invitedContent = `document.querySelector("main").textContent.includes("Fixture Team") ||
          !!document.querySelector('main a[href="${teamOrigin}/"]')`;
        const chatList = Promise.withResolvers();
        heldChatList = chatList.promise;
        try {
          await visit("?workspace=" + encodeURIComponent(wrongOrigin), `(${inviteAlert}) && (${openingChats})`);
          assert.equal(await run(ready), false, "Pony welcome waits for chats even after the invitation is refused");
          assert.equal(await run(invitedContent), false, "the mismatch exposes neither the workspace name nor its link while chats load");
        } finally {
          heldChatList = undefined;
          chatList.resolve();
        }
        await until(`(${inviteAlert}) && (${ready}) && !(${openingChats})`);
        assert.equal(await run(invitedWelcome), false);
        assert.equal(await run(invitedContent), false, "the settled mismatch exposes neither the workspace name nor its link");
        assert.equal(await run('new URLSearchParams(location.search).get("workspace")'), wrongOrigin);
        await visit("?workspace=" + encodeURIComponent(teamOrigin), invitedWelcome);
        assert.equal(await run(inviteAlert), false);
        assert.equal(await run('new URLSearchParams(location.search).has("workspace")'), false);
        assert.equal(await run(`document.querySelector('.home-welcome a').href`), teamOrigin + "/");
        await click("main", "Connect my agent");
        const prefill = `document.querySelector('[aria-label="Invited workspace"]')?.textContent.includes("Selected workspace Fixture Team")`;
        await until(prefill);
        await visit("?pane=agents", prefill);
        await team.DIRECTORY.get("directory").setGrantAccessHash("walk-member", await sha256("replacement-key"));
        await visit("", ready);
        assert.equal(await run(invitedWelcome), false);
        delete service.edge.CONNECTOR_WORKSPACES.team;
        await click("main", "Sign out");
        await until(emailReady);
        service.edge.HOME_PLUGIN_CONNECT = "true";
        const firstAddress = `first-agent-${width}@example.test`;
        const actions = [];
        const started = performance.now();
        const act = async (scope, label) => {
          await click(scope, label);
          actions.push(label);
        };
        await fill("input[type=email]", firstAddress);
        await act("main", "Email me a code");
        await until(codeReady);
        const firstCode = /\b\d{6}\b/.exec(service.letters.findLast(({ to }) => to === firstAddress).text)[0];
        await fill("input[autocomplete=one-time-code]", firstCode);
        await act("main", "Continue");
        await until(title("Your profile"));
        await shot(`home-first-profile-${width}`);
        await fill("#pony-profile-handle", "walk-" + width);
        await act("main", "Save profile");
        await until('document.querySelector("#rooms [aria-current]")?.textContent === "My Agents"');
        await until(`!!${pick(".home-agents", "Connect an agent")}`);
        await shot(`home-first-agents-${width}`);
        await act(".home-agents", "Connect an agent");
        await until('document.querySelector("dialog[open] [aria-current=step]")?.textContent === "Choose"');
        await shot(`home-first-picker-${width}`);
        await act(".home-agents", "Codex");
        await until('document.querySelector("dialog[open] [aria-current=step]")?.textContent === "Configure"');
        await run('document.querySelector(".home-agent-setup input").value = ""; true');
        await fill(".home-agent-setup input", "Walk agent " + width);
        await act(".home-agents", "Continue to setup");
        const waiting = 'document.querySelector("main").innerText.includes("Waiting for the agent app")';
        await until(waiting);
        assert.match(await run('document.querySelector(".home-agent-setup code").textContent'), /direct MCP server named pony-home-test.*Pause for me to approve private chat access\./);
        await visit("?pane=agents", waiting);
        await shot(`home-first-resumed-${width}`);

        const keys = pkce();
        const authorizationUrl = new URL("/oauth/authorize", canonical.address);
        authorizationUrl.search = new URLSearchParams({
          client_id: codexClient, redirect_uri: callback, state: "walk-" + width,
          code_challenge_method: "S256", code_challenge: keys.challenge, response_type: "code", resource: origin + "/mcp",
        });
        callbackLocation = undefined;
        consentPolicy = undefined;
        const target = await cdp("Target.createTarget", { url: authorizationUrl.href });
        const approve = await tabOpenedAt(port, (address) => address === authorizationUrl.href);
        let authCode;
        try {
          await approve.cdp("Emulation.setDeviceMetricsOverride", { width, height, mobile, deviceScaleFactor: 1 });
          const review = async (expression) => (await approve.cdp("Runtime.evaluate", {
            expression, returnByValue: true, awaitPromise: true,
          })).result.value;
          for (let attempt = 0; attempt < 100 && !await review('document.querySelector("button[data-kind=primary]")?.textContent === "Allow private chats"'); attempt++) {
            await new Promise((done) => setTimeout(done, 50));
          }
          const approval = await review("document.querySelector('main')?.innerText");
          assert.match(approval, new RegExp("Agent: Walk agent " + width));
          assert.match(approval, /Workspace: Personal chats/);
          assert.match(approval, /Codex \(chatgpt.com\).*read and reply in private conversations it joins/);
          await shot(`home-first-consent-${width}`, approve.cdp);
          const point = await review(`(() => {
            const button = document.querySelector("button[data-kind=primary]");
            button.scrollIntoView({ block: "center" });
            const { x, y, width, height } = button.getBoundingClientRect();
            return { x: x + width / 2, y: y + height / 2 };
          })()`);
          for (const type of ["mousePressed", "mouseReleased"]) {
            await approve.cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
          }
          actions.push("Allow private chats");
          for (let attempt = 0; attempt < 100 && !callbackLocation; attempt++) {
            await new Promise((done) => setTimeout(done, 50));
          }
          assert.equal(callbackLocation?.searchParams.get("state"), "walk-" + width);
          authCode = callbackLocation?.searchParams.get("code");
          assert.ok(authCode, "the fixture app received the authorization code through the unmodified form redirect");
          assert.equal(callbackLocation.searchParams.get("iss"), origin);
          assert.equal(consentPolicy.split("; ").find((directive) => directive.startsWith("form-action ")),
            "form-action 'self' " + new URL(callback).origin);
        } finally {
          approve.leave();
          await cdp("Target.closeTarget", { targetId: target.targetId });
        }
        const exchange = await provider("/oauth/token", { body: new URLSearchParams({
          grant_type: "authorization_code", client_id: codexClient, code: authCode,
          code_verifier: keys.verifier, redirect_uri: callback, resource: origin + "/mcp",
        }) });
        assert.equal(exchange.status, 200);
        const { access_token: token } = await exchange.json();
        const tool = async (name, input = {}) => {
          const response = await provider("/mcp", { token, body: JSON.stringify({
            jsonrpc: "2.0", method: "tools/call", id: 1, params: { name, arguments: input },
          }) });
          const { result } = await response.json();
          assert.equal(result.isError, undefined);
          return result;
        };
        await tool("list_workspaces");
        const account = await service.signIn(firstAddress);
        const [{ installation: initialInstallation }] = service.directory.homeAgentsFor(account.accountId);
        const installs = service.edge.DIRECTORY.get("directory").sql;
        const initialExpiry = installs.exec("SELECT expires FROM connector_installations WHERE installation = ?", initialInstallation).toArray()[0].expires;
        assert.deepEqual((await (await service.call("conversations/list_rooms", account.cookie, {})).json()).rooms, []);
        installs.exec("UPDATE connector_installations SET expires = 0 WHERE installation = ?", initialInstallation);
        try {
          const ended = "sign-in for Walk agent " + width + " has ended.";
          const advice = "Choose Sign in again in My Agents to reconnect it.";
          await visit("?pane=chats", ready);
          await showNavigation();
          await click("#rooms", "Pony welcome");
          await until(`document.querySelector(".home-welcome")?.textContent.includes(${JSON.stringify(ended)})`);
          assert.match(await run('document.querySelector(".home-welcome").textContent'), new RegExp(advice));
          assert.doesNotMatch(await run('document.querySelector(".home-welcome").textContent'), /existing chats/i);
          await shot(`home-expired-empty-welcome-${width}`);
          await showNavigation();
          await click("#rooms", "New chat");
          await until(`document.querySelector(".home-new-chat").textContent.includes(${JSON.stringify(ended)})`);
          assert.match(await run('document.querySelector(".home-new-chat").textContent'), new RegExp(advice));
          assert.doesNotMatch(await run('document.querySelector(".home-new-chat").textContent'), /existing chats/i);
          await shot(`home-expired-empty-picker-${width}`);
          await click(".home-new-chat", "Open My Agents");
          await until(`!!${pick(".home-agent-list", "Sign in again")}`);
          assert.doesNotMatch(await run('document.querySelector("main").textContent'), /Resume setup for Walk agent/);
          assert.match(await run('document.querySelector(".home-agent-list").textContent'), new RegExp(advice));
          assert.doesNotMatch(await run('document.querySelector(".home-agent-list").textContent'), /existing chats/i);
          await shot(`home-expired-empty-card-${width}`);
        } finally {
          installs.exec("UPDATE connector_installations SET expires = ? WHERE installation = ?", initialExpiry, initialInstallation);
        }
        await visit("?pane=agents", 'document.querySelector("main").innerText.includes("Approval saved. Return to Codex to finish connecting.")');
        assert.equal(await run('document.querySelector("main").innerText.includes("Send a hello")'), false);
        await tool("hello", { workspace: "home" });
        await until(`!!${pick(".home-agents", "Send a hello")}`);
        await act(".home-agents", "Send a hello");
        await until('document.querySelector("main").innerText.includes("Waiting for your agent to reply")');

        const [{ name: agentRoom }] = (await (await service.call("conversations/list_rooms", account.cookie, {})).json()).rooms;
        const [question] = (await (await service.call("conversations/read", account.cookie, { room: agentRoom, peek: true })).json()).messages;
        const reply = "Hello from the fixture agent";
        await tool("say", { workspace: "home", room: agentRoom, re: question.seq, body: reply });
        await until(`document.querySelector(".home-agent-setup blockquote")?.textContent === ${JSON.stringify(reply)}`);
        assert.equal(await run(`!!${pick(".home-agents", "Connect a second runtime")}`), true);
        await shot(`home-agent-reply-${width}`);
        await click(".home-agents", "Connect a second runtime");
        assert.equal(await run(`!!${pick(".home-agents", "Claude Code")}`), true);
        assert.equal(await run(`!!${pick(".home-agents", "Codex")}`), false);
        await run(`document.querySelector('dialog button[aria-label="Close setup"]').click(); true`);
        await until('!document.querySelector("dialog[open]")');
        await click("main", "Resume setup for Walk agent " + width);
        await until(`document.querySelector(".home-agent-setup blockquote")?.textContent === ${JSON.stringify(reply)}`);
        await act(".home-agent-setup", "Open chat");
        await until(`document.querySelector(".home-history")?.textContent.includes(${JSON.stringify(reply)})`);
        assert.equal(await run('new URLSearchParams(location.search).get("chat")'), agentRoom);
        const replyVisible = `document.querySelector(".home-history")?.textContent.includes(${JSON.stringify(reply)})`;
        await visit("?chat=" + agentRoom, replyVisible);
        assert.equal(await run(replyVisible), true);
        assert.deepEqual(await run('[...document.querySelectorAll(".home-history strong")].map(node => node.textContent)'),
          ["@walk-" + width, "Walk agent " + width]);
        assert.equal(await run(`(() => {
          const title = document.querySelector(".head h2");
          return title.textContent === "Walk agent ${width}" && title.scrollWidth <= title.clientWidth && title.scrollHeight <= title.clientHeight;
        })()`), true, "the conversation title fits without being clipped");
        await shot(`home-first-reply-reloaded-${width}`);
        writeFileSync(join(out, `home-first-reply-${width}.json`), JSON.stringify({
          viewport: { width, height }, submittedFields: ["Email address", "Six-digit code", "Username", "Agent name"],
          actions, elapsedMsIncludingFixtureWaits: Math.round(performance.now() - started),
          consent: "Read and reply in private conversations it joins", persistedAfterReload: true,
          recovery: ["Setup resumed after reloading", "Setup reopened from My Agents"],
        }, null, 2) + "\n");
        await showNavigation();
        await click("#rooms", "My Agents");
        await until(`document.querySelector(".home-agent-list")?.textContent.includes("Walk agent ${width}")`);
        await click(".home-agent-list", "Open chat");
        await until(`document.querySelector(".home-history")?.textContent.includes(${JSON.stringify(reply)})`);
        assert.equal(await run('new URLSearchParams(location.search).get("chat")'), agentRoom);
        await showNavigation();
        await click("#rooms", "New chat");
        await until('document.querySelectorAll(".home-new-chat input[type=checkbox]").length === 1');
        assert.match(await run('document.querySelector(".home-new-chat").innerText'), new RegExp("Walk agent " + width + " Codex"));
        await click(".home-new-chat", "Cancel");
        await showNavigation();
        await click("#rooms", "My Agents");
        await click(".home-agent-list", "Disconnect from Personal chats");
        await until('document.querySelector(".home-agent-list")?.textContent.includes("Disconnected")');
        await showNavigation();
        await click("#rooms", "New chat");
        await until(`!!${pick(".home-new-chat", "Open My Agents")}`);
        assert.equal(await run(`!!${pick(".home-new-chat", "Connect my agent")}`), false);
        assert.match(await run('document.querySelector(".home-new-chat").innerText'), /Reconnect Walk agent/);
        await shot(`home-disconnected-picker-${width}`);
        await click(".home-new-chat", "Open My Agents");
        await until('document.querySelector(".home-agent-list")?.textContent.includes("Disconnected")');
        assert.equal(await run('!!document.querySelector("dialog[open]")'), false);
        await showNavigation();
        await click("#rooms", "Pony welcome");
        await until(`!!${pick(".home-welcome", "Open My Agents")}`);
        assert.doesNotMatch(await run('document.querySelector(".home-welcome").textContent'), /Connect an agent to get started/);
        await click(".home-welcome", "Open My Agents");
        await until('document.querySelector(".home-agent-list")?.textContent.includes("Disconnected")');
        await click(".home-agents", "Connect an agent");
        await until('document.querySelector("dialog[open] [aria-current=step]")?.textContent === "Choose"');
        assert.equal(await run('document.querySelector(".home-agent-heading h1")?.textContent'), "Your agents");
        await click("dialog", "Close setup");
        await click(".home-agent-list", "Reconnect to Personal chats");
        await until(`!!${pick(".home-agent-card.home-content", "Allow private chats")}`);
        await click(".home-agent-card.home-content", "Allow private chats");
        await until('document.querySelector(".home-agent-list")?.textContent.includes("Waiting for check-in")');
        const [{ installation }] = service.directory.homeAgentsFor(account.accountId);
        const installed = service.edge.DIRECTORY.get("directory").sql;
        const [{ expires }] = installed.exec("SELECT expires FROM connector_installations WHERE installation = ?", installation).toArray();
        installed.exec("UPDATE connector_installations SET expires = 0 WHERE installation = ?", installation);
        try {
          await visit("?pane=chats", ready);
          await showNavigation();
          await click("#rooms", "New chat");
          await until('document.querySelector(".home-new-chat").innerText.includes("sign-in for Walk agent ' + width + ' has ended")');
          assert.equal(await run(`!!${pick(".home-new-chat", "Connect my agent")}`), false);
          await shot(`home-expired-picker-${width}`);
          await click(".home-new-chat", "Open My Agents");
          await until('document.querySelector(".home-agent-list")?.textContent.includes("has ended")');
          assert.equal(await run('!!document.querySelector("dialog[open]")'), false);
          assert.equal(await run(`!!${pick(".home-agent-list", "Reconnect to Personal chats")}`), false);
          await until(`!!${pick(".home-agent-list", "Sign in again")} &&
            !document.querySelector(".home-pane").getAnimations().some(animation => animation.playState === "running")`);
          await click(".home-agent-list", "Sign in again");
          await until('document.querySelector("dialog[open] .home-open-codex") !== null');
          assert.equal(await run('document.querySelector("dialog[open] input") === null'), true);
          assert.match(await run('document.querySelector("dialog[open] code").textContent'), /pony-home-test-chats.*fresh OAuth sign-in/);
          await shot(`home-expired-sign-in-${width}`);
          const recoveryUrl = new URL(authorizationUrl);
          recoveryUrl.searchParams.set("state", "recover-walk-" + width);
          recoveryUrl.searchParams.set("code_challenge", pkce().challenge);
          const recoveryTarget = await cdp("Target.createTarget", { url: recoveryUrl.href });
          const recovery = await tabOpenedAt(port, (address) => address === recoveryUrl.href);
          try {
            await recovery.cdp("Emulation.setDeviceMetricsOverride", { width, height, mobile, deviceScaleFactor: 1 });
            const readRecovery = async () => (await recovery.cdp("Runtime.evaluate", {
              expression: "document.querySelector('main')?.innerText", returnByValue: true,
            })).result.value;
            let wording;
            for (let retry = 0; retry < 100 && !wording; retry++) {
              wording = await readRecovery();
              if (!wording) await new Promise((done) => setTimeout(done, 50));
            }
            assert.match(wording, new RegExp("This reconnects Walk agent " + width + " and restores its access to Personal chats"));
            assert.match(wording, /Allow private chats/);
            await shot(`home-recovery-consent-${width}`, recovery.cdp);
          } finally {
            recovery.leave();
            await cdp("Target.closeTarget", { targetId: recoveryTarget.targetId });
          }
          await click("dialog", "Close setup");
        } finally {
          installed.exec("UPDATE connector_installations SET expires = ? WHERE installation = ?", expires, installation);
        }
        delete service.edge.HOME_PLUGIN_CONNECT;
        await visit("", ready);
        await until(ready);
        await shot(`home-canonical-${width}`);
        await showNavigation();
        await click("#rooms", "New chat");
        await until(`!!${pick(".home-new-chat", "Open My Agents")}`);
        assert.equal(await run('!!document.querySelector(".home-new-chat input[type=checkbox]")'), false);
        await click(".home-new-chat", "Cancel");
        await until(ready);

        // Seed an authorized private room with the same signed-in account.
        const who = await (await service.call("conversations/hello", account.cookie, {})).json();
        const other = service.directory.provisionHomeHolder(crypto.randomUUID());
        const room = "dm-home-" + (await sha256(account.accountId)).slice(0, 32) + "-" + "d".repeat(24);
        assert.equal(service.directory.openHomeGroup({ room, sides: [
          { name: who.nick, holder: who.nick }, { name: other.nick, holder: other.holder },
        ] }).room, room);
        const message = "Private Home walk message";
        assert.equal((await service.call("conversations/say", account.cookie, { room, body: message })).status, 200);
        await visit("", ready);
        await showNavigation();
        await click("#rooms", other.nick);
        const historyReady = `!!document.querySelector(".home-history")?.textContent.includes(${JSON.stringify(message)})`;
        await until(historyReady);
        assert.equal(await run('new URLSearchParams(location.search).get("chat")'), room);
        await run("history.back(); true");
        await until(ready);
        await run("history.forward(); true");
        await until(historyReady);
        const browserReply = "Follow-up from Home";
        await fill(messageField, browserReply);
        await click("main section[aria-label]", "Send message");
        const replyReady = 'document.querySelector(".home-history")?.textContent.includes("Follow-up from Home")';
        await until(replyReady);
        await visit("?chat=" + room, replyReady);
        assert.deepEqual(await history(), [message, browserReply]);
        assert.equal(await run('document.querySelector("#home-chat-message").value'), "");
        assert.equal(await run(`!!${pick("main section[aria-label]", "Retry send")}`), false);
        await showNavigation();
        await click("#rooms", "My Agents");
        await showNavigation();
        await click("#rooms", other.nick);
        await until(historyReady);
        await visit("?chat=denied", '!!document.querySelector("[role=alert]")?.textContent.includes("This conversation is unavailable")');
        assert.equal(await run(historyReady), false);
        await click("main", "Sign out");
        await until(emailReady);
        await visit("?chat=" + room, emailReady);
        assert.equal(await run(historyReady), false);
        service.edge.HOME_PLUGIN_CONNECT = "true";
        const returning = await service.signIn(`returning-no-chats-${width}@example.test`, "203.0.113.42");
        assert.equal((await service.call("account/profile", returning.cookie, { handle: "returning-" + width })).status, 200);
        const returningName = "Returning agent " + width;
        const returningId = "agent-returning-" + width;
        assert.equal(service.directory.registerHomeAgent(returning.accountId, "app-returning-" + width, returningId, returningName, "codex"), true);
        assert.deepEqual((await (await service.call("conversations/list_rooms", returning.cookie, {})).json()).rooms, []);
        const [homeCookie, homeValue] = returning.cookie.split("=");
        const seeded = await cdp("Network.setCookie", {
          name: homeCookie, value: homeValue, url: canonical.address, path: "/", secure: true, httpOnly: true, sameSite: "Strict",
        });
        assert.equal(seeded.success, true);
        await cdp("Network.deleteCookies", { name: "__Host-pony-connector", url: canonical.address });
        const enableChats = `!!${pick(".home-agent-list", "Set up Personal chats")}`;
        await visit("?pane=agents", enableChats);
        assert.equal(await run(`!!${pick(".home-agent-list", "Sign in again")}`), false);
        assert.doesNotMatch(await run('document.querySelector(".home-agent-list").textContent'), /Disconnected/);
        const existingDialog = 'document.querySelector("dialog[open] .home-open-codex") !== null';
        const startsBefore = existingStarts.length;
        const navigation = await run("performance.timeOrigin");
        const hasConnectorCookie = async () => (await cdp("Network.getCookies", { urls: [canonical.address] }))
          .cookies.some(({ name }) => name === "__Host-pony-connector");
        assert.equal(await hasConnectorCookie(), false, "the returning browser starts without a connector cookie");
        maskExistingStart = true;
        await click(".home-agent-list", "Set up Personal chats");
        await until(existingDialog);
        assert.equal(await run("performance.timeOrigin"), navigation, "one click opens the dialog without navigation even when the edge hides the complete acknowledgement");
        assert.equal(maskExistingStart, false);
        assert.equal(await hasConnectorCookie(), true, "setup read-back restores the missing browser cookie");
        assert.deepEqual(existingStarts.slice(startsBefore), [{ status: 204, preference: "return=minimal" }]);
        assert.equal(await run('document.querySelectorAll("dialog[open]").length'), 1);
        assert.equal(await run('document.querySelector("dialog h3").textContent'), "Connect " + returningName);
        assert.equal(await run('document.querySelector("dialog input") === null'), true);
        const readBack = () => run('fetch("/api/home/agents/setup").then(response => response.json())');
        const { setup: saved } = await readBack();
        assert.equal(saved.restoreAgentId, returningId);
        await shot(`home-enable-personal-chats-${width}`);
        await click("dialog", "Close setup");
        const resumeAction = pick(".home-agent-list .home-agent-card", "Resume setup");
        await until(`document.activeElement === ${resumeAction}`);
        assert.equal(await run(enableChats), false, "the pending agent has no second start action");
        assert.equal(await run(`[...document.querySelectorAll("main button")].filter(button =>
          button.textContent.trim().startsWith("Resume setup")).length`), 1);
        await shot(`home-recovery-resume-card-${width}`);
        await run(`(() => {
          const now = Date.now;
          window.restoreFixtureClock = () => { Date.now = now; };
          Date.now = () => now() + 120000;
          return true;
        })()`);
        await click(".home-agent-list .home-agent-card", "Resume setup");
        await until(existingDialog);
        assert.equal(await run("performance.timeOrigin"), navigation);
        assert.equal(existingStarts.length, startsBefore + 1, "resuming uses no setup POST");
        assert.equal(await run('document.querySelector("dialog h3").textContent'), "Connect " + returningName);
        assert.equal(await run('document.querySelector("dialog .agent-setup-status").textContent'),
          "Still waiting for Codex to request approval in this browser.");
        assert.match(await run('document.querySelector("dialog").textContent'), /Setup expires in about 8 minutes/);
        assert.equal(await run('!!document.querySelector("dialog [role=alert]")'), false);
        const { setup: resumed } = await readBack();
        assert.deepEqual([resumed.id, resumed.expiresAt, resumed.restoreAgentId], [saved.id, saved.expiresAt, returningId]);
        assert.deepEqual(await run('fetch("/api/home/agents").then(response => response.json()).then(({ agents }) => agents.map(({ id, grants }) => ({ id, grants })))'),
          [{ id: returningId, grants: [] }]);
        await shot(`home-recovery-resumed-dialog-${width}`);
        await run("window.restoreFixtureClock(); true");
        await run(`(() => {
          const fetchFromHome = window.fetch;
          window.fetch = async (path, options) => {
            const response = await fetchFromHome(path, options);
            if (path !== "/api/home/agents/start" || response.status !== 204) return response;
            window.fetch = fetchFromHome;
            window.lostExistingStart = true;
            throw new TypeError("Fixture lost the acknowledgement after the Worker saved setup");
          };
          return true;
        })()`);
        const restartCopy = await run('document.querySelector("dialog").textContent');
        assert.match(restartCopy, /Restarting replaces this pending setup. Start sign-in again in Codex/);
        assert.ok(restartCopy.indexOf("Setup expires") < restartCopy.indexOf("Restart setup"));
        await click("dialog", "Restart setup");
        await until("window.lostExistingStart && !document.querySelector('dialog button[aria-disabled=true]')");
        assert.equal(await run("window.lostExistingStart"), true);
        assert.equal(existingStarts.length, startsBefore + 2, "read-back does not repeat the POST");
        assert.equal(await run("performance.timeOrigin"), navigation);
        const { setup: restarted } = await readBack();
        assert.notEqual(restarted.id, saved.id, "intentional restart replaces the pending setup");
        assert.ok(restarted.expiresAt > saved.expiresAt);
        assert.equal(restarted.restoreAgentId, returningId);
        assert.deepEqual(await run('fetch("/api/home/agents").then(response => response.json()).then(({ agents }) => agents.map(({ id, grants }) => ({ id, grants })))'),
          [{ id: returningId, grants: [] }]);
        await shot(`home-enable-personal-chats-lost-response-${width}`);
        const expireRecovery = () => run(`(() => {
          Date.now = () => ${restarted.expiresAt} + 1;
          document.dispatchEvent(new Event("visibilitychange"));
          return true;
        })()`);
        const restoreRecoveryClock = () => run("window.restoreFixtureClock(); document.dispatchEvent(new Event('visibilitychange')); true");
        await expireRecovery();
        await until(`!!${pick("dialog", "Start a new setup")}`);
        assert.match(await run('document.querySelector("dialog").textContent'), /This setup has expired. Start a new setup, then open Codex/);
        assert.equal(await run(existingDialog), false);
        assert.equal(existingStarts.length, startsBefore + 2, "expiry does not start another setup");
        await shot(`home-recovery-expired-${width}`);
        await restoreRecoveryClock();
        await until(existingDialog);
        await click("dialog", "Close setup");
        await until(`document.activeElement === ${resumeAction}`);
        const expiredAction = pick(".home-agent-list .home-agent-card", "Start a new setup");
        await run("window.focusedRecoveryAction = document.activeElement; true");
        await expireRecovery();
        await until(`!!${expiredAction}`);
        assert.equal(await run(`document.activeElement === window.focusedRecoveryAction && document.activeElement === ${expiredAction}`), true);
        assert.equal(await run('document.querySelector(".home-agent-card [role=status]").textContent'), "This setup has expired.");
        assert.equal(await run(enableChats), false);
        await shot(`home-recovery-expired-card-${width}`);

        await restoreRecoveryClock();
        await until(`!!${resumeAction}`);
        const addAgent = pick(".home-agent-inventory", "Connect an agent");
        await run(`${addAgent}.focus(); true`);
        await expireRecovery();
        await until(`!!${expiredAction}`);
        assert.equal(await run(`document.activeElement === ${addAgent}`), true, "expiry leaves focus elsewhere alone");
        assert.equal(existingStarts.length, startsBefore + 2, "closed expiry does not start setup");
        await click(".home-agent-list .home-agent-card", "Start a new setup");
        await restoreRecoveryClock();
        await until(existingDialog);
        const { setup: afterExpiry } = await readBack();
        assert.notEqual(afterExpiry.id, restarted.id);
        assert.equal(afterExpiry.restoreAgentId, returningId);
        assert.equal(existingStarts.length, startsBefore + 3, "the explicit action starts exactly one replacement");
        assert.deepEqual(await run('fetch("/api/home/agents").then(response => response.json()).then(({ agents }) => agents.map(({ id, grants }) => ({ id, grants })))'),
          [{ id: returningId, grants: [] }]);
        await click("dialog", "Close setup");
        await click("main", "Sign out");
        await until(emailReady);
        delete service.edge.HOME_PLUGIN_CONNECT;
        console.log(`ok ${width}×${height} canonical Home with browser cookies, local Workers and fixture mail`);
      }
    } finally {
      await close();
    }
  } finally {
    loopback.close();
    loopback.closeAllConnections();
    canonical.close();
    page.close();
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
