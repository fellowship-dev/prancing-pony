import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mentions } from "../src/push.ts";

const CASES = JSON.parse(readFileSync(new URL("./mention-cases.json", import.meta.url), "utf8"));
const shown = (c) => `${JSON.stringify(c.body)} read by ${c.nick}: ${c.why}`;

test("the inn pushes a line to those the table says it mentions, and to nobody else", () => {
  for (const c of CASES) assert.equal(mentions(c.body, c.nick), c.mention, shown(c));
});

test("the page marks a line as a mention by the same table", () => {
  const page = readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");
  const rule = page.match(/\nfunction mentionsMe\(body\) \{\n[\s\S]*?\n\}\n/);
  assert.ok(rule, "the page still has a mentionsMe(body) to hold to the table");
  for (const c of CASES) {
    const mentionsMe = new Function("me", rule[0] + "return mentionsMe;")({ nick: c.nick });
    assert.equal(mentionsMe(c.body), c.mention, shown(c));
  }
});
