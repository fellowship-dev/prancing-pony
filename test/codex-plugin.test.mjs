import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { codexConnection } from "../web/src/home/codex-setup.ts";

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

test("Codex launch and copied instructions bind to the current host, even with the production plugin installed", () => {
  const production = "https://app.prancingpony.chat";
  const staging = "https://app-stage.prancingpony.chat";
  for (const origin of [production, staging]) {
    const endpoint = origin + "/mcp";
    const setup = codexConnection(endpoint, origin);
    const link = new URL(setup.openCodex);
    assert.equal(link.protocol + "//" + link.host + link.pathname, "codex://threads/new");
    assert.equal(link.searchParams.get("prompt"), setup.text);
    assert.ok(setup.text.includes(endpoint));
    assert.match(setup.text, /If it differs or cannot be verified, stop/);
    assert.doesNotMatch(setup.text, /created-by-me|plugin:\/\//);
    const recovery = codexConnection(endpoint, origin, { freshChatSignIn: true });
    assert.match(recovery.server, /-chats$/);
    assert.equal(recovery.plugin, false);
    assert.match(recovery.text, /fresh OAuth sign-in.*Leave any management connection in place/);
    assert.throws(() => codexConnection((origin === production ? staging : production) + "/mcp", origin), /does not match/);
  }
  const productionSetup = codexConnection(production + "/mcp", production);
  assert.equal(productionSetup.plugin, true);
  assert.match(productionSetup.text, /plugin only if its MCP endpoint is exactly/);
  const stageSetup = codexConnection(staging + "/mcp", staging);
  assert.equal(stageSetup.server, "pony-home-staging");
  assert.equal(stageSetup.plugin, false);
  assert.match(stageSetup.text, /Do not use any plugin/);
  assert.ok(!stageSetup.text.includes(production));
  assert.throws(() => codexConnection(staging + "/mcp?target=production", staging), /does not match/);
});
