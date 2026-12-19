#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openChrome, servePage } from "./browser.mjs";

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map((pair) => { const [name, ...rest] = pair.trim().split(" "); return [name, rest.join(" ")]; }));
if (!args.before || !args.after || !args.inn || !args.room || !args["key-file"]) {
  console.error("usage: node test/same-look.mjs --before <page file> --after <page file> --inn <inn address> --room <room> --key-file <path>");
  process.exit(2);
}
const innBase = args.inn.replace(/\/+$/, "");
const key = readFileSync(args["key-file"], "utf8").trim();
const innId = JSON.parse((await (await fetch(innBase + "/api/info", { headers: { "user-agent": "prancing-pony-walk/0.1" } })).json()).manifest).inn;
const FIXED_NOW = Date.now();
const FIXED_CLOCK = `(() => { const Real = Date; class Fixed extends Real { constructor(...given) { super(...(given.length ? given : [${FIXED_NOW}])); } static now() { return ${FIXED_NOW}; } } window.Date = Fixed; })()`;
const SIGNED_IN = `localStorage.setItem('pony.key', ${JSON.stringify(key)}); localStorage.setItem('pony.base', ${JSON.stringify(innBase)}); localStorage.setItem('pony.room.' + ${JSON.stringify(innId)}, ${JSON.stringify(args.room)}); localStorage.setItem('pony.name.' + ${JSON.stringify(innId)}, 'walk-look')`;
const LOOK = `(() => {
  const names = [...getComputedStyle(document.documentElement)].filter((name) => !name.startsWith("--"));
  const valuesOf = (style) => names.map((name) => style.getPropertyValue(name));
  const drawn = (style) => style.content !== "none" && style.content !== "normal";
  return { names, elements: [...document.querySelectorAll("html, body, body *")].map((element) => {
    const before = getComputedStyle(element, "::before"), after = getComputedStyle(element, "::after");
    return { what: element.tagName.toLowerCase() + (element.id ? "#" + element.id : "") + [...element.classList].map((name) => "." + name).join(""), self: valuesOf(getComputedStyle(element)), before: drawn(before) ? valuesOf(before) : null, after: drawn(after) ? valuesOf(after) : null };
  }) };
})()`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const open = async (pagePath) => {
  const served = await servePage(pagePath);
  const chrome = await openChrome();
  const run = async (expression) => {
    const result = await chrome.cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error("in page: " + (result.exceptionDetails.exception?.description || result.exceptionDetails.text));
    return result.result.value;
  };
  const until = async (expression, what, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { try { if (await run(expression)) return; } catch {} await sleep(200); }
    throw new Error(`${pagePath}: timed out waiting for ${what}`);
  };
  const settled = async () => {
    let last = -1;
    for (let calm = 0; calm < 3; await sleep(400)) { const count = await run("document.querySelectorAll('*').length"); calm = count === last ? calm + 1 : 0; last = count; }
    await sleep(600);
  };
  await chrome.cdp("Page.enable");
  await chrome.cdp("Runtime.enable");
  await chrome.cdp("Page.addScriptToEvaluateOnNewDocument", { source: FIXED_CLOCK });
  return { name: pagePath, address: served.address, run, until, settled, cdp: chrome.cdp, close: async () => { served.close(); await chrome.close(); } };
};

const STATES = [
  { name: "the door", reach: async (tab) => { await tab.cdp("Page.navigate", { url: tab.address }); await tab.until("document.readyState === 'complete' && document.getElementById('boot').hidden", "the page, done opening any inn it kept"); await tab.run("localStorage.clear()"); await tab.cdp("Page.navigate", { url: tab.address }); await tab.until("document.readyState === 'complete' && !document.getElementById('gate').hidden", "the door"); } },
  { name: "the room", reach: async (tab) => { await tab.run(SIGNED_IN); await tab.cdp("Page.navigate", { url: tab.address }); await tab.until("!document.getElementById('app').hidden && document.querySelectorAll('#log .msg').length > 5", "the room with its lines"); } },
  { name: "the work sheet", reach: async (tab) => { await tab.run("document.getElementById('sheet').hidden && document.getElementById('workBtn').click()"); await tab.until("!document.getElementById('sheet').hidden", "the work sheet"); } },
  { name: "the rooms drawer", phoneOnly: true, reach: async (tab) => { await tab.run("document.getElementById('sheet').hidden || document.getElementById('shade').click()"); await tab.run("document.getElementById('rooms').classList.contains('open') || document.getElementById('roomsBtn').click()"); await tab.until("document.getElementById('rooms').classList.contains('open')", "the rooms drawer"); } },
];
const VIEWS = [
  { name: "desktop light", width: 1280, height: 800, mobile: false, scheme: "light" },
  { name: "desktop dark", width: 1280, height: 800, mobile: false, scheme: "dark" },
  { name: "phone light", width: 390, height: 844, mobile: true, scheme: "light" },
  { name: "phone dark", width: 390, height: 844, mobile: true, scheme: "dark" },
];

const OTHER_ELEMENTS = "the pages hold different elements";
const differences = (was, now) => {
  if (was.names.join() !== now.names.join()) return ["the browser lists different properties"];
  const found = [];
  const shape = (look) => look.elements.map((element) => element.what);
  if (shape(was).join("\n") !== shape(now).join("\n")) {
    const at = shape(was).findIndex((what, index) => what !== shape(now)[index]);
    return [`${OTHER_ELEMENTS}: element ${at} is ${shape(was)[at]} before and ${shape(now)[at]} after (${was.elements.length} and ${now.elements.length} elements)`];
  }
  was.elements.forEach((element, index) => {
    for (const part of ["self", "before", "after"]) {
      const a = element[part], b = now.elements[index][part];
      if (!a && !b) continue;
      if (!a || !b) { found.push(`${element.what} ${part}: drawn ${!!a} before, ${!!b} after`); continue; }
      a.forEach((value, at) => { if (value !== b[at]) found.push(`${element.what}${part === "self" ? "" : "::" + part} ${was.names[at]}: ${value} -> ${b[at]}`); });
    }
  });
  return found;
};

const tabs = [await open(args.before), await open(args.after)];
if (args.evidence) mkdirSync(args.evidence, { recursive: true });
let failed = false;
for (const view of VIEWS) {
  for (const tab of tabs) {
    await tab.cdp("Emulation.setDeviceMetricsOverride", { width: view.width, height: view.height, deviceScaleFactor: 1, mobile: view.mobile });
    await tab.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: view.scheme }] });
  }
  for (const state of STATES.filter((s) => !s.phoneOnly || view.mobile)) {
    let looks = [], found = [];
    for (let tries = 0; tries < 3 && (tries === 0 || found[0]?.startsWith(OTHER_ELEMENTS)); tries++) {
      looks = [];
      for (const tab of tabs) { await state.reach(tab); await tab.settled(); looks.push(await tab.run(LOOK)); }
      found = differences(...looks);
    }
    failed ||= found.length > 0;
    console.log(`${found.length ? "FAIL" : "ok  "} ${view.name}, ${state.name}: ${found.length ? found.length + " differences" : looks[0].elements.length + " elements look the same"}`);
    for (const line of found.slice(0, 30)) console.log("     " + line);
    if (args.evidence) {
      const name = (view.name + " " + state.name).replaceAll(" ", "-");
      for (const [index, tab] of tabs.entries()) {
        const { data } = await tab.cdp("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(args.evidence, name + (index ? "-candidate.png" : "-reference.png")), Buffer.from(data, "base64"));
      }
    }
  }
}
for (const tab of tabs) await tab.close();
process.exitCode = failed ? 1 : 0;
