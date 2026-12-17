import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pageSourceFiles, repository } from "./page-source.mjs";

const read = (path) => readFileSync(join(repository, path), "utf8");

test("the page carries no style of its own and links the built stylesheet", () => {
  const page = read("docs/index.html");
  assert.equal(/<style\b/.test(page), false, "the page's styles belong in web/css/");
  assert.equal(page.match(/<link rel="stylesheet" href="\/app\/page\.css">/g)?.length, 1);
});

test("web/css/page.css imports every other stylesheet under web/css, once each", () => {
  const sheets = pageSourceFiles().filter((path) => path.startsWith("web/css/") && path.endsWith(".css") && path !== "web/css/page.css").map((path) => path.slice("web/css/".length)).sort();
  const imported = [...read("web/css/page.css").matchAll(/^@import "([^"]+)";$/gm)].map((found) => found[1]);
  assert.deepEqual(imported.slice(0, 2), ["../../design/tokens.css", "tokens.css"], "the design tokens come before app overrides");
  const designSheets = imported.filter((path) => path.startsWith("../../design/"));
  assert.equal(new Set(designSheets).size, designSheets.length, "each design stylesheet is imported once");
  for (const component of ["actions.css", "surfaces.css"]) {
    assert.ok(designSheets.includes("../../design/components/" + component));
  }
  assert.deepEqual(imported.filter((path) => !path.startsWith("../../design/")).sort(), sheets);
  assert.equal(read("web/css/page.css").trim().split("\n").length, imported.length, "page.css only imports");
});

test("app styles consume shared and app tokens, with no local custom properties or literal radii", () => {
  const sheets = pageSourceFiles().filter((path) => path.startsWith("web/css/") && path !== "web/css/tokens.css" && path !== "web/css/page.css");
  const tokens = ["design/tokens.css", "web/css/tokens.css"].map(read).join("\n");
  const defined = new Set([...tokens.matchAll(/(--[a-z0-9-]+):/g)].map((found) => found[1]));
  for (const path of sheets) {
    const css = read(path);
    assert.equal(/--[a-z0-9-]+:/.test(css), false, `${path} defines a custom property; tokens.css holds them all`);
    const unknown = [...css.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((found) => found[1]).filter((name) => !defined.has(name));
    assert.deepEqual(unknown, [], `${path} reads tokens that tokens.css does not define`);
    assert.equal(/border-radius: (?:999px|50%|10px|16px|6px);/.test(css), false, `${path} writes a radius that tokens.css names`);
  }
});
