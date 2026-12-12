import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { repository } from "./page-source.mjs";

const VENDOR = join(repository, "web", "vendor");
const KEPT_BY_US = ["SUMS", "SOURCES"];
const SHARED_BY_THE_MAP = ["preact", "preact/hooks", "preact/jsx-runtime", "@preact/signals", "@preact/signals-core"];
const SERVED_AT = "/app/vendor/";

const vendored = (path) => readFileSync(join(VENDOR, path));
const lines = (path) => vendored(path).toString("utf8").split("\n").filter(Boolean);
const filesVendored = () =>
  readdirSync(VENDOR, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(VENDOR, join(entry.parentPath, entry.name)).split("\\").join("/"))
    .filter((path) => !KEPT_BY_US.includes(path))
    .sort();
const sums = () => new Map(lines("SUMS").map((line) => { const [sum, path] = line.split(/ {2}/); return [path, sum]; }));
const sources = () => lines("SOURCES").map((line) => { const [folder, name, version, tarball, integrity, typeLicence] = line.split(" "); return { folder, name, version, tarball, integrity, typeLicence }; });

test("every file under web/vendor has its SHA-256 in web/vendor/SUMS, and each file matches it", () => {
  const listed = sums();
  assert.deepEqual([...listed.keys()].sort(), filesVendored(), "web/vendor/SUMS lists exactly the files under web/vendor");
  const changed = [...listed].filter(([path, sum]) => createHash("sha256").update(vendored(path)).digest("hex") !== sum).map(([path]) => path);
  assert.deepEqual(changed, [], "these vendored files are not the ones whose sums were kept; vendored files are copied from their release and never edited");
});

test("each folder under web/vendor is the npm release web/vendor/SOURCES names, with its licence, and a typeface also with the Open Font License from its own repository", () => {
  const listed = sums(), named = sources();
  const folders = [...new Set(filesVendored().map((path) => path.split("/")[0]))].sort();
  assert.deepEqual(named.map((one) => one.folder).sort(), folders, "web/vendor/SOURCES names the release of each folder");
  const typefaces = new Set(filesVendored().filter((path) => path.endsWith(".woff2")).map((path) => path.split("/")[0]));
  for (const { folder, name, version, tarball, integrity, typeLicence } of named) {
    const kept = JSON.parse(vendored(folder + "/package.json").toString("utf8"));
    assert.deepEqual({ name: kept.name, version: kept.version }, { name, version }, folder);
    assert.equal(tarball, `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`, folder);
    assert.match(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, folder);
    assert.ok(listed.has(folder + "/LICENSE"), folder + " carries its licence");
    if (!typefaces.has(folder)) { assert.equal(typeLicence, undefined, folder + " is no typeface, so SOURCES names no font licence for it"); continue; }
    assert.match(typeLicence || "", /^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[0-9a-f]{40}\/(?:OFL\.txt|LICENSE\.md)$/, folder + ": SOURCES names the typeface's licence in its upstream repository, at one commit");
    assert.ok(listed.has(folder + "/OFL.txt"), folder + " carries the typeface's SIL Open Font License as its designers publish it");
  }
});

test("the page's one import map names a vendored file for Preact, its hooks and JSX runtime, and the signals, before any module loads", () => {
  const page = readFileSync(join(repository, "docs", "index.html"), "utf8");
  const maps = page.split('<script type="importmap">').slice(1);
  assert.equal(maps.length, 1, "docs/index.html has one import map");
  const { imports } = JSON.parse(maps[0].split("</script>")[0]);
  assert.deepEqual(Object.keys(imports).sort(), [...SHARED_BY_THE_MAP].sort());
  const listed = sums();
  for (const [name, address] of Object.entries(imports)) assert.ok(address.startsWith(SERVED_AT) && listed.has(address.slice(SERVED_AT.length)), `${name} maps to ${address}, which is not a vendored file`);
  const mapAt = page.indexOf('<script type="importmap">');
  assert.ok(mapAt < page.indexOf("</head>") && mapAt < page.indexOf('<script type="module"'), "the import map comes before the head ends, where the build puts the page's script");
});

