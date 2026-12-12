import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const page = read("docs/index.html");
const pageScript = (page.split('<script type="module">')[1] || "").split("</script>")[0];
const MOVED = ["paint", "drawChips", "fillBody", "offerEarlier", "showLine", "pillsFor", "fillPills", "fillWho", "whoFor", "find", "openPicker", "closePicker", "react", "hideOrShow", "applyReaction", "loadEarlier", "pinned", "toBottom"];
const REACHED_BY_THE_VIEWS = /\$\("(?:log|picker|pill|earlier)"\)|getElementById\("(?:log|picker|pill)"\)|#log |#picker|#pill|document\.(?:addEventListener\("click",|onclick\s*=)[^\n]*[Pp]icker|\bchipRows\b|\bpickerFor\b|\bmissed\b|\.closest\("\.msg"\)|\blog\.(?:append|prepend|replaceChildren|children|firstChild|lastChild|querySelector|scrollTop|scrollHeight)/;
const MOST_CALLS = 15;
const MOST_ANSWERS = 12;
const SESSION_BEFORE_THE_LINES = ["archived", "archivedHere", "archivedWord", "bridge", "current", "holdRooms", "listRooms", "markRooms", "mentioned", "noteAnswer", "onTheList", "rooms", "showRooms", "unmark", "unread"];
const lineFiles = () => {
  try { return readdirSync(new URL("../web/src/lines/", import.meta.url)).map((name) => read("web/src/lines/" + name)); } catch { return []; }
};

test("the page's HTML holds the log, the reactions picker and the new-lines pill empty: the lines, the notices, Load earlier lines, the picker and the pill are drawn by the Preact views in web/src/lines", () => {
  assert.match(page, /<div id="log" aria-live="polite"><\/div>/, "docs/index.html keeps #log, empty, for the log to be drawn in");
  assert.match(page, /<div id="picker" hidden role="menu" aria-label="React"><\/div>/, "docs/index.html keeps #picker, empty, for the picker to be drawn in");
  assert.match(page, /<button id="pill" hidden><\/button>/, "docs/index.html keeps #pill, empty, for the pill to be drawn in");
  const views = lineFiles().join("\n");
  for (const words of ['"Load earlier lines"', '"Show more"', '"Show less"', '"↩ an earlier line"', '"React to this line"', '"· imported from "', '"hidden by "', '"fold it again"', 'class="reacts"', 'class="choices"', 'class="head-row"', '"React with "', '"Hide this line"', '"Show this line again"', '"Reply to this line"', '"Reaction not saved: "', '"Not hidden: "', '" new ↓"', '"/reactions"', '"/messages?before="']) assert.ok(views.includes(words), `web/src/lines draws ${words}`);
  for (const mount of ["mountLog", "mountPicker", "mountPill"]) assert.match(read("web/src/main.ts"), new RegExp(mount + "\\("), `web/src/main.ts calls ${mount}`);
});

test("the page's own script keeps none of the lines' drawing, the picker or the log's scroll: it neither defines their parts nor reaches into their elements", () => {
  const defined = MOVED.filter((name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(|(?:^|\\n)\\s*(?:const|let)\\s+${name}\\s*=`).test(pageScript));
  assert.deepEqual(defined, [], "these are in web/src/lines; the page uses them from there");
  const reached = pageScript.match(REACHED_BY_THE_VIEWS);
  assert.equal(reached, null, `the page's script reaches into the log's elements: ${reached && reached[0]}`);
  assert.equal(/\bidenticon\(/.test(pageScript), false, "a line's picture is drawn by web/src/lines");
});

test(`the page reaches the lines through ${MOST_CALLS} named calls or fewer`, () => {
  const main = read("web/src/main.ts");
  const handed = (from) => [...main.matchAll(new RegExp(`export \\{([^}]*)\\} from "${from}";`, "g"))].flatMap((one) => one[1].split(",").map((name) => name.trim()).filter(Boolean));
  const views = handed("\\./lines/[^\"]+");
  const added = handed("\\./session\\.ts").filter((name) => !SESSION_BEFORE_THE_LINES.includes(name));
  const calls = [...views, ...added];
  assert.ok(views.length > 0, "web/src/main.ts hands the page the lines' calls from web/src/lines");
  assert.ok(calls.length <= MOST_CALLS, `web/src/main.ts hands the page ${calls.length} calls for the lines, from web/src/lines and new in web/src/session.ts: ${calls.join(", ")}`);
});

test(`the lines ask the page through ${MOST_ANSWERS} answers or fewer`, () => {
  const asked = (lineFiles().join("\n").match(/export interface OnTheLog \{\n([\s\S]*?)\n\}/) || [])[1];
  assert.ok(asked !== undefined, "web/src/lines names what it asks the page in the interface OnTheLog");
  const answers = asked.split("\n").map((one) => one.trim()).filter(Boolean);
  assert.ok(answers.length <= MOST_ANSWERS, `OnTheLog asks the page ${answers.length} things: ${answers.join(" ")}`);
});

test("what a choice says is the line's: the lines build the answer and catch the room up, and ask the page only to say it, through the page's one send", () => {
  const asked = (lineFiles().join("\n").match(/export interface OnTheLog \{\n([\s\S]*?)\n\}/) || [])[1] || "";
  assert.match(asked, /\n\s*say\(text: string\): Promise<boolean>;/, "OnTheLog asks the page to say a line, the page's own send");
  assert.doesNotMatch(asked, /\bchoose\b/, "OnTheLog no longer asks the page to say a choice");
  const handed = (pageScript.match(/answerInTheLog\(\{([\s\S]*?)\n\}\);/) || [])[1] || "";
  assert.match(handed, /\n\s*say,\n/, "the page answers say with its own send, as it is");
  assert.doesNotMatch(handed, /\bchoose\b|catchUp/, "the page's answers to the lines hold no code for a choice");
  assert.equal((pageScript.match(/async function say\(/g) || []).length, 1, "the page keeps its one send");
  assert.equal(lineFiles().some((file) => /\/messages"/.test(file) && /\bonce\b/.test(file)), false, "web/src/lines posts no line of its own");
});
