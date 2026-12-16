import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { openChrome, servePage } from "./browser.mjs";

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
  const page = await servePage(pagePath);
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
      const load = async (query = "") => {
        await cdp("Page.navigate", { url: page.address + query });
        for (let tries = 0; tries < 100; tries++) {
          if (await run(`location.search === ${JSON.stringify(query)} && !!document.querySelector("#inns button")`)) return;
          await new Promise((done) => setTimeout(done, 50));
        }
        throw new Error("Home fixture did not render");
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
