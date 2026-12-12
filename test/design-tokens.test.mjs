import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL("../design/" + path, import.meta.url), "utf8");
const tokensCss = read("tokens.css");
const tokens = JSON.parse(read("tokens.json"));
const blockFiles = ["base.css", ...readdirSync(new URL("../design/components/", import.meta.url)).filter((name) => name.endsWith(".css")).map((name) => "components/" + name)];
const stylePage = read("index.html");
const stylePageCss = [...stylePage.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((found) => found[1]).join("\n");

const tidy = (value) => String(value).trim().toLowerCase().replace(/\s+/g, " ").replace(/\s*([(),])\s*/g, "$1");

const rulesOf = (css, media = "") => {
  const rules = [];
  let at = 0;
  while (at < css.length) {
    const open = css.indexOf("{", at);
    if (open < 0) break;
    const head = css.slice(at, open).trim().replace(/\s+/g, " ");
    if (head.startsWith("@media")) {
      let depth = 1;
      let end = open + 1;
      for (; depth > 0; end++) {
        if (css[end] === "{") depth++;
        if (css[end] === "}") depth--;
      }
      rules.push(...rulesOf(css.slice(open + 1, end - 1), head));
      at = end;
    } else {
      const close = css.indexOf("}", open);
      rules.push({ media, selector: head.replace(/\s*,\s*/g, ", "), body: css.slice(open + 1, close) });
      at = close + 1;
    }
  }
  return rules;
};

const declarationsOf = (body) =>
  body
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => [part.slice(0, part.indexOf(":")).trim(), part.slice(part.indexOf(":") + 1)]);

const customPropertiesOf = (body) =>
  Object.fromEntries(declarationsOf(body).filter(([name]) => name.startsWith("--")).map(([name, value]) => [name.slice(2), tidy(value)]));

const cssRules = rulesOf(tokensCss);

const tokensInCss = () => {
  const found = {};
  for (const { media, selector, body } of cssRules) {
    const properties = customPropertiesOf(body);
    if (Object.keys(properties).length === 0) continue;
    const key = `${media} ${selector}`.trim();
    assert.equal(found[key], undefined, `tokens.css has two rules for ${key}; keep one`);
    found[key] = properties;
  }
  return found;
};

const tidied = (entries) => Object.fromEntries(Object.entries(entries).map(([name, value]) => [name, tidy(value)]));

const tokensInJson = () => {
  const expected = {};
  expected[":root"] = tidied(Object.assign({}, ...Object.values(tokens.constants)));
  expected[":root, [data-palette]"] = tidied(tokens.palette_aliases);
  for (const [name, palette] of Object.entries(tokens.palettes)) {
    const selector = name === tokens.default_palette ? `:root, [data-palette="${name}"]` : `[data-palette="${name}"]`;
    const roles = Object.fromEntries(Object.entries(palette.roles).map(([role, { light, dark }]) => [role, `light-dark(${light}, ${dark})`]));
    expected[selector] = tidied({ ...roles, ...palette.fixed });
  }
  expected[':root, [data-density="comfortable"]'] = tidied(tokens.density.comfortable);
  expected['[data-density="compact"]'] = tidied(tokens.density.compact);
  expected[`@media ${tokens.narrow.media} :root`] = tidied(tokens.narrow.tokens);
  expected["@media (prefers-reduced-motion: reduce) :root"] = tidied(tokens.reduced_motion);
  expected['[data-motion="reduce"]'] = tidied(tokens.reduced_motion);
  return expected;
};

test("tokens.css and tokens.json hold the same tokens with the same values", () => {
  assert.deepEqual(tokensInCss(), tokensInJson(), "tokens.css is the source: change tokens.json to match it, or the other way round, in the same commit");
});

test("the page follows the system's light or dark unless data-theme picks one", () => {
  const schemeOf = (selector) => cssRules.filter((rule) => rule.media === "" && rule.selector === selector).flatMap((rule) => declarationsOf(rule.body)).find(([name]) => name === "color-scheme")?.[1].trim();
  assert.equal(schemeOf(":root"), "light dark");
  assert.equal(schemeOf('[data-theme="light"]'), "light");
  assert.equal(schemeOf('[data-theme="dark"]'), "dark");
});

