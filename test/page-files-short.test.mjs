import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const MOST_LINES = 300;
const repository = fileURLToPath(new URL("../", import.meta.url));
const pageFiles = () => readdirSync(join(repository, "web"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => relative(repository, join(entry.parentPath, entry.name)));

test("the page's source has a typed entry under web/src", () => {
  assert.ok(pageFiles().includes(join("web", "src", "main.ts")), "web/src/main.ts is where the built page starts");
});

test(`every file under web/ is at most ${MOST_LINES} lines`, () => {
  const long = pageFiles().map((path) => [path, readFileSync(join(repository, path), "utf8").replace(/\n$/, "").split("\n").length]).filter(([, lines]) => lines > MOST_LINES);
  assert.deepEqual(long, [], `split each of these into files of at most ${MOST_LINES} lines:\n${long.map(([path, lines]) => `${path}: ${lines}`).join("\n")}`);
});
