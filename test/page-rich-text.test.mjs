import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clicked, find, holder, html, inner, observers } from "./page-dom.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const pageScript = (read("docs/index.html").split('<script type="module">')[1] || "").split("</script>")[0];

const state = { me: { nick: "sam" }, rooms: [{ name: "lobby" }], base: "https://inn.test", key: "k1", current: "lobby", dm: false };
const opened = [], shown = [], notes = [], fetched = [], blobs = [], revoked = [];
let answer = async () => ({ ok: true, status: 200, blob: async () => new Blob(["drawn"]), json: async () => ({}) });
Object.defineProperty(globalThis, "fetch", { value: (...asked) => { fetched.push(asked); return answer(); }, configurable: true, writable: true });
Object.defineProperty(URL, "createObjectURL", { value: (blob) => { blobs.push(blob); return "blob:" + blobs.length; }, configurable: true, writable: true });
Object.defineProperty(URL, "revokeObjectURL", { value: (address) => revoked.push(address), configurable: true, writable: true });

const MOVED = ["el", "hashOf", "colour", "identicon", "keptFile", "forgetKeptFiles", "showKeptPicture", "saveKeptFile", "mentionsMe", "jobNamedIn", "jobAddress", "roomAddress", "plainWords", "rich", "inline", "prose", "pictureType"];
const { LineText } = await import("../web/src/richtext.ts");
const { colour, identicon } = await import("../web/src/identicon.ts");
const drawing = new LineText({
  door: () => ({ base: state.base, key: state.key }),
  me: () => state.me,
  current: () => state.current,
  hasRoom: (name) => state.rooms.some((room) => room.name === name),
  inADm: () => state.dm,
  withMe: (path) => path + "?as=sam",
  openWork: (named) => opened.push(named),
  goToRoom: () => {},
  showLine: (seq) => shown.push(seq),
  note: (text) => notes.push(text),
});

const pictures = observers.at(-1);
const settle = async () => { for (let turn = 0; turn < 20; turn++) await new Promise((done) => setImmediate(done)); };
const drawn = (body) => holder(drawing.rich(body));
const FILE = "0123456789abcdef0123456789abcdef";
const AT_THE_INN = "https://inn.test/files/" + FILE + "/";
const LINK = 'rel="noopener noreferrer nofollow" target="_blank"';
const COPY = '<button onclick type="button">Copy</button>';

const BODIES = [
  ["hello", "<p>hello</p>"],
  ["", ""],
  ["one\ntwo\n\nthree", "<p>one\ntwo</p><p>three</p>"],
  ["- a\n- b\n  more\ntext", "<ul><li>a</li><li>b more</li></ul><p>text</p>"],
  ["1. x\n2) y", "<ol><li>x</li><li>y</li></ol>"],
  ["**bold** and `code`", '<p><strong>bold</strong> and <code class="inline">code</code></p>'],
  ["see\n```js\nlet a = 1 < 2;\n```\nafter", `<p>see\n</p><pre class="code">${COPY}<code>let a = 1 &lt; 2;</code></pre><p>\nafter</p>`],
  ["```not a language\nkept```", `<pre class="code">${COPY}<code>not a language\nkept</code></pre>`],
  ["```\n<script>alert(1)</script>\n```", `<pre class="code">${COPY}<code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>`],
  ["a ```b", "<p>a </p><p>```b</p>"],
  ["<script>alert(1)</script>", "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>"],
  ["javascript:alert(1) [x](javascript:alert(1))", "<p>javascript:alert(1) [x](javascript:alert(1))</p>"],
  ['https://evil.test/"onmouseover="alert(1)', `<p><a href="https://evil.test/%22onmouseover=%22alert(1)" ${LINK}>https://evil.test/"onmouseover="alert(1)</a></p>`],
  ["**<img src=x onerror=alert(1)>**", "<p><strong>&lt;img src=x onerror=alert(1)&gt;</strong></p>"],
  ["**a `b` c**", '<p>**a <code class="inline">b</code> c**</p>'],
  ["`a **b** c`", '<p><code class="inline">a **b** c</code></p>'],
  ["**a **b** c**", "<p><strong>a </strong>b<strong> c</strong></p>"],
  ["@sam hi @bob, @all", '<p><span class="tag me">@sam</span> hi <span class="tag">@bob</span>, <span class="tag me">@all</span></p>'],
  ["@sam: see #lobby and #nowhere.", '<p><span class="tag me">@sam</span>: see <a class="jump" href="?room=lobby" onclick>#lobby</a> and #nowhere.</p>'],
  ["see job #12 and contract abcdef12", '<p>see <a class="jump" href="?room=lobby&amp;job=12" onclick>job #12</a> and <a class="jump" href="?room=lobby&amp;job=abcdef12" onclick>contract abcdef12</a></p>'],
  [AT_THE_INN + "notes.txt", `<p><a href="${AT_THE_INN}notes.txt" onclick ${LINK}>${AT_THE_INN}notes.txt</a></p>`],
  [AT_THE_INN + "shot.png", `<p><a ${LINK}><img alt="shot.png" class="shot"></a></p>`],
  [AT_THE_INN + "x.png?<b>", `<p><a ${LINK}><img alt="x.png" class="shot"></a></p>`],
  ["https://other.test/files/" + FILE + "/shot.png", `<p><a href="https://other.test/files/${FILE}/shot.png" ${LINK}>https://other.test/files/${FILE}/shot.png</a></p>`],
];

