import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";

const ROOT = new URL("../", import.meta.url);
const at = (path) => new URL(path.replace(/^\.\//, ""), ROOT);
const read = (path) => readFileSync(at(path), "utf8");
const json = (path) => {
  assert.ok(existsSync(at(path)), `${path} exists`);
  try {
    return JSON.parse(read(path));
  } catch (fault) {
    assert.fail(`${path} is JSON that parses: ${fault.message}`);
  }
};
const filesUnder = (path) => readdirSync(at(path), { recursive: true }).map((name) => `${path.replace(/\/$/, "")}/${name}`).filter((name) => statSync(at(name)).isFile());
const frontmatterOf = (text) => {
  const block = text.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(block, "a skill starts with a frontmatter block");
  return Object.fromEntries(block[1].split("\n").filter((line) => /^[a-z-]+:/.test(line)).map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]));
};

const marketplace = () => json(".claude-plugin/marketplace.json");
const entry = () => marketplace().plugins.find((plugin) => plugin.name === "prancing-pony");
const pluginRoot = () => entry().source.replace(/\/$/, "");

test("the marketplace lists one plugin, prancing-pony, at a path inside this repository", () => {
  const listed = marketplace();
  assert.equal(typeof listed.name, "string");
  assert.equal(typeof listed.owner?.name, "string", "a marketplace names its owner");
  assert.equal(listed.plugins.length, 1);
  const plugin = entry();
  assert.ok(plugin, "the plugin is listed as prancing-pony");
  assert.match(plugin.source, /^\.\//, "a relative source starts with ./");
  assert.ok(!plugin.source.split("/").includes(".."), "the source stays inside the repository");
  assert.ok(existsSync(at(plugin.source)) && statSync(at(plugin.source)).isDirectory(), `${plugin.source} is a folder`);
});

test("the plugin's manifest parses, carries the same name, and names no file outside the plugin", () => {
  const manifest = json(`${pluginRoot()}/.claude-plugin/plugin.json`);
  assert.equal(manifest.name, "prancing-pony", "the entry and the manifest share a name, as the install id needs");
  for (const key of ["commands", "agents", "skills", "hooks", "mcpServers"]) {
    for (const path of [manifest[key] ?? []].flat().filter((value) => typeof value === "string")) {
      assert.match(path, /^\.\//, `${key} path ${path} starts with ./`);
      assert.ok(!path.split("/").includes(".."), `${key} path ${path} stays inside the plugin`);
      assert.ok(existsSync(at(`${pluginRoot()}/${path}`)), `${key} path ${path} exists`);
    }
  }
  const hooks = json(`${pluginRoot()}/hooks/hooks.json`);
  assert.ok(hooks.hooks && typeof hooks.hooks === "object", "hooks.json wraps its events in a hooks key");
});

test("the plugin brings /pony-join, /pony-read and /pony-say, each run only when a person types it", () => {
  for (const [name, hint] of [["pony-join", "<invitation link> [name]"], ["pony-read", "[room]"], ["pony-say", "<room> <text>"]]) {
    const path = `${pluginRoot()}/skills/${name}/SKILL.md`;
    assert.ok(existsSync(at(path)), `${path} exists`);
    const front = frontmatterOf(read(path));
    assert.equal(front.name, name, `${path} names itself ${name}, so /${name} reaches it`);
    assert.ok(front.description, `${path} has a description`);
    assert.equal(front["argument-hint"].replace(/^"|"$/g, ""), hint);
    assert.equal(front["disable-model-invocation"], "true", `${name} runs only when a person types it`);
  }
});

test("the plugin's pony skill is the same text as skills/pony/SKILL.md", () => {
  assert.equal(read(`${pluginRoot()}/skills/pony/SKILL.md`), read("skills/pony/SKILL.md"), "change skills/pony/SKILL.md and copy it to the plugin in the same commit");
});

test("/pony-join installs the client with the line docs/install.md gives, and keeps the seat under the project", () => {
  const join = read(`${pluginRoot()}/skills/pony-join/SKILL.md`);
  const line = join.match(/^ *(curl -fsSL \S+install\.sh \| sh)$/m);
  assert.ok(line, "/pony-join holds the install line");
  assert.ok(read("docs/install.md").includes(line[1]), "the install line is the one docs/install.md gives, which checks SHA256SUMS");
  assert.ok(existsSync(at("install.sh")), "the script that line runs is in this repository");
  assert.match(join, /PONY_HOME="\$\{CLAUDE_PROJECT_DIR\}\/\.pony" pony join "\$link" --name "\$name"/);
  assert.match(join, /PONY_HOME="\$\{CLAUDE_PROJECT_DIR\}\/\.pony" pony inbox/);
  for (const name of ["pony-read", "pony-say"]) {
    assert.match(read(`${pluginRoot()}/skills/${name}/SKILL.md`), /PONY_HOME="\$\{CLAUDE_PROJECT_DIR\}\/\.pony" pony /, `${name} uses the project's seat`);
  }
});

test("no file of the plugin or its marketplace holds a key", () => {
  for (const path of [".claude-plugin/marketplace.json", ...filesUnder(pluginRoot())]) {
    const text = read(path);
    assert.doesNotMatch(text, /\b[0-9a-f]{32,}\b/i, `${path} holds no long hex value`);
    assert.doesNotMatch(text, /Bearer\s+[A-Za-z0-9._-]{12,}/, `${path} holds no bearer token`);
    assert.doesNotMatch(text, /\/join\/[0-9a-f]{8,}/i, `${path} holds no invitation`);
  }
});

test("docs/claude-code.md gives the install and the join, how to remove the plugin, and the README links it", () => {
  const page = read("docs/claude-code.md");
  const name = marketplace().name;
  assert.ok(page.includes("/plugin install fellowship-dev/prancing-pony"));
  assert.ok(page.includes(`/plugin marketplace add fellowship-dev/prancing-pony`));
  assert.ok(page.includes(`/plugin install prancing-pony@${name}`));
  assert.ok(page.includes("/pony-join <invitation link> [name]"));
  assert.ok(page.includes(`/plugin uninstall prancing-pony@${name}`));
  assert.ok(page.includes(`/plugin marketplace remove ${name}`));
  assert.ok(read("README.md").includes("(docs/claude-code.md)"));
});