test("every palette names every role, in light and in dark", () => {
  const palettes = Object.entries(tokens.palettes);
  assert.ok(palettes.length >= 5, "the Great Hall and at least four workspace palettes");
  assert.ok(tokens.palettes[tokens.default_palette], "the default palette is one of the palettes");
  const roles = Object.keys(tokens.palettes[tokens.default_palette].roles).sort();
  for (const [name, palette] of palettes) {
    assert.deepEqual(Object.keys(palette.roles).sort(), roles, `${name} names the same roles as ${tokens.default_palette}`);
    assert.deepEqual(Object.keys(palette.fixed).sort(), Object.keys(tokens.palettes[tokens.default_palette].fixed).sort(), `${name} fixes the same tokens`);
    for (const [role, values] of Object.entries(palette.roles)) assert.deepEqual(Object.keys(values).sort(), ["dark", "light"], `${name} ${role} has a light and a dark value`);
  }
});

test("both densities set the same tokens", () => {
  assert.deepEqual(Object.keys(tokens.density.compact).sort(), Object.keys(tokens.density.comfortable).sort());
});

test("reduced motion stops every duration and pauses every loop", () => {
  const durations = Object.keys(tokens.constants.motion).filter((name) => name.startsWith("dur-"));
  assert.deepEqual(Object.keys(tokens.reduced_motion).sort(), [...durations, "loop"].sort());
  assert.ok(durations.every((name) => tokens.reduced_motion[name] === "0.01ms"));
  assert.equal(tokens.reduced_motion.loop, "paused");
});

const luminance = (hex) => {
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};
const contrast = (one, other) => {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
};

test("words stay readable on every surface of every palette, in light and in dark", () => {
  const words = ["text", "text-muted", "text-link", "positive", "negative"];
  const surfaces = ["surface-page", "surface-raised", "surface-sunken", "surface-sidebar", "surface-rail", "surface-note"];
  const faults = [];
  for (const [name, palette] of Object.entries(tokens.palettes)) {
    for (const theme of tokens.themes) {
      const value = (role) => palette.roles[role][theme];
      const check = (front, back, least) => {
        const ratio = contrast(value(front), value(back));
        if (ratio < least) faults.push(`${name} ${theme}: ${front} on ${back} is ${ratio.toFixed(2)}:1, under ${least}:1`);
      };
      for (const front of words) for (const back of surfaces) check(front, back, 4.5);
      check("text-on-accent", "accent", 4.5);
      check("focus", "surface-page", 3);
      check("focus", "surface-raised", 3);
    }
  }
  assert.deepEqual(faults, []);
});

test("the input outline contrasts with the field and card in every palette", () => {
  const alias = tokens.palette_aliases["border-control"];
  assert.match(alias, /^var\(--[a-z-]+\)$/);
  const role = alias.slice(6, -1);
  const roomCss = readFileSync(new URL("../web/css/tokens.css", import.meta.url), "utf8");
  const roomRule = rulesOf(roomCss).find(({ selector }) => selector === ":root, [data-tint]");
  assert.equal(customPropertiesOf(roomRule?.body ?? "")["border-control"], tidy(alias));
  for (const [name, palette] of Object.entries(tokens.palettes)) {
    for (const theme of tokens.themes) {
      for (const surface of ["surface-page", "surface-raised"]) {
        const ratio = contrast(palette.roles[role][theme], palette.roles[surface][theme]);
        assert.ok(ratio >= 3, `${name} ${theme}: control border on ${surface} is ${ratio.toFixed(2)}:1`);
      }
    }
  }
});

const blockSources = () => [...blockFiles.map((path) => [path, read(path)]), ["index.html <style>", stylePageCss]];

test("the blocks and the style page use roles, never a raw colour", () => {
  const faults = [];
  for (const [path, css] of blockSources()) {
    for (const found of css.matchAll(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|color-mix)\(/gi)) faults.push(`${path}: ${found[0]}`);
  }
  assert.deepEqual(faults, [], "name the role in tokens.css; add a role there if none fits");
});

test("every token a block reads is defined", () => {
  const defined = new Set(Object.values(tokensInCss()).flatMap((properties) => Object.keys(properties)));
  const faults = [];
  for (const [path, css] of blockSources()) {
    const own = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((found) => found[1].slice(2)));
    for (const found of css.matchAll(/var\(--([\w-]+)/g)) {
      if (!defined.has(found[1]) && !own.has(found[1])) faults.push(`${path}: --${found[1]}`);
    }
  }
  assert.deepEqual(faults, []);
});