const FONT_BUDGET_BYTES = 300 * 1024;
const FONT_TOKENS = ["--font-display", "--font-text", "--font-mono"];
const TEXT_FACE = "--font-text";

const familiesNamed = () => {
  const tokens = readFileSync(join(repository, "web", "css", "tokens.css"), "utf8");
  return Object.fromEntries(FONT_TOKENS.map((token) => [token, tokens.match(new RegExp(token + ": *([^,;]+)"))[1].trim().replace(/"/g, "")]));
};
const fontFaces = () =>
  readdirSync(join(repository, "web", "css"))
    .filter((name) => name.endsWith(".css"))
    .flatMap((name) => [...readFileSync(join(repository, "web", "css", name), "utf8").matchAll(/@font-face *\{([^}]*)\}/g)].map((found) => found[1]))
    .map((body) => ({ family: (body.match(/font-family: *"?([^";]+)"?;/) || [])[1], style: (body.match(/font-style: *([a-z]+)/) || [, "normal"])[1], display: (body.match(/font-display: *([a-z]+)/) || [])[1], src: (body.match(/src: *url\("?([^")]+)"?\) *format\("woff2(?:-variations)?"\)/) || [])[1] }));

test("the three type families the tokens name are woff2 files vendored under web/vendor, declared in the page's stylesheet from the inn itself and swapped in, within about 300 kB", () => {
  const listed = sums(), faces = fontFaces(), families = Object.values(familiesNamed());
  assert.deepEqual([...new Set(faces.map((face) => face.family))].sort(), [...families].sort(), "web/css declares a face for each family tokens.css names, and no other");
  for (const face of faces) {
    assert.equal(face.display, "swap", `${face.family} ${face.style} shows the fallback face until it arrives`);
    assert.ok(face.src && face.src.startsWith(SERVED_AT) && face.src.endsWith(".woff2") && listed.has(face.src.slice(SERVED_AT.length)), `${face.family} ${face.style} is read from a vendored woff2 at the inn, not ${face.src}`);
  }
  const woff2 = filesVendored().filter((path) => path.endsWith(".woff2"));
  assert.deepEqual(woff2, [...new Set(faces.map((face) => face.src.slice(SERVED_AT.length)))].sort(), "every vendored woff2 is a face the page declares");
  const bytes = woff2.reduce((sum, path) => sum + vendored(path).length, 0);
  assert.ok(bytes <= FONT_BUDGET_BYTES, `the faces weigh ${bytes} bytes, past ${FONT_BUDGET_BYTES}`);
});

test("the page preloads only the text face, and neither the page nor its stylesheets name an address outside the inn", () => {
  const page = readFileSync(join(repository, "docs", "index.html"), "utf8");
  const preloads = [...page.matchAll(/<link rel="preload"[^>]*>/g)].map((found) => found[0]);
  const text = fontFaces().find((face) => face.family === familiesNamed()[TEXT_FACE] && face.style === "normal");
  assert.deepEqual(preloads, [`<link rel="preload" href="${text?.src}" as="font" type="font/woff2" crossorigin>`], "one preload, the upright text face");
  const linked = [...page.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="([^"]+)"/g)].map((found) => found[1]).filter((address) => /^(?:[a-z]+:)?\/\//i.test(address));
  assert.deepEqual(linked, [], "the page links nothing from another address");
  const css = readdirSync(join(repository, "web", "css")).map((name) => readFileSync(join(repository, "web", "css", name), "utf8")).join("\n");
  assert.deepEqual([...css.matchAll(/url\("?((?:[a-z]+:)?\/\/[^")]+)/gi)].map((found) => found[1]), [], "the stylesheets read nothing from another address");
  assert.equal(/@import +(?:url\()?"?(?:[a-z]+:)?\/\//i.test(css), false, "the stylesheets import nothing from another address");
});
