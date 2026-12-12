import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const page = read("docs/index.html");
const pageScript = (page.split('<script type="module">')[1] || "").split("</script>")[0];
const DRAWN_IN = ["roomList", "archivedList", "dmList", "roomTitle", "roomNote"];
const REACHED_BY_THE_VIEWS = [...DRAWN_IN, "archivedToggle"];
const MOVED = ["roomRow", "drawRooms", "drawDms"];
const MOST_CALLS = 5;
const roomFiles = () => {
  try { return readdirSync(new URL("../web/src/rooms/", import.meta.url)).map((name) => read("web/src/rooms/" + name)); } catch { return []; }
};

test("the page's HTML holds the room lists, the room's title and its note empty: they are drawn by the Preact views in web/src/rooms", () => {
  const filled = DRAWN_IN.filter((id) => !new RegExp(`<(\\w+) [^>]*id="${id}"[^>]*></\\1>`).test(page));
  assert.deepEqual(filled, [], "docs/index.html keeps each of these elements, empty, for a view to be drawn in");
  const views = roomFiles().join("\n");
  for (const words of ['"Looking…"', '"None yet. Tap a name under People to send a message."', '"Archived by "', 'class="pill"', '"📌 "', '"Direct messages"']) assert.ok(views.includes(words), `web/src/rooms draws ${words}`);
  assert.match(read("web/src/main.ts"), /mountRooms\(/, "web/src/main.ts mounts the rooms");
});

test("the page's own script keeps none of the rooms' drawing: it neither defines its parts nor touches their elements", () => {
  const defined = MOVED.filter((name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(|(?:^|\\n)\\s*(?:const|let)\\s+${name}\\s*=`).test(pageScript));
  assert.deepEqual(defined, [], "these are in web/src/rooms; the page uses them from there");
  const touched = REACHED_BY_THE_VIEWS.filter((id) => pageScript.includes(`$("${id}")`));
  assert.deepEqual(touched, [], "the page's script reaches none of these; the views in web/src/rooms draw them");
  assert.equal(/\bhash:\s*\[|\block:\s*\[|\bperson:\s*\[/.test(pageScript), false, "the shapes of a room's glyph are drawn by web/src/rooms");
});

test(`the page reaches the rooms through ${MOST_CALLS} named calls or fewer`, () => {
  const exported = [...read("web/src/main.ts").matchAll(/export \{([^}]*)\} from "\.\/rooms\/[^"]+";/g)].flatMap((one) => one[1].split(",").map((name) => name.trim()).filter(Boolean));
  assert.ok(exported.length > 0 && exported.length <= MOST_CALLS, `web/src/main.ts hands the page ${exported.length} of the rooms' calls: ${exported.join(", ")}`);
});
