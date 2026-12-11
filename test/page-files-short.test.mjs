import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pageSourceFiles, repository } from "./page-source.mjs";

const MOST_LINES = 300;

test("the page's source has a typed entry under web/src", () => {
  assert.ok(pageSourceFiles().includes("web/src/main.ts"), "web/src/main.ts is where the built page starts");
});

test(`every file under web/ is at most ${MOST_LINES} lines`, () => {
  const long = pageSourceFiles().map((path) => [path, readFileSync(join(repository, path), "utf8").replace(/\n$/, "").split("\n").length]).filter(([, lines]) => lines > MOST_LINES);
  assert.deepEqual(long, [], `split each of these into files of at most ${MOST_LINES} lines:\n${long.map(([path, lines]) => `${path}: ${lines}`).join("\n")}`);
});
