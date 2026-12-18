import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const HIDDEN = "#tabs, #youPage, #pushAsk, #roomsBtn .back";

test("switched off, the phone version's style sheet only hides what it would draw: every other rule is under [data-phone]", () => {
  const css = read("web/css/phone.css");
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((found) => found[1].trim()).filter((one) => !one.startsWith("@"));
  assert.ok(selectors.includes(HIDDEN), `web/css/phone.css hides ${HIDDEN} for every page`);
  const loose = selectors.filter((one) => one !== HIDDEN).flatMap((one) => one.split(",").map((part) => part.trim())).filter((part) => !part.startsWith("[data-phone] "));
  assert.deepEqual(loose, [], "these rules of web/css/phone.css apply with the phone version switched off");
});

test("the source keeps the phone version behind its switch (the walk checks the page itself)", () => {
  const phone = read("web/src/phone/phone.tsx");
  assert.match(phone, /import \{ phoneVersion \} from "\.\/switch\.ts";/, "web/src/phone/phone.tsx asks web/src/phone/switch.ts");
  assert.match(phone, /if \(!phoneVersion \|\| !list\) return;/, "mountPhone draws nothing when switched off");
  assert.match(phone, /export const onPhone = \(\) => phoneVersion && /, "onPhone is false when switched off, so the page keeps its drawer");
  assert.match(read("web/src/phone/switch.ts"), /searchParams\.get\(FLAG\)/, "the switch is read from the address");
});
