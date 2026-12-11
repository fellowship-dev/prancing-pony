import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER, assetsFrom, makeEnv, serverOn, worker } from "./inn.mjs";

const BUILT_PAGE = "<!doctype html><title>the built page</title><script type=\"module\" src=\"app/main.js\"></script>";
const BUILT_SCRIPT = "document.documentElement.dataset.app = \"built\";\n";

function builtSite() {
  const site = mkdtempSync(join(tmpdir(), "pony-site-"));
  mkdirSync(join(site, "app"));
  writeFileSync(join(site, "index.html"), BUILT_PAGE);
  writeFileSync(join(site, "app", "main.js"), BUILT_SCRIPT);
  return site;
}

const browser = { headers: { accept: "text/html,application/xhtml+xml" } };
const get = (env, path, init = browser) => worker.fetch(new Request("https://pony.test" + path, init), env);

test("with the page on, the inn serves the built page and the files beside it from its assets", async () => {
  const env = makeEnv({ ASSETS: assetsFrom(builtSite()) });
  for (const path of ["/", "/join/" + "0".repeat(32)]) {
    const page = await get(env, path);
    assert.equal(page.status, 200, path);
    assert.equal(await page.text(), BUILT_PAGE, `${path} is the built page`);
  }
  const script = await get(env, "/app/main.js", {});
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type"), /javascript/);
  assert.equal(await script.text(), BUILT_SCRIPT);
  assert.equal((await get(env, "/app/missing.js", {})).status, 404);
  assert.equal((await worker.fetch(new Request("https://pony.test/app/main.js", { method: "POST" }), env)).status, 404, "a file of the page is only read");
});

test("with the page off, the inn serves no file of the page and never asks its assets", async () => {
  for (const off of ["false", "0", "off", "no"]) {
    const assets = assetsFrom(builtSite());
    const env = makeEnv({ ASSETS: assets, PAGE: off });
    for (const path of ["/", "/index.html", "/app/main.js", "/sw.js"]) assert.equal((await get(env, path)).status, 404, `PAGE=${off} ${path}`);
    const invitation = await get(env, "/join/" + "0".repeat(32));
    assert.match(invitation.headers.get("content-type"), /^text\/plain/);
    assert.deepEqual(assets.asked, [], `PAGE=${off}: nothing reached the assets`);
  }
});

test("an inn with no assets bound serves no page, as with the page off, and its doors still answer", async () => {
  const env = makeEnv({ ASSETS: undefined });
  for (const path of ["/", "/app/main.js", "/sw.js"]) assert.equal((await get(env, path)).status, 404, path);
  const invitation = await get(env, "/join/" + "0".repeat(32));
  assert.equal(invitation.status, 200);
  assert.match(invitation.headers.get("content-type"), /^text\/plain/);
  assert.equal((await serverOn(env)("GET", "/api/info")).status, 200);
});

test("the raw sign-in template is not among the page's files", async () => {
  const template = readFileSync(new URL("../docs/authorize.html", import.meta.url), "utf8");
  const answered = await get(makeEnv(), "/authorize.html");
  assert.equal(answered.status, 404);
  assert.notEqual(await answered.text(), template);
});

test("the inn's own doors answer as before beside the page's files", async () => {
  for (const page of ["true", "false"]) {
    const assets = assetsFrom(builtSite());
    const env = makeEnv({ ASSETS: assets, PAGE: page });
    const call = serverOn(env);
    assert.equal((await call("GET", "/api/info")).status, 200, `PAGE=${page}`);
    assert.equal((await call("GET", "/api/rooms")).status, 401);
    assert.equal((await call("POST", "/api/rooms", OWNER, { name: "lobby" })).status, 201);
    assert.equal((await call("GET", "/api/rooms", OWNER)).data.rooms.some((room) => room.name === "lobby"), true);
    assert.equal((await call("GET", "/api/nothing-here", OWNER)).status, 404);
    assert.deepEqual(assets.asked, [], "no door of the inn is answered from the assets");
  }
});
