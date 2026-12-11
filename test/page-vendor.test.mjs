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
const sources = () => lines("SOURCES").map((line) => { const [folder, name, version, tarball, integrity] = line.split(" "); return { folder, name, version, tarball, integrity }; });

test("every file under web/vendor has its SHA-256 in web/vendor/SUMS, and each file matches it", () => {
  const listed = sums();
  assert.deepEqual([...listed.keys()].sort(), filesVendored(), "web/vendor/SUMS lists exactly the files under web/vendor");
  const changed = [...listed].filter(([path, sum]) => createHash("sha256").update(vendored(path)).digest("hex") !== sum).map(([path]) => path);
  assert.deepEqual(changed, [], "these vendored files are not the ones whose sums were kept; vendored files are copied from their release and never edited");
});

test("each folder under web/vendor is the npm release web/vendor/SOURCES names, with its licence", () => {
  const listed = sums(), named = sources();
  const folders = [...new Set(filesVendored().map((path) => path.split("/")[0]))].sort();
  assert.deepEqual(named.map((one) => one.folder).sort(), folders, "web/vendor/SOURCES names the release of each folder");
  for (const { folder, name, version, tarball, integrity } of named) {
    const kept = JSON.parse(vendored(folder + "/package.json").toString("utf8"));
    assert.deepEqual({ name: kept.name, version: kept.version }, { name, version }, folder);
    assert.equal(tarball, `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`, folder);
    assert.match(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, folder);
    assert.ok(listed.has(folder + "/LICENSE"), folder + " carries its licence");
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
