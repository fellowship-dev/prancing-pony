import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const page = read("docs/index.html");
const pageScript = (page.split('<script type="module">')[1] || "").split("</script>")[0];
const DOOR_IDS = ["gateCard", "invite", "keyFields", "innAddress", "key", "enter", "guest", "gateError", "useKey", "splash", "splashBy", "splashInn", "splashWhere", "splashAbout", "splashRooms", "splashInside", "splashHere", "splashName", "splashNameHelp", "splashNameError", "comeIn", "splashError", "stayBtn", "recognised", "knownInn", "knownAs", "openAs", "joinNew", "stayHere"];
const MOVED = ["gateError", "busy", "comeInAgain", "doorBack", "recognise", "splashed", "splashInside", "lookAtInvitation"];
const viewFiles = () => {
  try { return readdirSync(new URL("../web/src/splash/", import.meta.url)).filter((name) => name.endsWith(".tsx")).map((name) => read("web/src/splash/" + name)); } catch { return []; }
};

test("the page's HTML holds the gate empty: the door's cards are drawn by the Preact views in web/src/splash", () => {
  assert.match(page, /<div id="gate"><\/div>/, "docs/index.html keeps one empty <div id=\"gate\"></div> for the door to be drawn in");
  const inHtml = DOOR_IDS.filter((id) => page.includes(`id="${id}"`));
  assert.deepEqual(inHtml, [], "these of the door's elements are still written in docs/index.html");
  const views = viewFiles().join("\n");
  const drawn = DOOR_IDS.filter((id) => !views.includes(`id="${id}"`));
  assert.deepEqual(drawn, [], "web/src/splash/*.tsx draws every element of the door, under the ids the walk uses");
  assert.match(read("web/src/main.ts"), /mountDoor\(/, "web/src/main.ts mounts the door");
});

test("the page's own script keeps none of the door: it neither defines its parts nor touches its elements", () => {
  const defined = MOVED.filter((name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(|(?:^|\\n)\\s*(?:const|let)\\s+${name}\\s*=`).test(pageScript));
  assert.deepEqual(defined, [], "these are in web/src/splash; the page uses them from there");
  const touched = ["gate", ...DOOR_IDS].filter((id) => pageScript.includes(`$("${id}")`));
  assert.deepEqual(touched, [], "the page's script reaches none of the door's elements; the door's signals in web/src/splash/door.ts say what it shows");
});
