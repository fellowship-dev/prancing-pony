import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { pageSourceFiles } from "./page-source.mjs";

const PAGE_SOURCE = pageSourceFiles();
const CLAIM_WORKER_SOURCE = readdirSync(new URL("../start/src/", import.meta.url)).filter((name) => name.endsWith(".ts")).map((name) => "start/src/" + name);

const COVERED = [
  "docs/index.html",
  "docs/authorize.html",
  "docs/sw.js",
  "test/walk.mjs",
  "test/browser.mjs",
  "test/same-look.mjs",
  "test/walk-artifacts.mjs",
  "test/no-comments.test.mjs",
  "test/design-tokens.test.mjs",
  "design/index.html",
  "design/pony.css",
  "design/tokens.css",
  "design/base.css",
  "design/components/actions.css",
  "design/components/identity.css",
  "design/components/chat.css",
  "design/components/navigation.css",
  "design/components/surfaces.css",
  "test/page-files-short.test.mjs",
  "test/page-styles.test.mjs",
  "test/page-source.mjs",
  "bin/pool.mjs",
  ...CLAIM_WORKER_SOURCE,
  ...PAGE_SOURCE,
];

const A_VALUE = "value";
const WORDS_A_REGEX_MAY_FOLLOW = new Set(["return", "typeof", "case", "in", "of", "void", "delete", "throw", "new", "else", "do", "instanceof", "yield", "await"]);
const MARKS_A_REGEX_MAY_FOLLOW = "(,=:[!&|?{;+-*%<>~^";
const regexMayFollow = (previous) => previous === "" || WORDS_A_REGEX_MAY_FOLLOW.has(previous) || MARKS_A_REGEX_MAY_FOLLOW.includes(previous);

const commentsInJavaScript = (source) => {
  const comments = [];
  const bracesOpenInsideTemplates = [];
  let previous = "";
  let at = source.startsWith("#!") ? source.indexOf("\n") : 0;
  if (at < 0) return comments;

  const endOf = (closing, from) => {
    const found = source.indexOf(closing, from);
    return found < 0 ? source.length : found + closing.length;
  };
  const afterQuoted = (quote, from) => {
    let end = from;
    while (end < source.length && source[end] !== quote) end += source[end] === "\\" ? 2 : 1;
    return end + 1;
  };
  const afterRegex = (from) => {
    let end = from;
    let inClass = false;
    for (; end < source.length; end++) {
      if (source[end] === "\\") end++;
      else if (source[end] === "[") inClass = true;
      else if (source[end] === "]") inClass = false;
      else if (source[end] === "/" && !inClass) break;
    }
    return end + 1;
  };
  const readTemplateText = (from) => {
    let end = from;
    while (end < source.length && source[end] !== "`" && !source.startsWith("${", end)) end += source[end] === "\\" ? 2 : 1;
    if (source[end] === "`") {
      previous = A_VALUE;
      return end + 1;
    }
    bracesOpenInsideTemplates.push(0);
    previous = "{";
    return end + 2;
  };
  const keep = (end) => {
    comments.push({ at, text: source.slice(at, end).trimEnd() });
    return end;
  };

  while (at < source.length) {
    const char = source[at];
    const word = /[\w$]/.test(char) ? source.slice(at).match(/^[\w$]+/)[0] : "";
    if (source.startsWith("//", at)) at = keep(endOf("\n", at));
    else if (source.startsWith("/*", at)) at = keep(endOf("*/", at));
    else if (char === "/" && regexMayFollow(previous)) [at, previous] = [afterRegex(at + 1), A_VALUE];
    else if (char === '"' || char === "'") [at, previous] = [afterQuoted(char, at + 1), A_VALUE];
    else if (char === "`") at = readTemplateText(at + 1);
    else if (char === "}" && bracesOpenInsideTemplates.at(-1) === 0) {
      bracesOpenInsideTemplates.pop();
      at = readTemplateText(at + 1);
    } else if (/\s/.test(char)) at++;
    else if (word) [at, previous] = [at + word.length, word];
    else {
      if (char === "{" && bracesOpenInsideTemplates.length) bracesOpenInsideTemplates.push(bracesOpenInsideTemplates.pop() + 1);
      if (char === "}" && bracesOpenInsideTemplates.length) bracesOpenInsideTemplates.push(bracesOpenInsideTemplates.pop() - 1);
      [at, previous] = [at + 1, char];
    }
  }
  return comments;
};

