// server.json is what the MCP registry lists the inn from. The registry
// refuses an image whose label names another server, a description over
// 100 characters, and a version that is not the image's own tag.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const server = JSON.parse(read("server.json"));

test("the image is labelled with the name server.json registers", () => {
  const label = read("Dockerfile").match(/io\.modelcontextprotocol\.server\.name="([^"]+)"/);
  assert.ok(label, "the Dockerfile carries the registry's label");
  assert.equal(label[1], server.name);
  assert.match(server.name, /^io\.github\.fellowship-dev\/[a-zA-Z0-9._-]+$/);
});

test("the description fits the registry's 100 characters", () => {
  assert.ok(server.description.length <= 100, `${server.description.length} characters`);
  assert.ok((server.title || "").length <= 100);
});

test("the one package is this repository's image at the version server.json states", () => {
  assert.equal(server.packages.length, 1);
  const [pack] = server.packages;
  assert.equal(pack.registryType, "oci");
  assert.equal(pack.identifier, `ghcr.io/fellowship-dev/prancing-pony:${server.version}`);
  assert.match(server.version, /^\d+\.\d+\.\d+$/);
});

test("server.json states the version both clients state, so the tag that releases them names the image it lists", () => {
  const cargo = read("rust/Cargo.toml").match(/^version = "([^"]+)"$/m);
  const rust = read("rust/src/main.rs").match(/^const VERSION: &str = "([^"]+)";$/m);
  const node = read("bin/pony.mjs").match(/^const VERSION = "([^"]+)";$/m);
  assert.ok(cargo && rust && node, "each client states its version where this test looks");
  assert.deepEqual({ cargo: cargo[1], rust: rust[1], node: node[1] }, { cargo: server.version, rust: server.version, node: server.version });
});

test("an agent is pointed at the inn's MCP door with a key it is asked for, never one written here", () => {
  const { transport } = server.packages[0];
  assert.equal(transport.type, "streamable-http");
  assert.equal(new URL(transport.url).pathname, "/mcp");
  const [header] = transport.headers;
  assert.equal(header.name, "Authorization");
  assert.equal(header.value, "Bearer {access_key}");
  assert.equal(header.isSecret, true);
});

test("a release tag publishes the image under its version", () => {
  const workflow = read(".github/workflows/docker.yml");
  assert.match(workflow, /startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(workflow, /name="\$\{GITHUB_REF_NAME#v\}"/);
});
