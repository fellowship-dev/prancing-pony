import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TINTS as SERVED } from "../src/chat/caller.ts";
import { TINTS, tintOf } from "../web/src/api.ts";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const pageTokens = read("web/css/tokens.css");
const designed = JSON.parse(read("design/tokens.json")).palettes;
const declarationsOf = (body) => Object.fromEntries([...body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((found) => [found[1].slice(2), found[2].trim()]));
const rootRoles = Object.keys(declarationsOf(pageTokens.split("}")[0]));
const tintBlock = (tint) => pageTokens.match(new RegExp(`\\[data-tint="${tint}"\\] \\{([^}]*)\\}`))?.[1];

test("the page knows the tints the inn serves, and takes anything else as the Great Hall", () => {
  assert.deepEqual([...TINTS], [...SERVED]);
  assert.equal(tintOf("dusk"), "dusk");
  for (const odd of [undefined, null, "", "great-hall", "DUSK", 3]) assert.equal(tintOf(odd), "hall");
});

test("the Great Hall is the page as it was: no tint block for hall", () => {
  assert.equal(tintBlock("hall"), undefined);
});

test("every other tint sets each of the page's colour roles to the design system's palette of the same name, light and dark", () => {
  for (const tint of TINTS.filter((one) => one !== "hall")) {
    const block = tintBlock(tint);
    assert.ok(block, `web/css/tokens.css has no [data-tint="${tint}"] block`);
    const roles = designed[tint].roles;
    const expected = Object.fromEntries(rootRoles.filter((role) => roles[role]).map((role) => [role, `light-dark(${roles[role].light}, ${roles[role].dark})`]));
    assert.ok(Object.keys(expected).length > 10);
    assert.deepEqual(declarationsOf(block), expected, `${tint} differs from design/tokens.json`);
  }
});

test("the page's own Great Hall, on its root, is design/tokens.json's: every colour role light and dark, and every constant and density value it declares", () => {
  const great = JSON.parse(read("design/tokens.json"));
  const hall = great.palettes["great-hall"];
  const root = declarationsOf(pageTokens.split("}")[0]);
  for (const [role, value] of Object.entries(hall.roles)) assert.equal(root[role], `light-dark(${value.light}, ${value.dark})`, `--${role} differs from the Great Hall`);
  const constants = Object.assign({}, ...Object.values(great.constants), great.density.comfortable, hall.fixed);
  const fallbackOnly = new Set(["font-text"]);
  const declared = Object.keys(root).filter((name) => name in constants && !fallbackOnly.has(name));
  assert.ok(declared.length > 30);
  for (const name of declared) assert.equal(root[name], String(constants[name]), `--${name} differs from design/tokens.json`);
  assert.ok(root["font-text"].startsWith(constants["font-text"].split(",")[0] + ","), "the page's text face is the design's first");
});

test("the browser's bar takes the Great Hall's page colour, light and dark", () => {
  const surface = JSON.parse(read("design/tokens.json")).palettes["great-hall"].roles["surface-page"];
  const page = read("docs/index.html");
  assert.ok(page.includes(`<meta name="theme-color" content="${surface.light}" media="(prefers-color-scheme: light)">`));
  assert.ok(page.includes(`<meta name="theme-color" content="${surface.dark}" media="(prefers-color-scheme: dark)">`));
});