const commentsInCss = (source) =>
  [...source.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//g)]
    .filter((found) => found[0].startsWith("/*"))
    .map((found) => ({ at: found.index, text: found[0] }));

const commentsInHtml = (source) => {
  const comments = [];
  const parts = /<!--[\s\S]*?-->|<script\b[^>]*>([\s\S]*?)<\/script>|<style\b[^>]*>([\s\S]*?)<\/style>/g;
  for (const found of source.matchAll(parts)) {
    const [whole, script, style] = found;
    const inside = script ?? style;
    if (inside === undefined) {
      comments.push({ at: found.index, text: whole });
      continue;
    }
    const insideStartsAt = found.index + whole.lastIndexOf("</") - inside.length;
    const within = script === undefined ? commentsInCss(inside) : commentsInJavaScript(inside);
    comments.push(...within.map((comment) => ({ at: insideStartsAt + comment.at, text: comment.text })));
  }
  return comments;
};

const commentsIn = (path, source) => {
  const found = path.endsWith(".html") ? commentsInHtml(source) : path.endsWith(".css") ? commentsInCss(source) : commentsInJavaScript(source);
  return found.map(({ at, text }) => `${path}:${source.slice(0, at).split("\n").length}: ${text}`);
};

const TOLD_APART = [
  { what: "two slashes in a string", path: "a.js", source: 'const door = "wss://inn";', comments: [] },
  { what: "an address in single quotes", path: "a.js", source: "fetch('https://example.com/a', { mode: \"cors\" });", comments: [] },
  { what: "a star and a slash in a string", path: "a.js", source: 'watch({ urlPattern: "*/files/*" });', comments: [] },
  { what: "a quote escaped in a string", path: "a.js", source: 'const said = "he said \\"//\\" twice";', comments: [] },
  { what: "a regular expression holding /* and //", path: "a.js", source: 'const tidy = path.replace(/[/*]+\\//g, "/");', comments: [] },
  { what: "a regular expression after return", path: "a.js", source: "const slashed = (text) => { return /\\/\\/|[/*]/.test(text); };", comments: [] },
  { what: "a template holding an address", path: "a.js", source: "const page = await fetch(`http://127.0.0.1:${port}/json`);", comments: [] },
  { what: "a template holding a string and a template", path: "a.js", source: 'const line = `see ${rooms.map((room) => "//" + { a: room }.a).join(`, `)} at https://example.com`;', comments: [] },
  { what: "a division before a comment", path: "a.js", source: "const share = pints / drinkers; // each", comments: ["a.js:1: // each"] },
  { what: "a division after a bracket", path: "a.js", source: "const half = (left + right) / 2; // the middle", comments: ["a.js:1: // the middle"] },
  { what: "a line comment", path: "a.js", source: "let pints = 3;\n// counted twice\npints++;", comments: ["a.js:2: // counted twice"] },
  { what: "a block comment", path: "a.js", source: 'const inn =\n  /* the old one */ "bree";', comments: ["a.js:2: /* the old one */"] },
  { what: "a comment inside a template's expression", path: "a.js", source: "const line = `at ${door /* the back one */}`;", comments: ["a.js:1: /* the back one */"] },
  { what: "the line that names the interpreter", path: "a.mjs", source: '#!/usr/bin/env node\nimport "node:fs"; // read', comments: ["a.mjs:2: // read"] },
  { what: "an address in a page's attribute and text", path: "a.html", source: '<a href="https://example.com">https://example.com</a>', comments: [] },
  { what: "a comment in a page", path: "a.html", source: "<p>one</p>\n<!-- the old door -->\n<p>two</p>", comments: ["a.html:2: <!-- the old door -->"] },
  { what: "a comment in a page's style", path: "a.html", source: '<style>\na { background: url("//example.com/*.png"); }\n/* wide */\n</style>', comments: ["a.html:3: /* wide */"] },
  { what: "a comment in a page's script", path: "a.html", source: '<p>one</p>\n<script>\nconst door = "wss://inn"; // knock\nconst mark = "<!-- kept -->";\n</script>', comments: ["a.html:3: // knock"] },
];

for (const { what, path, source, comments } of TOLD_APART) {
  test(`the guard knows ${what}`, () => {
    assert.deepEqual(commentsIn(path, source), comments);
  });
}

test("the page's source under web/ is among the covered files", () => {
  assert.ok(PAGE_SOURCE.includes("web/src/main.ts"), PAGE_SOURCE.join(", "));
});

test("the claim Worker's source under start/ is among the covered files", () => {
  assert.ok(CLAIM_WORKER_SOURCE.includes("start/src/index.ts"), CLAIM_WORKER_SOURCE.join(", "));
});

test("the covered files carry no comments", () => {
  const found = COVERED.flatMap((path) => commentsIn(path, readFileSync(new URL("../" + path, import.meta.url), "utf8")));
  assert.equal(found.length, 0, `this repository carries no code comments; delete each of these and let a name say what it said:\n${found.join("\n")}`);
});
