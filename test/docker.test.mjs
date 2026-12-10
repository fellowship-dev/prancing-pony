import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const fromRepository = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("the container passes on every setting the README lists", () => {
  const readme = fromRepository("README.md");
  const section = readme.slice(readme.indexOf("## Settings"), readme.indexOf("## The web page"));
  const tables = section.split("| Binding |");
  const listed = [...tables[0].matchAll(/^\| `([A-Z_]+)`/gm)].map((row) => row[1]);
  const passedOn = fromRepository("docker/start.sh").match(/^settings="([^"]+)"/m)[1].split(" ");
  assert.ok(listed.length > 10, "the README's Settings table was found");
  assert.deepEqual(listed.filter((name) => !passedOn.includes(name)), [], "a setting in the README that an inn in a container cannot be given");
  assert.deepEqual(passedOn.filter((name) => !listed.includes(name)), [], "passed on by the container but not a setting of the inn");
});
