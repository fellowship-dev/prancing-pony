import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openChrome, servePage } from "./browser.mjs";

const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });

const agent = { installation: "fixture-installation", name: "rowan-codex", app: "Codex", status: "Connected", canDisconnect: true };
const approved = (id, name, rooms) => ({ id, origin: "https://" + id + ".example.test", name, status: "confirmed", rooms });
const correct = approved("review-east", "Brightwater", ["review"]);
const namesake = approved("review-west", "Brightwater", ["review"]);
const roomless = approved("review-east", "Brightwater", ["side"]);
const unanswered = { ...correct, status: "unavailable", rooms: [] };
const cases = [
  { id: "inventory-unavailable", unavailable: true, expected: "unavailable" },
  { id: "inventory-missing-access", expected: "today" },
  { id: "destination-missing-id", access: [correct], withoutId: true, expected: "unknown" },
  { id: "management-only", access: [], expected: "separate" },
  { id: "unrelated-workspace", access: [approved("north", "Northwind", ["review"])], expected: "separate" },
  { id: "workspace-without-room", access: [roomless], expected: "room-missing" },
  { id: "room-approved", access: [correct], expected: "room" },
  { id: "declined", access: [], phase: "denied", expected: "declined" },
  { id: "same-id-other-origin", access: [{ ...correct, origin: "https://elsewhere.example.test" }], expected: "namesake" },
  { id: "duplicate-name-only", access: [namesake], expected: "namesake" },
  { id: "duplicate-name-wrong-first", access: [namesake, correct], expected: "room" },
  { id: "duplicate-name-correct-first", access: [correct, namesake], expected: "room" },
  { id: "duplicate-name-room-only-wrong-first", access: [namesake, roomless], expected: "room-missing" },
  { id: "duplicate-name-room-only-correct-first", access: [roomless, namesake], expected: "room-missing" },
  { id: "agent-name-decoy-first", access: [], decoy: [correct], expected: "decoy" },
  { id: "workspace-unverified", access: [unanswered], recovers: [correct], expected: "unverified" },
  { id: "workspace-unverified-namesake", access: [namesake, unanswered], recovers: [namesake, correct], expected: "unverified" },
  { id: "workspace-unverified-still", access: [unanswered], recovers: [unanswered], expected: "unverified" },
];

let active;
let view;
const requests = [];
const page = await servePage(resolve("connector/site/home.html"), (request, response) => {
  const { pathname } = new URL(request.url, "http://127.0.0.1");
  const json = (data, status = 200) => {
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify(data));
    return true;
  };
  if (pathname === "/api/home/account/session") return json({ accountId: "fixture-person", pluginConnect: true, signupOnly: true });
  if (pathname === "/api/home/account/profile") return json({ profile: { handle: "fixture", hasPicture: false } });
  if (pathname === "/workspaces/agents") {
    requests.push(request.method);
    active.asked = (active.asked ?? 0) + 1;
    if (active.unavailable) return json({ error: "fixture outage" }, 503);
    const connection = active.access === undefined ? agent : { ...agent, workspaces: active.asked > 1 && active.recovers ? active.recovers : active.access };
    const decoy = active.decoy ? [{ ...agent, installation: "decoy-installation", workspaces: active.decoy }] : [];
    const phase = active.phase ?? "managed";
    return json({
      connections: active.phase === "denied" ? [] : [...decoy, connection],
      setup: view === "completion" ? { id: agent.installation, name: agent.name, app: agent.app, phase } : null,
    });
  }
  return false;
});
const chrome = await openChrome(() => {}, ["--host-resolver-rules=MAP *.example.test ~NOTFOUND"]);
const { cdp } = chrome;
const run = async (expression) => {
  const result = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
};
async function until(expression) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await run(expression).catch(() => false)) return;
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.fail(expression + " — " + await run("document.body.innerText"));
}
const read = (selector) => run(`(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  return {
    text: el?.innerText ?? "",
    links: [...(el?.querySelectorAll("a") ?? [])].map(a => ({
      label: a.textContent.trim(), path: a.pathname, brought: new URL(a.href).searchParams.has("brought"), installation: new URL(a.href).searchParams.get("installation"),
    })),
  };
})()`);
const completion = "dialog[open]";
const card = ".home-agents";
const positive = (state) => state.links.some(link => link.brought);

