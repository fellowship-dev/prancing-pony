import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const page = read("docs/index.html");
const pageScript = (page.split('<script type="module">')[1] || "").split("</script>")[0];
const MOVED = ["store", "newMark", "hostOf", "pushScopeOf", "innsKept", "keepInns", "upgradeToInns", "carryOver", "innToOpen", "innFromPush", "innAt", "keepInn", "addHere", "keepRedeemed", "newsAt"];

const shelf = new Map();
const fakeStorage = {
  getItem: (name) => (shelf.has(name) ? shelf.get(name) : null),
  setItem: (name, value) => shelf.set(name, String(value)),
  removeItem: (name) => shelf.delete(name),
};
Object.defineProperty(globalThis, "localStorage", { value: fakeStorage, configurable: true, writable: true });
Object.defineProperty(globalThis, "location", { value: new URL("https://inn.test/"), configurable: true, writable: true });
const inns = await import("../web/src/inns.ts");
const kept = () => JSON.parse(shelf.get("pony.inns"));

test("the page's own script takes its inns from the built /app/main.js and defines none of them", () => {
  assert.match(pageScript, /^\s*import \{ [^}]*\binnsKept\b[^}]* \} from "\/app\/main\.js";/);
  const defined = MOVED.filter((name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(|(?:^|\\n)\\s*(?:const|let)\\s+${name}\\s*=`).test(pageScript));
  assert.deepEqual(defined, [], "these are defined in web/src/inns.ts; the page uses them from there");
  assert.equal(/localStorage|"pony\."/.test(pageScript), false, "the page reads and writes no storage of its own");
  assert.match(read("web/src/main.ts"), /export \{[^}]*\binnsKept\b[^}]*\} from "\.\/inns\.ts";/);
});

test("a browser that kept one inn under the older keys moves into the first inn, with its room, read places and name", () => {
  shelf.clear();
  for (const [name, value] of [["key", "k1"], ["base", "https://old.test"], ["room.ed25519:old", "lobby"], ["seen.ed25519:old", '{"lobby":7}'], ["name.ed25519:old", "sam"]]) shelf.set("pony." + name, value);
  inns.upgradeToInns();
  const [first] = kept();
  assert.deepEqual({ ...first, id: typeof first.id }, { id: "string", root: true, older: true, base: "https://old.test", key: "k1", name: "" });
  assert.match(first.id, /^[0-9a-f]{24}$/);
  inns.upgradeToInns();
  assert.equal(kept().length, 1, "upgrading twice keeps one inn");
  inns.innToOpen();
  assert.deepEqual(inns.keptDoor(), { base: "https://old.test", key: "k1" });
  inns.carryOver(first, "ed25519:old");
  assert.deepEqual([inns.roomAt(first.id), inns.seenAt(first.id), inns.nameAt(first.id)], ["lobby", { lobby: 7 }, "sam"]);
  inns.keepInn({ base: "https://old.test", key: "k1" }, first.id, { name: "The Pony", inn: "ed25519:old", nick: "@sam" });
  assert.deepEqual(kept(), [{ id: first.id, root: true, base: "https://old.test", key: "k1", name: "The Pony", inn: "ed25519:old", nick: "@sam" }]);
});

test("adding, choosing and forgetting inns keep the same keys and shapes", () => {
  shelf.clear();
  inns.keepRedeemed({ base: "", key: "a" });
  inns.keepRedeemed({ base: "", key: "a" });
  inns.keepRedeemed({ base: "https://b.test", key: "b" });
  const [a, b] = kept();
  assert.deepEqual([kept().length, a.root, b.root], [2, true, false]);
  assert.equal(inns.pushScopeOf(a), "https://inn.test/");
  assert.equal(inns.pushScopeOf(b), "https://inn.test/inns/" + b.id + "/");
  inns.innToOpen();
  assert.deepEqual(inns.keptDoor(), { base: "", key: "a" });
  inns.innFromPush(inns.pushScopeOf(b));
  assert.deepEqual(inns.keptDoor(), { base: "https://b.test", key: "b" });
  inns.keepSeen(b.id, { lobby: 3 });
  inns.keepRoom(b.id, "lobby");
  assert.deepEqual(inns.forgetKept(b), [a]);
  assert.deepEqual([kept(), shelf.get("pony.seen." + b.id), shelf.get("pony.room." + b.id)], [[a], undefined, undefined]);
  inns.dropDoor();
  assert.equal(inns.keptDoor(), null);
  assert.deepEqual(inns.innAt("https://b.test/join/" + "0".repeat(32)), { base: "https://b.test", code: "0".repeat(32) });
  assert.deepEqual(inns.innAt("inn.test/"), { base: "", code: "" });
});
