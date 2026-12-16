import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const fromRepository = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

const NOT_FOR_A_CONTAINER = ["HOME_INVITE_ORIGIN", "HOME_SEAT_LINK_HOLDER", "HOME_STORAGE", "ARTIFACT_ADDRESS"];

test("the container passes on every setting the README lists, but those a container cannot serve", () => {
  const tables = fromRepository("openwiki/handbook/settings.md").split("| Binding |");
  const listed = [...tables[0].matchAll(/^\| `([A-Z_]+)`/gm)].map((row) => row[1]);
  const passedOn = fromRepository("docker/start.sh").match(/^settings="([^"]+)"/m)[1].split(" ");
  assert.ok(listed.length > 10, "the Settings table was found");
  assert.deepEqual(listed.filter((name) => !passedOn.includes(name)), NOT_FOR_A_CONTAINER, "a setting in the README that an inn in a container cannot be given");
  assert.deepEqual(passedOn.filter((name) => !listed.includes(name)), [], "passed on by the container but not a setting of the inn");
});