test("the page's own script takes line drawing from the built /app/main.js and defines none of it", () => {
  assert.match(pageScript, /^\s*import \{ [^}]*\bLineText\b[^}]* \} from "\/app\/main\.js";/);
  const defined = MOVED.filter((name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(|(?:^|\\n)\\s*(?:const|let)\\s+${name}\\s*=`).test(pageScript));
  assert.deepEqual(defined, [], "these are defined in web/src/dom.ts, identicon.ts, pictures.ts and richtext.ts; the page uses them from there");
  assert.equal(/IntersectionObserver|createObjectURL|split\("```"\)/.test(pageScript), false, "the page draws no picture or rich text of its own");
  assert.match(read("web/src/main.ts"), /export \{ LineText, jobAddress, jobNamedIn \} from "\.\/richtext\.ts";/);
});

test("each body draws as the page drew it, with hostile text kept as text", () => {
  for (const [body, expected] of BODIES) assert.equal(inner(drawn(body)), expected, JSON.stringify(body));
});

test("a line an agent folded with ⏎ reads as broken lines, and code keeps its ⏎", () => {
  assert.equal(inner(drawn("a ⏎ b ⏎ c")), "<p>a\nb\nc</p>");
  assert.equal(inner(drawn("a⏎b ⏎ ⏎ - c ⏎ - d")), "<p>a\nb</p><ul><li>c</li><li>d</li></ul>");
  assert.equal(inner(drawn("fold is ` ⏎ ` here")), '<p>fold is <code class="inline"> ⏎ </code> here</p>');
  assert.equal(inner(drawn("```\nx ⏎ y\n```")), `<pre class="code">${COPY}<code>x ⏎ y</code></pre>`);
});

test("a job link opens that job and a mention of someone else is not yours", () => {
  const jump = find(drawn("see job #12"), "a");
  jump.onclick({ preventDefault() {} });
  assert.deepEqual(opened, [12]);
  for (const [body, mine] of [["@sam hi", true], ["(@SAM)", true], ["@everyone", true], ["sam@x.test", false], ["@samwise", false], ["@sam-ish", false], ["hi", false]]) assert.equal(drawing.mentionsMe(body), mine, body);
  state.me = { nick: "@max" };
  assert.equal(drawing.mentionsMe("@max look"), true);
  assert.equal(inner(drawn("@max")), '<p><span class="tag me">@max</span></p>');
  state.me = null;
  assert.equal(drawing.mentionsMe("@all"), false);
  state.me = { nick: "sam" };
});

test("a line named by its number is a link that shows that line, and nothing else that looks like one is", () => {
  const LINE = (n, words) => `<a class="jump" data-line="${n}" href="?room=lobby" onclick>${words}</a>`;
  assert.equal(inner(drawn("send the three from line 98")), `<p>send the three from ${LINE(98, "line 98")}</p>`);
  assert.equal(inner(drawn("Lines 98 and 99, line 98's and (line 2027).")), `<p>${LINE(98, "Lines 98")} and ${LINE(99, "99")}, ${LINE(98, "line 98")}'s and (${LINE(2027, "line 2027")}).</p>`);
  assert.equal(inner(drawn("line 98, 3 people agreed")), `<p>${LINE(98, "line 98")}, 3 people agreed</p>`);
  assert.equal(inner(drawn("line 98 and 99")), `<p>${LINE(98, "line 98")} and ${LINE(99, "99")}</p>`);
  assert.equal(inner(drawn("line 5, 2026 was")), `<p>${LINE(5, "line 5")}, 2026 was</p>`);
  assert.equal(inner(drawn("line 42 of the room and line 7 in it.")), `<p>${LINE(42, "line 42")} of the room and ${LINE(7, "line 7")} in it.</p>`);
  for (const body of ["error on line 42 of app.rb", "line 42 in src/x.ts", "lines 3 and 4 of lib/a", "lines 3-4 in a.ts", "line 9 in ./start"]) assert.equal(inner(drawn(body)).includes("data-line"), false, body);
  for (const body of ["headline 3", "`line 98`", "#98", "line #98", "lines98", "line 98x", "```\nline 98\n```", "see line 1,234", "lines 2026-12-12", "https://x.com/line 5", "@line 5", "a.line 5"]) assert.equal(inner(drawn(body)).includes("data-line"), false, body);
  let stayed = false;
  shown.length = 0;
  find(drawn("see line 98"), "a").onclick({ preventDefault: () => (stayed = true) });
  assert.equal(stayed, true, "the link itself goes nowhere");
  assert.deepEqual(shown, [98], "pressing it shows line 98 in the room");
});

test("everyone keeps the same picture and colour", () => {
  const SVG = "http://www.w3.org/2000/svg", picture = identicon("sam");
  assert.deepEqual([picture, ...picture.childNodes].map((node) => node.namespaceURI), Array(picture.childNodes.length + 1).fill(SVG));
  assert.equal(colour("sam"), "hsl(356, 45%, 40%)");
  const WHITE = (x, y) => `<rect fill="rgba(255,255,255,.9)" height="1.02" width="1.02" x="${x}" y="${y}"></rect>`;
  assert.equal(html(identicon("sam")), '<svg aria-hidden="true" class="ident" viewBox="0 0 7 7"><rect fill="hsl(356, 45%, 40%)" height="7" width="7"></rect>' + [[2, 2], [4, 2], [3, 2], [2, 4], [4, 4], [3, 4], [1, 5], [5, 5]].map(([x, y]) => WHITE(x, y)).join("") + "</svg>");
  assert.equal(html(identicon("@max")), '<svg aria-hidden="true" class="ident" viewBox="0 0 7 7"><rect fill="hsl(351, 45%, 40%)" height="7" width="7"></rect>' + [[1, 1], [5, 1], [2, 1], [4, 1], [2, 3], [4, 3], [3, 3], [1, 5], [5, 5]].map(([x, y]) => WHITE(x, y)).join("") + "</svg>");
});

test("a picture kept by the inn is fetched with the key once it comes near, then drawn from a blob", async () => {
  assert.deepEqual(pictures.options, { rootMargin: "300px" });
  pictures.watched.clear();
  fetched.length = 0;
  const box = drawn(AT_THE_INN + "a.png");
  assert.deepEqual(fetched, [], "nothing is fetched before the picture comes near");
  pictures.comeIntoView();
  await settle();
  assert.deepEqual(fetched, [[AT_THE_INN + "a.png", { headers: { authorization: "Bearer k1" } }]]);
  assert.equal(blobs.at(-1).type, "image/png");
  const blob = "blob:" + blobs.length;
  assert.equal(inner(box), `<p><a href="${blob}" ${LINK}><img alt="a.png" class="shot" src="${blob}"></a></p>`);
  const again = drawn(AT_THE_INN + "a.png");
  pictures.comeIntoView();
  await settle();
  assert.equal(fetched.length, 1, "the same picture is fetched once");
  assert.equal(find(again, "img").src, blob);
  find(again, "img").onerror();
  assert.equal(inner(again), "<p><span class=\"unshown\">Picture a.png is not shown: this page cannot draw it</span></p>");
  drawn(AT_THE_INN + "unseen.png");
  drawing.forgetKeptFiles();
  await settle();
  assert.deepEqual(revoked, [blob]);
  assert.equal(pictures.watched.size, 0, "pictures from the log just forgotten are no longer watched");
});

test("in a direct message the picture is fetched as you, and a guest sends no key", async () => {
  fetched.length = 0;
  state.dm = true;
  drawn(AT_THE_INN + "b.png");
  pictures.comeIntoView();
  await settle();
  state.dm = false;
  state.key = "";
  drawn(AT_THE_INN + "c.png");
  pictures.comeIntoView();
  await settle();
  state.key = "k1";
  assert.deepEqual(fetched, [[AT_THE_INN + "b.png?as=sam", { headers: { authorization: "Bearer k1" } }], [AT_THE_INN + "c.png", { headers: {} }]]);
});

test("a picture the inn refuses says why, and an older inn that cannot answer is asked by its bare address", async () => {
  answer = async () => ({ ok: false, status: 403, json: async () => ({ error: "This file is not yours to read." }) });
  const refused = drawn(AT_THE_INN + "d.png");
  pictures.comeIntoView();
  await settle();
  assert.equal(inner(refused), '<p><span class="unshown">Picture d.png is not shown: This file is not yours to read.</span></p>');
  answer = async () => ({ ok: false, status: 404, json: async () => { throw new Error("not json"); } });
  const missing = drawn(AT_THE_INN + "e.png");
  pictures.comeIntoView();
  await settle();
  assert.equal(inner(missing), '<p><span class="unshown">Picture e.png is not shown: the inn answered 404</span></p>');
  answer = async () => { throw new TypeError("Failed to fetch"); };
  const older = drawn(AT_THE_INN + "f.png");
  pictures.comeIntoView();
  await settle();
  assert.equal(inner(older), `<p><a href="${AT_THE_INN}f.png" ${LINK}><img alt="f.png" class="shot" src="${AT_THE_INN}f.png"></a></p>`);
  find(older, "img").onerror();
  assert.equal(inner(older), '<p><span class="unshown">Picture f.png is not shown: the inn could not be reached</span></p>');
});

test("a file kept by the inn is saved through the same keyed fetch", async () => {
  answer = async () => ({ ok: true, status: 200, blob: async () => new Blob(["text"]), json: async () => ({}) });
  const press = async (name) => { find(drawn(AT_THE_INN + name), "a").onclick({ preventDefault() {} }); await settle(); return clicked.at(-1); };
  const saved = await press("g.txt");
  assert.deepEqual([saved.download, saved.href, blobs.at(-1).type], ["g.txt", "blob:" + blobs.length, "application/octet-stream"]);
  answer = async () => { throw new TypeError("Failed to fetch"); };
  const fallback = await press("h.txt");
  assert.equal(html(fallback), `<a download="h.txt" href="${AT_THE_INN}h.txt" rel="noopener noreferrer" target="_blank"></a>`);
  answer = async () => ({ ok: false, status: 403, json: async () => ({ error: "No." }) });
  const before = clicked.length;
  await press("i.txt");
  assert.deepEqual([clicked.length, notes.at(-1)], [before, "Not opened: No."]);
});
