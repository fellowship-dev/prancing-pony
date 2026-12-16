import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { openChrome, servePage } from "./browser.mjs";

const accountPath = "/api/home/account/";
const email = "rowan@example.test";
const code = "012345";
const account = "fixture-account";

function accountFixture() {
  let signedIn = false;
  let issued = 0;
  let active = 0;
  let needsRestart = true;
  let revokeOnVerify = false;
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
      let status = 200;
      let result = { accountId: account };
      if (action === "session" && !signedIn) {
        status = 401;
        result = {};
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
        result = { error: "That code is invalid or has expired." };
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
    reset() { signedIn = false; issued = 0; needsRestart = true; revokeOnVerify = false; requests.length = 0; },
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
  try {
    const { cdp, close } = await openChrome();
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
            type, key: name, code: name, windowsVirtualKeyCode: code,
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
        throw new Error("Home fixture did not render: " + expression);
      };
      const load = async (query = "", ready = '!!document.querySelector("#inns button")') => {
        const prior = await run("performance.timeOrigin");
        await cdp("Page.navigate", { url: page.address + query });
        await until(`performance.timeOrigin !== ${prior} && location.search === ${JSON.stringify(query)} && (${ready})`);
      };
      const shot = async (name) => {
        await run("document.fonts.ready.then(() => true)");
        const { data } = await cdp("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, name + ".png"), Buffer.from(data, "base64"));
      };

      mkdirSync(out, { recursive: true });
      for (const { width, height, mobile } of [
        { width: 1280, height: 800, mobile: false },
        { width: 390, height: 844, mobile: true },
      ]) {
        await cdp("Emulation.setDeviceMetricsOverride", { width, height, mobile, deviceScaleFactor: 1 });
        await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
        const showNavigation = async () => { if (mobile) await click("main", "Menu"); };

        await load();
        assert.equal(await run('document.querySelector("main button.primary").textContent'), "Connect my agent");
        assert.match(await run('document.querySelector("main").innerText'), /private welcome chat/i);
        assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true);
        assert.equal(await run('document.querySelector("#inns img").decode().then(() => true, () => false)'), true);
        await shot(`home-welcome-${width}`);

        await showNavigation();
        assert.deepEqual(await run('[...document.querySelectorAll("#inns button")].map(button => button.getAttribute("aria-label"))'), ["Home", "Birch"]);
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
        await click("#inns", "Home");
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
        mock.reset();
        const emailReady = '!!document.querySelector("input[type=email]")';
        const codeReady = '!!document.querySelector("input[autocomplete=one-time-code]")';
        const fill = async (selector, value) => {
          await run(`document.querySelector(${JSON.stringify(selector)}).focus()`);
          await cdp("Input.insertText", { text: value });
        };
        const storage = () => run("Object.values(sessionStorage)");
        await load("?account", emailReady);
        assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true);
        await shot(`home-sign-in-${width}`);
        await fill("input[type=email]", email);
        await click("main", "Send code");
        await until('document.querySelector("main").innerText.includes("Your code has expired.")');
        await click("main", "Resend code");
        await until(`${codeReady} && sessionStorage.getItem("pony.home.challenge") === "fixture-challenge-2"`);
        assert.deepEqual(await storage(), ["fixture-challenge-2"]);
        await load("?account", codeReady);
        assert.equal(await run('document.querySelector("main").innerText.includes("rowan@")'), false);
        await shot(`home-enter-code-${width}`);
        await fill("input[autocomplete=one-time-code]", "654321");
        await click("main", "Sign in");
        await until('document.querySelector("[role=alert]").textContent.includes("invalid")');
        assert.equal(await run('document.querySelector("#home-sign-in-code").getAttribute("aria-invalid")'), "true");
        await click("main", "Resend code");
        await until(emailReady);
        await fill("input[type=email]", email);
        await click("main", "Send code");
        await until(codeReady);
        await fill("input[autocomplete=one-time-code]", code);
        await run(`(() => {
          const form = document.querySelector("main form");
          form.requestSubmit();
          ${pick("main", "Resend code")}.click();
          form.requestSubmit();
        })()`);
        await until('document.querySelector("main").innerText.includes("private welcome chat")');
        assert.deepEqual(await storage(), []);
        assert.equal(await run("Object.values(localStorage).length"), 0);
        assert.equal(await run("location.search"), "?account");
        await load("?account", '!!document.querySelector("#inns button")');
        await click("main", "Sign out");
        await until(emailReady);
        assert.deepEqual(mock.requests.map(({ action, method, body }) => [action, method, body]), [
          ["session", "GET", ""],
          ["code", "POST", { email }],
          ["code", "POST", { email }],
          ["session", "GET", ""],
          ["verify", "POST", { challengeId: "fixture-challenge-2", code: "654321" }],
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
        await click("main", "Send code");
        await until(codeReady);
        await fill("input[autocomplete=one-time-code]", code);
        await click("main", "Sign in");
        await until('document.querySelector("[role=alert]").textContent.includes("That session ended")');
        assert.equal(await run(emailReady), true);
        assert.equal(await run('!!document.querySelector("#inns button")'), false);
        assert.deepEqual(await storage(), []);
        console.log(`ok ${width}×${height} Home fixture`);
      }
    } finally {
      await close();
    }
  } finally {
    page.close();
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
