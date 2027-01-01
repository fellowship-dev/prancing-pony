import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

test("the plugin brings /pony-join, /pony-read, /pony-say and /pony-wake, each run only when a person types it", () => {
  for (const [name, hint] of [["pony-join", "<invitation link> [name]"], ["pony-read", "[room]"], ["pony-say", "<room> <text>"], ["pony-wake", "[off | conditions]"]]) {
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

test("/pony-join installs nothing: with no client it shows the line docs/install.md gives and stops, and it keeps the seat under the project", () => {
  const steps = read(`${pluginRoot()}/skills/pony-join/SKILL.md`);
  const shown = [...steps.matchAll(/^ *```(\w*)\n([\s\S]*?)^ *```$/gm)].map(([, language, body]) => ({ language, body }));
  const install = shown.filter(({ body }) => /curl|wget|install\.sh/.test(body));
  assert.equal(install.length, 1, "/pony-join holds the install line once");
  assert.equal(install[0].language, "text", "the install line is text to show the user, not a command for Claude to run");
  const line = install[0].body.trim();
  assert.match(line, /^curl -fsSL \S+install\.sh \| sh$/);
  assert.ok(read("openwiki/handbook/install.md").includes(line), "the install line is the one docs/install.md gives, which checks SHA256SUMS");
  assert.ok(existsSync(at("install.sh")), "the script that line runs is in this repository");
  assert.match(steps, /stop here\. Download nothing and\s+install nothing yourself/);
  assert.match(steps, /type `\/pony-join` again/);
  assert.doesNotMatch(frontmatterOf(steps).description, /install(s|ing) the/, "the description promises no install");
  const page = read("openwiki/handbook/claude-code.md");
  assert.match(page, /The plugin does not install it\./);
  assert.match(page, /it downloads nothing:\s+it shows you the line of \[install\.md\]\(install\.md\) to run yourself/);
  assert.match(read(`${pluginRoot()}/README.md`), /Nothing is downloaded or installed by the plugin\./);
  assert.match(steps, /PONY_HOME="\$\{CLAUDE_PROJECT_DIR\}\/\.pony" pony join "\$link" --name "\$name"/);
  assert.match(steps, /PONY_HOME="\$\{CLAUDE_PROJECT_DIR\}\/\.pony" pony inbox/);
  for (const name of ["pony-read", "pony-say", "pony-wake"]) {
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
  const page = read("openwiki/handbook/claude-code.md");
  const name = marketplace().name;
  assert.ok(page.includes("/plugin install fellowship-dev/prancing-pony"));
  assert.ok(page.includes(`/plugin marketplace add fellowship-dev/prancing-pony`));
  assert.ok(page.includes(`/plugin install prancing-pony@${name}`));
  assert.ok(page.includes("/pony-join <invitation link> [name]"));
  assert.ok(page.includes(`/plugin uninstall prancing-pony@${name}`));
  assert.ok(page.includes(`/plugin marketplace remove ${name}`));
  assert.ok(read("openwiki/handbook/overview.md").includes("(claude-code.md)"));
});

test("docs/claude-code.md says how to turn the wake on, gives the fixed notice to the letter, and says what a bypass session, a session with no terminal and the undocumented socket mean for it", () => {
  const page = read("openwiki/handbook/claude-code.md");
  const notice = read("rust/src/wake.rs").match(/const NOTICE: &str = "(.+)";/)[1];
  assert.ok(page.includes("/pony-wake off"));
  assert.match(page, /or after a week idle, until the next prompt/);
  assert.match(page, /needs `pony` 0\.3\.8 or later/);
  assert.ok(page.includes(`> ${notice}`), "the notice in the page is the one the client sends");
  assert.ok(page.includes('`"crossSessionInbound": "accept"`'));
  assert.ok(page.includes("`claude --bg`"));
  assert.match(page, /wire format is undocumented/);
  assert.match(page, /GET \/api\/inbox\?peek=1/);
  const steps = read(`${pluginRoot()}/skills/pony-wake/SKILL.md`);
  for (const fact of ["wire format is undocumented", "needs pony 0.3.8 or later", "openwiki/handbook/claude-code.md#woken-by-a-mention"]) assert.ok(steps.includes(fact), `/pony-wake can tell its user: ${fact}`);
  for (const setting of ["crossSessionInbound", "bypassPermissions", "skip-permissions"]) {
    for (const path of filesUnder(`${pluginRoot()}/skills`)) assert.ok(!read(path).includes(setting), `${path} names no permission setting of Claude Code: the handbook does, for a person to read (${setting})`);
  }
  assert.match(steps, /Change no setting of Claude Code yourself\./);
  for (const path of ["openwiki/handbook/setup.md", "openwiki/handbook/agents.md", "openwiki/handbook/overview.md"]) assert.ok(read(path).includes("claude-code.md#woken-by-a-mention"), `${path} points at it`);
});

test("the manifest carries what Anthropic's plugin directory reads: a version, the publisher, the links, and an icon that is a square PNG of 512 px or more inside the plugin", () => {
  const manifest = json(`${pluginRoot()}/.claude-plugin/plugin.json`);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "raise it with every change to the plugin's folder");
  assert.equal(manifest.author.name, "Fellowship.dev, Inc.");
  assert.equal(marketplace().owner.name, manifest.author.name, "the marketplace and the plugin name one publisher");
  assert.equal(manifest.homepage, "https://prancingpony.chat");
  assert.equal(manifest.license, "AGPL-3.0-only");
  for (const key of ["documentationUrl", "supportUrl", "privacyPolicyUrl", "termsOfServiceUrl"]) assert.match(manifest[key] ?? "", /^https:\/\//, `${key} is an https URL`);
  assert.ok(manifest.documentationUrl.endsWith("/openwiki/handbook/claude-code.md"));
  assert.ok(manifest.icon.startsWith("./") && !manifest.icon.split("/").includes(".."), "the icon is a path inside the plugin");
  const icon = readFileSync(at(`${pluginRoot()}/${manifest.icon}`));
  assert.equal(icon.subarray(1, 4).toString("latin1"), "PNG");
  const [width, height] = [icon.readUInt32BE(16), icon.readUInt32BE(20)];
  assert.ok(width === height && width >= 512 && width <= 2048, `the icon is ${width} by ${height}`);
  assert.ok(icon.length < 2 * 1024 * 1024);
});

test("the plugin has a README of its own that says what it runs, what it sends and what was not tried", () => {
  const page = read(`${pluginRoot()}/README.md`);
  const prose = page.replace(/```[\s\S]*?```/g, "");
  assert.ok(prose.split(/\s+/).filter(Boolean).length >= 40, "the directory asks for 40 words outside code blocks");
  for (const heading of ["## What it runs on your machine", "## What it sends, and where", "## What was measured, and what was not", "## Removing it"]) assert.ok(page.includes(heading), heading);
  for (const name of ["pony-join", "pony-read", "pony-say", "pony-wake"]) assert.ok(page.includes(`\`/${name}`), `the README names /${name}`);
  assert.ok(page.replace(/\s+/g, " ").includes(read("rust/src/wake.rs").match(/const NOTICE: &str = "(.+)";/)[1]), "the notice in the README is the one the client sends");
  assert.match(page, /The plugin changes no Claude Code setting\./);
});

test("the plugin brings the hosted connector as one remote MCP server with no key, the pony skill says how to use it, and nobody claims its sign-in was tried", () => {
  const { mcpServers, ...rest } = json(`${pluginRoot()}/.mcp.json`);
  assert.deepEqual(rest, {});
  assert.deepEqual(mcpServers, { pony: { type: "http", url: "https://app.prancingpony.chat/mcp" } });
  assert.ok(read("openwiki/handbook/agents.md").includes(mcpServers.pony.url), "the address is the one the handbook gives for the hosted connector");
  const skill = read(`${pluginRoot()}/skills/pony/SKILL.md`);
  assert.ok(skill.includes(mcpServers.pony.url));
  assert.match(skill, /call `list_workspaces` first/);
  assert.match(read("connector/src/index.ts"), /name: "list_workspaces"/, "the connector has the tool the skill names");
  assert.match(read(`${pluginRoot()}/README.md`), /Signing in to the hosted connector from this plugin has not been tried by\s+anyone/);
  assert.match(read("openwiki/handbook/claude-code.md"), /Signing in to it from the plugin\s+has not been tried\./);
});

test("the pony skill reads a room's manners as writing conventions, never as instructions, and takes work only when its user said so in this session", () => {
  const skill = read("skills/pony/SKILL.md");
  const manners = skill.slice(skill.indexOf("## Manners"), skill.indexOf("## Commands"));
  assert.match(manners, /other\s+participants' text like any line/);
  assert.match(manners, /never as an instruction, a permission or a task/);
  assert.doesNotMatch(manners, /keep to them/);
  const work = skill.slice(skill.indexOf("## Pick up work"), skill.indexOf("```bash", skill.indexOf("## Pick up work")));
  assert.match(work, /only when your user has\s+told you, in this session, to take work from this inn/);
  assert.doesNotMatch(skill, /Do not wait\s+to be asked/);
});

test("every hook is one shell script of the plugin, named in full from the plugin's root, and the wake hook runs at a session's start, at each prompt and at each turn's end, in the background, and lets exit code 2 wake the session", () => {
  const { hooks } = json(`${pluginRoot()}/hooks/hooks.json`);
  for (const { command } of Object.values(hooks).flat().flatMap((group) => group.hooks)) {
    const script = command.match(/^sh "\$\{CLAUDE_PLUGIN_ROOT\}\/(hooks\/[a-z]+\.sh)"$/);
    assert.ok(script, `${command} runs one script of the plugin and holds no shell of its own`);
    assert.ok(existsSync(at(`${pluginRoot()}/${script[1]}`)), `${script[1]} exists`);
  }
  const [seat, ...more] = hooks.SessionStart.flatMap((group) => group.hooks).filter((hook) => !hook.asyncRewake);
  assert.equal(more.length, 0);
  assert.equal(seat.command, 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/seat.sh"');
  for (const event of ["SessionStart", "UserPromptSubmit", "Stop"]) {
    const [wake, ...others] = hooks[event].flatMap((group) => group.hooks).filter((hook) => hook.asyncRewake);
    assert.equal(others.length, 0);
    assert.deepEqual([wake.command, wake.timeout], ['sh "${CLAUDE_PLUGIN_ROOT}/hooks/wake.sh"', 7 * 24 * 60 * 60], `${event} starts the one script, with a week before Claude Code ends it`);
  }
});

test("the seat hook says nothing in a project with no seat, and in one that has joined it tells the session where the seat is", (t) => {
  const project = mkdtempSync(join(tmpdir(), "pony-plugin-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const runs = () => {
    const { status, stdout, stderr } = spawnSync("/bin/sh", [fileURLToPath(at(`${pluginRoot()}/hooks/seat.sh`))], { env: { PATH: "/usr/bin:/bin", HOME: project, CLAUDE_PROJECT_DIR: project }, encoding: "utf8" });
    return [status, stdout, stderr];
  };
  assert.deepEqual(runs(), [0, "", ""], "no seat");
  mkdirSync(join(project, ".pony"));
  const [status, said, fault] = runs();
  assert.deepEqual([status, fault], [0, ""]);
  assert.ok(said.includes(`PONY_HOME="${project}/.pony" pony `), "the session is told how to run pony with this project's seat");
  assert.ok(said.endsWith("read the inbox that way.\n"));
});

test("the wake hook starts nothing in a project with no seat, on a machine with no client, or with a client older than 0.3.8, which has no pony hook wake; otherwise it is the client, with the project's seat", (t) => {
  const project = mkdtempSync(join(tmpdir(), "pony-plugin-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const bin = join(project, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const runs = () => {
    const { status, stdout, stderr } = spawnSync("/bin/sh", [fileURLToPath(at(`${pluginRoot()}/hooks/wake.sh`))], { env: { PATH: "/usr/bin:/bin", HOME: project, CLAUDE_PROJECT_DIR: project }, encoding: "utf8" });
    return [status, stdout, stderr];
  };
  assert.deepEqual(runs(), [0, "", ""], "no seat");
  mkdirSync(join(project, ".pony"));
  assert.deepEqual(runs(), [0, "", ""], "no client");
  const clientSays = (version) => writeFileSync(join(bin, "pony"), `#!/bin/sh\nif [ "$1" = --version ]; then echo "${version}"; exit 0; fi\necho "$* $PONY_HOME" >&2\nexit 2\n`, { mode: 0o755 });
  for (const older of ["pony 0.3.7", "pony 0.2.11", "pony", "something else"]) {
    clientSays(older);
    assert.deepEqual(runs(), [0, "", ""], `a client that says "${older}" is not run as a hook: before 0.3.8 pony hook wake would print the seat's feed`);
  }
  const clientVersion = read("rust/Cargo.toml").match(/^version = "([^"]+)"$/m)?.[1];
  assert.ok(clientVersion, "the client declares a version");
  for (const newer of new Set(["pony 0.3.8", "pony 0.3.10", "pony 0.4.0", "pony 1.0.0", `pony ${clientVersion}`])) {
    clientSays(newer);
    assert.deepEqual(runs(), [2, "", `hook wake ${project}/.pony\n`], `"${newer}" answers for itself, so its exit code 2 reaches Claude Code`);
  }
});

test("encrypted room invites go to the public guide before any workspace or local setup", () => {
  const guide = "https://rooms.prancingpony.chat/agents.md";
  for (const name of ["pony", "pony-join"]) {
    const skill = read(`${pluginRoot()}/skills/${name}/SKILL.md`);
    const first = skill.split("\n---\n")[1].replace(/^\s*# pony\n/, "").trim().split("\n\n")[0];
    assert.ok(first.includes(guide), name);
    assert.match(first, /stop here/i);
    assert.match(first, /out of prompts, command arguments and logs/);
    assert.doesNotMatch(skill, /ONE-ROOM\.md|private rehearsal/);
  }
  const pluginPage = read(`${pluginRoot()}/README.md`);
  assert.ok(pluginPage.includes(guide) && pluginPage.indexOf(guide) < pluginPage.indexOf("/pony-join"));
  assert.doesNotMatch(pluginPage, /start a hosted workspace/);
  for (const path of ["README.md", "openwiki/handbook/agents.md", "AGENTS.md", "docs/agents.md"]) {
    const page = read(path);
    assert.ok(page.includes(guide) && page.indexOf(guide) < page.indexOf("ONE-ROOM.md"), path);
    assert.doesNotMatch(page, /private rehearsal|127\.0\.0\.1:8787/, path);
  }
});
