import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const here = (path) => new URL("../" + path, import.meta.url);

async function namesTheCodeReads() {
  const names = new Set();
  for (const file of (await readdir(here("src"), { recursive: true })).filter((name) => name.endsWith(".ts"))) {
    for (const [, name] of (await readFile(here("src/" + file), "utf8")).matchAll(/\benv\.([A-Z][A-Z0-9_]*)\b/g)) names.add(name);
  }
  return [...names].sort();
}

async function waysOfReadingThatTheScanWouldMiss() {
  const missed = [];
  for (const file of (await readdir(here("src"), { recursive: true })).filter((name) => name.endsWith(".ts"))) {
    const source = await readFile(here("src/" + file), "utf8");
    for (const [found] of source.matchAll(/\benv\s*\[|\}\s*=\s*(?:this\.)?env\b|\.\.\.(?:this\.)?env\b/g)) missed.push(`${file}: ${found}`);
  }
  return missed;
}

async function namesTheReadmeLists() {
  const readme = await readFile(here("README.md"), "utf8");
  const section = readme.slice(readme.indexOf("\n## Settings\n"), readme.indexOf("\n## The web page\n"));
  assert.ok(section.length > 100, "the README has a Settings section before The web page");
  return [...section.matchAll(/^\| `([A-Z][A-Z0-9_]*)` \|/gm)].map(([, name]) => name).sort();
}

test("the README lists every setting and binding the inn reads, and nothing it does not", async () => {
  const read = await namesTheCodeReads();
  const listed = await namesTheReadmeLists();
  assert.ok(read.includes("INN_KEY") && read.includes("DIRECTORY"), "the scan of src/ finds what the inn reads");
  assert.deepEqual(listed.filter((name) => !read.includes(name)), [], "listed in the README but read nowhere in src/");
  assert.deepEqual(read.filter((name) => !listed.includes(name)), [], "read in src/ but missing from the README's Settings tables");
  assert.equal(new Set(listed).size, listed.length, "no name is listed twice");
  assert.deepEqual(await waysOfReadingThatTheScanWouldMiss(), [], "a setting is read as env.NAME and no other way (not env[name], not taken apart, not spread), so this scan sees every one");
});