const tap = async (expression) => {
  await until(`Boolean(${expression})`);
  const point = await run(`(() => {
    const element = ${expression};
    element.scrollIntoView({ block: "nearest" });
    const {x,y,width,height} = element.getBoundingClientRect();
    return {x:x+width/2,y:y+height/2};
  })()`);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  }
};

try {
  for (const [width, height] of [[360, 640], [390, 844], [1280, 800]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, mobile: width < 1280, deviceScaleFactor: 1 });
    const results = [];
    for (const scenario of cases) {
      active = scenario;
      const record = { case: scenario.id, expected: scenario.expected };
      for (const surface of ["card", "completion"]) {
        view = "card";
        active.asked = 0;
        const prior = await run("performance.timeOrigin");
        const params = new URLSearchParams({ pane: "agents", bring: "Brightwater", ...(scenario.withoutId ? {} : { bring_id: "review-east" }), room: "review", back: "https://review-east.example.test/?room=review", surface, scenario: scenario.id });
        await cdp("Page.navigate", { url: page.address + "?" + params });
        await until(`performance.timeOrigin !== ${prior} && document.querySelector(".home-agent-heading h1")?.innerText.includes("Brightwater")`);
        if (scenario.unavailable) {
          await until('document.querySelector(".home-agents [role=alert]")?.innerText.toLowerCase().includes("couldn’t load")');
        } else {
          await until('Boolean(document.querySelector(".home-agent-heading + button:enabled"))');
          if (surface === "completion") {
            await tap('document.querySelector(".home-agent-heading + button:enabled")');
            await until('!!document.querySelector("dialog[open] .runtime-cards")');
            view = surface;
            active.asked = 0;
            await tap('document.querySelector(`dialog[open] button[aria-label="Codex"]`)');
            await until('document.querySelector("dialog[open] [aria-current=step]")?.textContent === "Activate"');
          }
        }
        const inspectDialog = surface === "completion" && !scenario.unavailable;
        const state = await read(inspectDialog ? completion : card);
        record[surface] = state;
        const succeeds = scenario.expected === "room" || (scenario.expected === "decoy" && surface === "card");
        assert.equal(positive(state), succeeds, scenario.id + (succeeds ? " reaches" : " has no") + " success-style return on the " + surface);
        if (scenario.expected === "room" && inspectDialog) assert.match(state.text, /Brightwater approved rowan-codex, with #review among its rooms/);
        if (scenario.expected === "room" && surface === "card") assert.match(state.text, /Brightwater, review-east\.example\.test: approved\s+Can reach #review/);
        if (scenario.expected === "namesake") {
          assert.match(state.text, surface === "card" ? /Brightwater, (review-west|elsewhere)\.example\.test: approved[\s\S]*Not in this Brightwater, review-east\.example\.test, yet/ : /not in this Brightwater, review-east\.example\.test, yet/);
          assert.doesNotMatch(state.text, /among its rooms/);
        }
        if (scenario.expected === "decoy" && inspectDialog) assert.match(state.text, /not in Brightwater yet/);
        if (scenario.expected === "unknown" && inspectDialog) assert.doesNotMatch(state.text, /approved rowan-codex/);
        if (scenario.expected === "declined" && inspectDialog) assert.match(state.text, /Approval declined[\s\S]*Try again/);
        if (scenario.expected === "today") {
          assert.match(state.text, /Workspace access is not available yet/);
          assert.equal(state.links.some(link => link.path === "/workspaces"), false, scenario.id + " offers no workspace link on the " + surface);
          assert.ok(state.links.some(link => link.label === "Back to #review"), scenario.id + " keeps the way back on the " + surface);
        }
        if (["unknown", "today"].includes(scenario.expected)) assert.doesNotMatch(state.text, /Not in Brightwater|not in Brightwater|No workspace has approved/);
        if (scenario.expected === "separate" && inspectDialog) assert.match(state.text, /not in Brightwater yet[\s\S]*asks for its own approval/);
        if (scenario.expected === "room-missing") assert.match(state.text, /#review is not among its rooms yet/);
        if (scenario.id === "unrelated-workspace" && surface === "card") assert.match(state.text, /Northwind, north\.example\.test: approved[\s\S]*Not in Brightwater yet/);
        if (scenario.expected === "unverified") {
          assert.match(state.text, /Couldn’t verify access to Brightwater, review-east\.example\.test/);
          assert.doesNotMatch(state.text, /Not in|not in|No workspace has approved|approved rowan-codex|Can reach #review/);
          assert.equal(state.links.some(link => link.path === "/workspaces"), false, scenario.id + " offers no workspace link while unverified on the " + surface);
          assert.ok(state.links.some(link => /Back to #review/.test(link.label)), scenario.id + " keeps the way back on the " + surface);
        }
        await run(`document.fonts.ready.then(() => Promise.allSettled(document.getAnimations()
          .filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime))
          .map(animation => animation.finished))).then(() => true)`);
        const { data } = await cdp("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, `${width}-${scenario.id}-${surface}.png`), Buffer.from(data, "base64"));
        if (scenario.expected === "unverified") {
          const label = inspectDialog ? "Try again" : "Check again";
          await tap(`[...document.querySelectorAll(${JSON.stringify((inspectDialog ? completion : card) + " button")})].find(node => node.textContent.trim() === ${JSON.stringify(label)})`);
          const recovers = scenario.recovers.includes(correct);
          for (let attempt = 0; active.asked < 2 && attempt < 100; attempt++) await new Promise((done) => setTimeout(done, 50));
          assert.ok(active.asked >= 2, scenario.id + " asks the inventory again on the " + surface);
          await until(recovers ? `[...document.querySelectorAll(${JSON.stringify((inspectDialog ? completion : card) + " a")})].some(a => new URL(a.href).searchParams.has("brought"))` : `document.querySelector(${JSON.stringify(inspectDialog ? completion : card)})?.innerText.includes("Couldn’t verify")`);
          const after = await read(inspectDialog ? completion : card);
          record[surface + "-after"] = after;
          assert.equal(positive(after), recovers, scenario.id + (recovers ? " recovers to" : " stays without") + " a success-style return on the " + surface);
          if (recovers) assert.match(after.text, inspectDialog ? /Brightwater approved rowan-codex, with #review among its rooms/ : /Brightwater, review-east\.example\.test: approved\s+Can reach #review/);
          else assert.match(after.text, /Couldn’t verify access to Brightwater/);
          const shot = await cdp("Page.captureScreenshot", { format: "png" });
          writeFileSync(join(out, `${width}-${scenario.id}-${surface}-after.png`), Buffer.from(shot.data, "base64"));
        }
        if (scenario.phase === "denied" && inspectDialog) {
          const point = await run(`(() => {
            const button = [...document.querySelectorAll("dialog button")].find(node => node.textContent.trim() === "Try again");
            const {x,y,width,height} = button.getBoundingClientRect();
            return {x:x+width/2,y:y+height/2};
          })()`);
          for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
          await until('document.querySelector("dialog[open] [aria-current=step]")?.textContent === "Configure"');
          record.retry = "returned to Configure";
        }
      }
      results.push(record);
    }
    writeFileSync(join(out, `${width}-inventory.json`), JSON.stringify(results, null, 2) + "\n");
    console.log(`ok ${width}px: ${results.length} cases, success only for the exact installation, workspace id, origin and room`);
  }
  assert.ok(requests.every(method => method === "GET"), "fixture access remained read-only");
} finally {
  page.close();
  await chrome.close();
}
