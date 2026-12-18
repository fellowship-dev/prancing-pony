import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { codexConnectPrompt, openCodex } from "../web/src/home/codex-setup.ts";

test("Pony has one portable Codex identity with the canonical mark and the connector's OAuth discovery", () => {
  const root = new URL("../distribution/codex/prancing-pony/", import.meta.url);
  const catalog = JSON.parse(readFileSync(new URL("../.agents/plugins/marketplace.json", import.meta.url)));
  assert.equal(catalog.name, "fellowship-pony");
  assert.equal(catalog.plugins.length, 1);
  assert.equal(new URL(catalog.plugins[0].source.path + "/", new URL("../", import.meta.url)).href, root.href);
  const manifest = JSON.parse(readFileSync(new URL("plugin.json", root)));
  const mcp = JSON.parse(readFileSync(new URL("mcp.json", root))).mcpServers;
  const display = manifest.extensions["com.openai"].interface;
  assert.equal(manifest.name, "prancing-pony");
  assert.equal(catalog.plugins[0].name, manifest.name);
  assert.equal(display.displayName, "The Prancing Pony");
  assert.deepEqual(readFileSync(new URL(display.composerIcon, root)),
    readFileSync(new URL("../plugins/prancing-pony/.claude-plugin/icon.png", import.meta.url)));
  assert.deepEqual(Object.keys(mcp), ["pony"]);
  const origin = new URL(mcp.pony.url).origin;
  assert.equal(origin, "https://app.prancingpony.chat");
  assert.deepEqual(mcp.pony.extensions["com.openai"].auth, {
    type: "oauth", authorizationUrl: origin + "/oauth/authorize", tokenUrl: origin + "/oauth/token", client: { mode: "cimd" },
  });
});

test("the desktop launcher works with the active connector URL and has no private plugin identity", () => {
  for (const endpoint of ["https://app.prancingpony.chat/mcp", "https://app-stage.prancingpony.chat/mcp"]) {
    const prompt = codexConnectPrompt(endpoint);
    const link = new URL(openCodex(prompt));
    assert.equal(link.protocol + "//" + link.host + link.pathname, "codex://threads/new");
    assert.equal(link.searchParams.get("prompt"), prompt);
    assert.ok(prompt.includes(endpoint));
    assert.doesNotMatch(link.href, /created-by-me|plugin%3A%2F%2F/);
  }
});
