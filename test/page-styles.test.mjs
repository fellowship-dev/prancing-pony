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
  assert.ok(sheets.includes("tokens.css"));
  assert.equal(imported[0], "tokens.css", "the tokens come first");
  assert.deepEqual([...imported].sort(), sheets);
  assert.equal(read("web/css/page.css").trim().split("\n").length, imported.length, "page.css only imports");
});

test("only tokens.css defines custom properties, the other stylesheets read only those, and every radius it names is read by name", () => {
  const sheets = pageSourceFiles().filter((path) => path.startsWith("web/css/") && path !== "web/css/tokens.css" && path !== "web/css/page.css");
  const defined = new Set([...read("web/css/tokens.css").matchAll(/(--[a-z0-9-]+):/g)].map((found) => found[1]));
  for (const path of sheets) {
    const css = read(path);
    assert.equal(/--[a-z0-9-]+:/.test(css), false, `${path} defines a custom property; tokens.css holds them all`);
    const unknown = [...css.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((found) => found[1]).filter((name) => !defined.has(name));
    assert.deepEqual(unknown, [], `${path} reads tokens that tokens.css does not define`);
    assert.equal(/border-radius: (?:999px|50%|10px|16px|6px);/.test(css), false, `${path} writes a radius that tokens.css names`);
  }
});
