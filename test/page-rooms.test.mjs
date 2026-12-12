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
const SESSION_BEFORE_THE_ROOMS = ["archived", "archivedWord", "bridge", "current", "holdRooms", "listRooms", "markRooms", "mentioned", "onTheList", "rooms", "showRooms", "unmark", "unread"];
const COUNTED_WITH_THE_LINES = ["displayOf", "tagsOf"];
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
  const main = read("web/src/main.ts");
  const handed = (from) => [...main.matchAll(new RegExp(`export \\{([^}]*)\\} from "${from}";`, "g"))].flatMap((one) => one[1].split(",").map((name) => name.trim()).filter(Boolean));
  const views = handed("\\./rooms/[^\"]+");
  const added = handed("\\./session\\.ts").filter((name) => !SESSION_BEFORE_THE_ROOMS.includes(name) && !COUNTED_WITH_THE_LINES.includes(name));
  const calls = [...views, ...added];
  assert.ok(views.length > 0, "web/src/main.ts hands the page the rooms' calls from web/src/rooms");
  assert.ok(calls.length <= MOST_CALLS, `web/src/main.ts hands the page ${calls.length} calls for the rooms, from web/src/rooms and new in web/src/session.ts: ${calls.join(", ")}`);
});
