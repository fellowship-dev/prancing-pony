import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { openChrome, servePage } from "./browser.mjs";

const at = (path) => fileURLToPath(new URL("../" + path, import.meta.url));
const folder = await mkdtemp(join(tmpdir(), "pony-home-agents-"));
try {
  const importMap = readFileSync(at("docs/index.html"), "utf8").match(/<script type="importmap">.*<\/script>/)[0];
  await cp(at("web/vendor"), join(folder, "app/vendor"), { recursive: true });
  await build({
    entryPoints: { agents: at("test/fixtures/home-agents.tsx"), page: at("web/css/page.css") },
    bundle: true,
    format: "esm",
    jsx: "automatic",
    jsxImportSource: "preact",
    external: ["preact*", "/app/vendor/*"],
    outdir: join(folder, "app"),
  });
  const pagePath = join(folder, "index.html");
  await writeFile(pagePath, `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>My Agents fixture</title><link rel="stylesheet" href="/app/page.css">
    ${importMap}<body><script type="module" src="/app/agents.js"></script></body></html>`);
  const page = await servePage(pagePath);
  try {
    const { cdp, close } = await openChrome();
    try {
      const run = async (expression) => {
        const reply = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
        return reply.result.value;
      };
      const until = async (expression) => {
        for (let attempt = 0; attempt < 100; attempt++) {
          const result = await run(expression);
          if (result) return result;
          await new Promise((done) => setTimeout(done, 30));
        }
        assert.fail(expression);
      };
      const click = async (label, scope = "main") => {
        const point = await until(`(() => {
          const button = [...document.querySelectorAll(${JSON.stringify(scope)} + ' button')].find(
            element => element.textContent.trim() === ${JSON.stringify(label)} && !element.disabled);
          if (!button) return null;
          button.scrollIntoView({ block: "center" });
          const box = button.getBoundingClientRect();
          const x = box.left + box.width / 2, y = box.top + box.height / 2;
          return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
        })()`);
        for (const type of ["mousePressed", "mouseReleased"]) {
          await cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
        }
      };
      const focused = (label) => until(`document.activeElement?.textContent.trim() === ${JSON.stringify(label)}`);
      const enter = async () => {
        for (const type of ["keyDown", "keyUp"]) {
          await cdp("Input.dispatchKeyEvent", {
            type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
            ...(type === "keyDown" ? { text: "\r", unmodifiedText: "\r" } : {}),
          });
        }
      };
      const see = (value) => until(`document.body?.innerText.includes(${JSON.stringify(value)})`);
      const action = (value) => until(`document.querySelector("output")?.value === ${JSON.stringify(value)}`);

      for (const width of [1280, 390]) {
        await cdp("Emulation.setDeviceMetricsOverride", { width, height: 844, mobile: width === 390, deviceScaleFactor: 1 });
        await cdp("Page.navigate", { url: page.address + "?width=" + width });
        await click("Connect my agent");
        await focused("Choose a runtime");
        await click("Codex");
        await focused("Connect Codex");
        await see("Workspace: Birch");
        await see("App: Fixture Codex");
        await see("Agent: Rowan");
        await see("Read rooms");
        await see("Preview only.");
        await click("Switch fixture workspace", "aside");
        await see("Workspace: Personal chats");
        await see("Waiting for Codex to request approval.");
        assert.doesNotMatch(await run('document.querySelector(".home-agent-setup").innerText'), /Fixture Codex|Rowan|Open approval/);
        await click("Switch fixture workspace", "aside");
        await click("Copy Codex command");
        await action("copy:codex mcp add pony --url https://pony.example/mcp");
        await see("Copied.");
        await click("Open approval");
        await action("approval:try-codex:birch:rowan");
        await see("Review this request before approving access.");
        await click("Deny fixture request", "aside");
        await see("Approval denied. You can try again.");
        await click("Try again");
        await action("resume:try-codex:birch:rowan");
        await focused("Open approval");
        await enter();
        await action("approval:try-codex-retry:birch:rowan");
        await click("Approve fixture request", "aside");
        await see("Approved. In Codex, ask the agent to use Pony’s hello tool");
        assert.doesNotMatch(await run('document.querySelector(".home-agent-setup").innerText'), /Open chat|Connect a second runtime/);
        await click("Observe check-in", "aside");
        await see("Connected. Waiting for the first reply.");
        await click("Observe reply", "aside");
        await see("I’m here, and this is our private chat.");
        await click("Open chat", ".home-agent-setup");
        await action("chat:rowan-dm");
        await click("Connect a second runtime");
        await see("Choose a second runtime");
        await click("Claude Code");
        await click("Copy Claude Code command");
        await action("copy:claude mcp add --transport http pony https://pony.example/mcp");
        await see("Approval link expired.");
        await click("Resume setup");
        await action("resume:try-claude:home:beech");
        await see("Open approval");
        await click("Back to My Agents");
        await focused("Add agent");
        await enter();
        await focused("Choose a runtime");
        await click("Other");
        await see("MCP Streamable HTTP, OAuth and a Client ID Metadata Document.");
        await see("Waiting for the MCP client to request approval.");
        await click("Copy MCP URL");
        await action("copy:https://pony.example/mcp");
        await click("Back to My Agents");
        await click("Add agent");
        await click("Codex");
        await click("Switch fixture workspace", "aside");
        await see("Workspace: Birch");
        await see("App: Fixture Codex");
        await click("Switch fixture runtime", "aside");
        await see("Waiting for the MCP client to request approval.");
        assert.doesNotMatch(await run('document.querySelector(".home-agent-setup").innerText'), /Fixture Codex|Rowan|Open approval/);
        await click("Back to My Agents");
        await click("Open chat", ".home-agent-list");
        await action("chat:rowan-dm");
        await click("Disconnect from Birch");
        await action("disconnect:rowan:birch:birch-grant");
        const grant = (name) => `[...document.querySelectorAll(".home-agent-grant")].find(row => row.querySelector("h4").textContent === ${JSON.stringify(name)})`;
        await until(`${grant("Birch")}.querySelector("button").getAttribute("aria-disabled") === "true"`);
        await focused("Working…");
        await enter();
        await click("Add agent");
        await click("Back to My Agents");
        await until(`${grant("Birch")}.querySelector("button").getAttribute("aria-disabled") === "true"`);
        await click("Working…");
        assert.equal(await run(`${grant("Birch")}.querySelector("p[role=status]")`), null, "no line is added under a waiting button");
        assert.equal(await run('document.querySelector("output").dataset.disconnectCalls'), "1");
        assert.equal(await run(`${grant("Personal chats")}.querySelector("button").getAttribute("aria-disabled")`), null);
        await click("Reject fixture disconnect", "aside");
        await until(`${grant("Birch")}.querySelector('[role="alert"]')?.textContent === "Couldn’t disconnect. Try again."`);
        assert.equal(await run(`${grant("Personal chats")}.querySelector('[role="alert"]')`), null);
        assert.match(await run(`${grant("Personal chats")}.innerText`), /Connected[\s\S]*Read private chats/);
        await click("Disconnect from Birch");
        await see("Disconnected");
        await focused("Reconnect to Birch");
        await see("Read private chats");
        await click("Reconnect to Birch");
        await action("reconnect:rowan:birch:birch-grant");
        assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true);
        assert.equal(await run('document.querySelector(".home-agents").scrollWidth <= document.querySelector(".home-agents").clientWidth'), true);
        console.log(`ok ${width}×844 My Agents fixture`);
      }
    } finally {
      await close();
    }
  } finally {
    page.close();
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
