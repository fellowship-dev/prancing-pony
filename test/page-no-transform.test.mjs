import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { makeEnv, worker } from "./inn.mjs";

const docs = new URL("../docs/", import.meta.url);
const PAGE_CACHE_CONTROL = ["public", "max-age=0", "must-revalidate", "no-transform"];
const FILES_LEFT_TO_COMPRESS = ["/app/main.js", "/app/page.css", "/sw.js", "/icon.svg", "/manifest.webmanifest"];

const readOr = (name, otherwise) => { try { return readFileSync(new URL(name, docs), "utf8"); } catch { return otherwise; } };

function rules() {
  const found = [];
  for (const line of readOr("_headers", "").split("\n")) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) { found.push({ pattern: line.trim(), headers: [] }); continue; }
    const at = line.indexOf(":");
    found.at(-1).headers.push([line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]);
  }
  return found;
}

const matcher = (pattern) => new RegExp("^" + pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/:\w+/g, "[^/]+")).join(".*") + "$");

function cacheControlOf(path) {
  const values = rules().filter((rule) => matcher(rule.pattern).test(path)).flatMap((rule) => rule.headers.filter(([name]) => name === "cache-control").map(([, value]) => value));
  return values.join(", ").split(",").map((directive) => directive.trim()).filter(Boolean);
}

const ignored = readOr(".assetsignore", "").split("\n").map((line) => line.trim()).filter(Boolean);
const pagesServed = () => readdirSync(docs).filter((name) => name.endsWith(".html") && !ignored.includes(name)).map((name) => (name === "index.html" ? "/" : "/" + name.slice(0, -".html".length)));

test("every HTML page the inn serves from its assets is no-transform, so Cloudflare injects no analytics beacon into a page that holds the visitor's key", () => {
  const paths = pagesServed();
  assert.ok(paths.includes("/"), "the page itself, which an invitation also reads at /");
  for (const path of paths) assert.deepEqual(cacheControlOf(path).sort(), [...PAGE_CACHE_CONTROL].sort(), `docs/_headers gives ${path} Cache-Control: ${PAGE_CACHE_CONTROL.join(", ")}`);
});

test("the page's scripts, styles and images keep Cloudflare's compression: docs/_headers makes only the HTML no-transform", () => {
  for (const path of FILES_LEFT_TO_COMPRESS) assert.equal(cacheControlOf(path).includes("no-transform"), false, path);
});

test("the inn passes on the Cache-Control its assets give the page, at / and at an invitation, with or without an artifact address", async () => {
  const given = PAGE_CACHE_CONTROL.join(", ");
  const assets = { async fetch() { return new Response("<!doctype html><title>page</title>", { headers: { "content-type": "text/html", "cache-control": given } }); } };
  for (const extra of [{}, { ARTIFACT_ADDRESS: "artifacts.pony.test" }]) {
    const env = makeEnv({ ASSETS: assets, ...extra });
    for (const path of ["/", "/join/" + "0".repeat(32)]) {
      const answered = await worker.fetch(new Request("https://pony.test" + path, { headers: { accept: "text/html" } }), env);
      assert.equal(answered.headers.get("cache-control"), given, `${path} ${JSON.stringify(extra)}`);
    }
  }
});
