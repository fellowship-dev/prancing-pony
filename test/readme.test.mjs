import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { OWNER, makeServer } from "./inn.mjs";

const fromRepository = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const readme = fromRepository("openwiki/handbook/overview.md");

test("the README counts the inn's Durable Objects and lines as they are", () => {
  const bound = fromRepository("wrangler.jsonc").match(/"class_name"/g).length;
  const inWords = ["none", "one", "two", "three", "four", "five", "six"][bound];
  assert.match(readme, new RegExp(`\\b${inWords} Durable Objects`), `the README promises a reader as many Durable Objects as wrangler.jsonc binds, which is ${bound}`);

  const written = readdirSync(new URL("../src/", import.meta.url), { recursive: true }).filter((name) => name.endsWith(".ts")).reduce((lines, name) => lines + fromRepository("src/" + name).split("\n").length - 1, 0);
  const claimed = Number(readme.match(/About ([\d,]+) lines of JavaScript/)[1].replace(",", ""));
  assert.ok(Math.abs(claimed - written) <= written / 5, `the README says about ${claimed} lines of JavaScript and src/ holds ${written}: someone sizing up the inn before deploying it is told its true size, give or take a fifth`);
});

test("the README names every state a contract can be in", async () => {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const key = (await call("POST", "/api/keys", OWNER, { label: "nob" })).data.key;
  const nob = (await call("POST", "/api/hello", key, { name: "nob" })).data;
  await call("POST", "/api/tags", OWNER, { name: "nob", tag: "moderator" });
  const at = async (path, body = {}) => (await call("POST", "/api/rooms/works/contracts" + path, key, { as: nob.as, ...body })).data;

  const proposed = await at("", { title: "Mend the stable door" });
  const cancelled = await at(`/${proposed.contract}/cancel`);
  const statesTheReadmeLists = fromRepository("openwiki/handbook/reference.md").match(/Its state is\s+([^.]+)\./)[1];
  for (const state of [proposed.state, cancelled.state]) {
    assert.ok(statesTheReadmeLists.includes("`" + state + "`"), `a client written from the README meets the state "${state}", so the README lists it`);
  }
});
