import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const page = read("docs/index.html");
const pageScript = (page.split('<script type="module">')[1] || "").split("</script>")[0];
const MOVED = ["putInBox", "shapeComposer", "sizeOf", "tileFor", "dropAttached", "showAttached", "attach", "hear", "dropDictation", "suggest", "pick", "grow", "icon", "canRecord"];
const DRAWN_BY_THE_COMPOSER = ["text", "attached", "file", "attach", "cancel", "heard", "mic", "send", "suggest"];
const MOST_CALLS = 7;
const MOST_ANSWERS = 4;
const filesIn = (folder) => {
  try { return readdirSync(new URL("../" + folder, import.meta.url), { recursive: true }).filter((name) => /\.tsx?$/.test(name)).map((name) => [folder + name, read(folder + name)]); } catch { return []; }
};
const composerFiles = () => filesIn("web/src/composer/").map(([, text]) => text);

test("the page's HTML holds the composer and the mention list empty: the box, the tiles, attach, dictation, Cancel, send and the names offered are drawn by the Preact views in web/src/composer", () => {
  assert.match(page, /<form id="composer" data-rows="1"><\/form>/, "docs/index.html keeps #composer, empty, for the composer to be drawn in");
  assert.match(page, /<div id="suggest" hidden role="listbox" aria-label="People to mention"><\/div>/, "docs/index.html keeps #suggest, empty, for the names to be drawn in");
  const views = composerFiles().join("\n");
  for (const words of ['id="text"', 'id="attached"', 'id="file"', 'id="attach"', 'id="cancel"', 'id="heard"', 'id="mic"', 'id="send"', '"Message"', '"Attach a file"', '"Attached files"', '"File to attach"', '"Cancel recording"', '"Dictate a message"', '"Stop and write it down"', "Asking for the microphone…", "Listening", "Writing it down…", '" · uploading"', '"Remove "', '"Not attached: "', '"Not written down: "', '"Nothing was heard."', '"/api/transcribe"', '"/api/files?name="', "requestSubmit()", "MediaRecorder"]) assert.ok(views.includes(words), `web/src/composer draws ${words}`);
  for (const mount of ["mountComposer", "mountSuggest"]) assert.match(read("web/src/main.ts"), new RegExp(mount + "\\("), `web/src/main.ts calls ${mount}`);
});

test("the page's own script keeps none of the composer: it neither defines its parts nor reaches into its elements, and only shows or hides the form", () => {
  const defined = MOVED.filter((name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(|(?:^|\\n)\\s*(?:const|let)\\s+${name}\\s*=`).test(pageScript));
  assert.deepEqual(defined, [], "these are in web/src/composer; the page uses them from there");
  const reached = DRAWN_BY_THE_COMPOSER.filter((id) => new RegExp(`(?:\\$|getElementById)\\(\\s*["'\`]${id}["'\`]|querySelector(?:All)?\\(\\s*["'\`][^"'\`]*#${id}(?![\\w-])`).test(pageScript));
  assert.deepEqual(reached, [], "the page's script reaches none of these; the views in web/src/composer draw them");
  const formUses = [...pageScript.matchAll(/\$\("composer"\)(\.\w+)?/g)].map((one) => one[1] || "");
  assert.deepEqual([...new Set(formUses)], [".hidden"], "the page only shows or hides the composer's form");
  assert.equal(/MediaRecorder|getUserMedia|requestSubmit|\battaching\b|\bhearing\b/.test(pageScript), false, "dictation, the tiles and Enter are the composer's");
});

test(`the page reaches the composer through ${MOST_CALLS} named calls or fewer`, () => {
  const main = read("web/src/main.ts");
  const calls = [...main.matchAll(/export \{([^}]*)\} from "\.\/composer\/[^"]+";/g)].flatMap((one) => one[1].split(",").map((name) => name.trim()).filter(Boolean));
  assert.ok(calls.length > 0, "web/src/main.ts hands the page the composer's calls from web/src/composer");
  assert.ok(calls.length <= MOST_CALLS, `web/src/main.ts hands the page ${calls.length} calls for the composer: ${calls.join(", ")}`);
});

test(`the composer asks the page through ${MOST_ANSWERS} answers or fewer`, () => {
  const asked = (composerFiles().join("\n").match(/export interface OnTheComposer \{\n([\s\S]*?)\n\}/) || [])[1];
  assert.ok(asked !== undefined, "web/src/composer names what it asks the page in the interface OnTheComposer");
  const answers = asked.split("\n").map((one) => one.trim()).filter(Boolean);
  assert.ok(answers.length <= MOST_ANSWERS, `OnTheComposer asks the page ${answers.length} things: ${answers.join(" ")}`);
});

test("a line from the box goes through the page's one send: the composer asks the page to send it and posts no line of its own", () => {
  const asked = (composerFiles().join("\n").match(/export interface OnTheComposer \{\n([\s\S]*?)\n\}/) || [])[1] || "";
  assert.match(asked, /\n?\s*send\(text: string\): Promise<boolean>;/, "OnTheComposer asks the page to send a line");
  const handed = (pageScript.match(/answerInTheComposer\(\{([\s\S]*?)\n\}\);/) || [])[1] || "";
  assert.match(handed, /await say\(text\)/, "the page answers send with its own say");
  assert.equal((pageScript.match(/async function say\(/g) || []).length, 1, "the page keeps its one send");
  assert.equal(composerFiles().some((file) => /\/messages\b/.test(file) || /\bonce\b/.test(file) || /postHere/.test(file)), false, "web/src/composer posts no line of its own");
});

test("an icon is drawn by one Glyph: no other view under web/src draws an svg by hand, and the page's script builds none", () => {
  const drawing = filesIn("web/src/").filter(([path, text]) => path !== "web/src/glyph.tsx" && /\.tsx$/.test(path) && /<svg[\s>]/.test(text)).map(([path]) => path);
  assert.deepEqual(drawing, [], "these draw an svg of their own; draw it with Glyph from web/src/glyph.tsx");
  assert.equal(/createElementNS\(\s*["'`]http:\/\/www\.w3\.org\/2000\/svg/.test(pageScript), false, "the page's script builds no icon");
});
