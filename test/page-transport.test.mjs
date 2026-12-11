import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const page = read("docs/index.html");
const pageScript = (page.split('<script type="module">')[1] || "").split("</script>")[0];
const MOVED = ["api", "apiAt", "answered", "hand", "meetInn", "fromBase64url", "isOlderInn", "withMe", "reading", "stepOut", "shut", "hangUp", "connect", "readInstead", "readAgainLater", "socketAgain", "listen", "catchUp", "heardWithoutSocket"];

test("the page's own script is a module that takes the inn's transport from the built /app/main.js", () => {
  assert.ok(pageScript, "docs/index.html has an inline <script type=\"module\">");
  assert.match(pageScript, /^\s*import \{ [^}]*\bLink\b[^}]* \} from "\/app\/main\.js";/);
});

test("the page's own script defines none of the transport that moved to web/src", () => {
  const defined = MOVED.filter((name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(|(?:^|\\n)\\s*(?:const|let)\\s+${name}\\s*=`).test(pageScript));
  assert.deepEqual(defined, [], "these are defined in web/src/api.ts and web/src/socket.ts; the page uses them from there");
  assert.equal(/new WebSocket\(|fetch\(base \+ "\/api\/info"\)|"Bearer " \+ one\.key/.test(pageScript), false, "the page opens no socket and builds no request of the transport's own");
});

test("web/src holds the transport the page imports, and main.ts hands it over", () => {
  const api = read("web/src/api.ts"), socket = read("web/src/socket.ts"), main = read("web/src/main.ts");
  for (const name of ["answered", "apiAt", "handAt", "meetInnAt"]) assert.match(api, new RegExp(`export async function ${name}\\b`));
  assert.match(api, /export const fromBase64url\b/);
  assert.match(api, /export const isOlderInn\b/);
  assert.match(socket, /export class Link\b/);
  assert.match(socket, /new WebSocket\(/);
  assert.match(main, /export \{ apiAt, fromBase64url, isOlderInn \} from "\.\/api\.ts";/);
  assert.match(main, /export \{ Link \} from "\.\/socket\.ts";/);
});
