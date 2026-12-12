import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const page = read("docs/index.html");
const pageScript = (page.split('<script type="module">')[1] || "").split("</script>")[0];
const MOVED = ["drawInns", "checkInns", "innNews", "INNS_CHECKED_EVERY_MS"];
const MOST_CALLS = 4;
const switcherFiles = () => {
  try { return readdirSync(new URL("../web/src/switcher/", import.meta.url)).map((name) => read("web/src/switcher/" + name)); } catch { return []; }
};

test("the page's HTML holds the rail of inns empty: its badges and its add button are drawn by the Preact view in web/src/switcher", () => {
  assert.match(page, /<nav id="inns" aria-label="Your inns"><\/nav>/, "docs/index.html keeps one empty <nav id=\"inns\"> for the rail to be drawn in");
  const views = switcherFiles().join("\n");
  assert.match(views, /class="inn add"/, "web/src/switcher draws the button that adds an inn");
  assert.match(views, /"Add an inn"/, "the add button keeps its name, Add an inn");
  assert.match(views, /", unread lines"/, "a badge still says when its inn has unread lines");
  assert.match(read("web/src/main.ts"), /mountRail\(/, "web/src/main.ts mounts the rail");
});

test("the page's own script keeps none of the switcher: it neither defines its parts nor touches the rail", () => {
  const defined = MOVED.filter((name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(|(?:^|\\n)\\s*(?:const|let)\\s+${name}\\s*=`).test(pageScript));
  assert.deepEqual(defined, [], "these are in web/src/switcher; the page uses them from there");
  assert.equal(pageScript.includes('$("inns")'), false, "the page's script reaches no element of the rail");
});

test(`the page reaches the switcher through ${MOST_CALLS} named calls or fewer`, () => {
  const exported = [...read("web/src/main.ts").matchAll(/export \{([^}]*)\} from "\.\/switcher\/[^"]+";/g)].flatMap((one) => one[1].split(",").map((name) => name.trim()).filter(Boolean));
  assert.ok(exported.length > 0 && exported.length <= MOST_CALLS, `web/src/main.ts hands the page ${exported.length} of the switcher's calls: ${exported.join(", ")}`);
});
