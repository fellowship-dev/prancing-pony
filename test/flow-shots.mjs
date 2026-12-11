#!/usr/bin/env node
// One picture of each state of the first visit (docs/flows/first-visit-invitation.md),
// taken from a real inn, for setting two builds side by side.
//
//   node test/flow-shots.mjs --inn <address> --owner-key <key> --side "main" --commit <sha> --size phone --out <dir>
//   node test/flow-shots.mjs --drawing <repository folder> --side "The drawing" --commit <sha> --out <dir>
//
// The inn must be new: the script opens its rooms and spends its invitations.
// It drives the page by element ids only, so it runs against older builds too.
// <dir>/side.json says which state each picture shows, in flowchad's side format.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openChrome, servePage } from "./browser.mjs";

const { values: args } = parseArgs({ options: Object.fromEntries(["inn", "owner-key", "drawing", "side", "commit", "size", "out"].map((name) => [name, { type: "string" }])) });
if (!args.out || !args.side || !(args.drawing || (args.inn && args["owner-key"]))) { console.error("usage: see the top of test/flow-shots.mjs"); process.exit(2); }
const SIZES = { phone: { width: 390, height: 844, mobile: true }, desktop: { width: 1280, height: 800, mobile: false } };
const sizeName = args.drawing ? "phone" : args.size || "phone", size = SIZES[sizeName];
if (!size) { console.error("--size is phone or desktop"); process.exit(2); }
const STATES = ["join.opening", "join.splash", "join.password", "join.name", "join.name_refused", "join.redeeming", "join.landed", "join.spent", "join.unreachable", "join.address_changed"];

const out = resolve(args.out);
mkdirSync(out, { recursive: true });
const sideFile = join(out, "side.json");
const side = existsSync(sideFile) ? JSON.parse(readFileSync(sideFile, "utf8")) : { name: args.side, commit: args.commit || "", kind: args.drawing ? "drawing" : "build", flow: "join", states: STATES.map((id) => ({ id, shots: {}, notes: {} })) };
const stateOf = (id) => side.states.find((one) => one.id === id);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const dialogs = [];
let meet = () => "go";
const held = [];
const { cdp, close } = await openChrome((message, tell) => {
  if (message.method === "Page.javascriptDialogOpening") { dialogs.push(message.params.message); tell("Page.handleJavaScriptDialog", { accept: false }); }
  if (message.method !== "Fetch.requestPaused") return;
  const { requestId, request } = message.params, what = meet(new URL(request.url).pathname);
  if (what === "hold") held.push(requestId);
  else if (what === "fail") tell("Fetch.failRequest", { requestId, errorReason: "ConnectionRefused" });
  else tell("Fetch.continueRequest", { requestId });
});
const run = async (expression) => {
  const { result, exceptionDetails } = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error("in page: " + (exceptionDetails.exception?.description || exceptionDetails.text));
  return result.value;
};
const until = async (expression, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { try { if (await run(expression)) return; } catch {} }
  throw new Error("timed out waiting for " + what);
};
const shoot = async (id, note) => {
  await run("document.fonts.ready.then(() => true)");
  await sleep(400);
  const { data } = await cdp("Page.captureScreenshot", { format: "png" });
  const file = `${id}-${sizeName}.png`;
  writeFileSync(join(out, file), Buffer.from(data, "base64"));
  stateOf(id).shots[sizeName] = file;
  if (note) stateOf(id).notes[sizeName] = note;
  console.log(`${sizeName} ${id}${note ? " — " + note : ""}`);
};
const noShot = (id, why) => { stateOf(id).notes[sizeName] = why; console.log(`${sizeName} ${id}: no picture — ${why}`); };

await cdp("Page.enable");
await cdp("Runtime.enable");

async function drawing() {
  const served = await servePage(join(args.drawing, "README.md"));
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1100, height: 1000, deviceScaleFactor: 2, mobile: false });
  for (const id of STATES) {
    await cdp("Page.navigate", { url: "about:blank" });
    await cdp("Page.navigate", { url: new URL("docs/flows/mockups/index.html#" + id, served.address).href });
    await until(`document.getElementById("phone")?.dataset.flowState === ${JSON.stringify(id)}`, "the drawing of " + id);
    // The drawing's own frame comes off and it takes the walk's phone size, so the two can be laid over each other.
    await run(`(() => { const still = document.createElement("style"); still.textContent = "* { animation: none !important; transition: none !important; caret-color: transparent !important; } #phone { position: fixed !important; inset: 0 auto auto 0 !important; z-index: 99; max-width: none !important; width: ${size.width}px !important; height: ${size.height}px !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; }"; document.head.append(still); })()`);
    await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: false });
    await shoot(id);
    stateOf(id).notes.desktop = "Drawn for phones only.";
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1100, height: 1000, deviceScaleFactor: 2, mobile: false });
  }
  served.close();
}

async function build() {
  const origin = new URL(args.inn).origin;
  const ask = async (key, path, body) => {
    const answer = await fetch(origin + path, { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await answer.json().catch(() => ({}));
    if (!answer.ok) throw new Error(`${path} answered ${answer.status}: ${JSON.stringify(data)}`);
    return data;
  };
  const owner = args["owner-key"];
  // The people, rooms and words of the drawing (docs/flows/mockups/index.html).
  // #announcements is first by name, which is where a newcomer must not land.
  const max = await ask(owner, "/api/hello", { name: "max" });
  await ask(owner, "/api/display", { as: max.as, display: "Max" });
  for (const name of ["announcements", "lobby"]) await ask(owner, "/api/rooms", { name });
  await ask(owner, "/api/rooms", { name: "with-sam", visibility: "private" });
  const agentKey = (await ask(owner, "/api/keys", { label: "max-claude", rooms: ["with-sam"] })).key;
  const agent = await ask(agentKey, "/api/hello", { name: "max-claude" });
  const say = (key, as, room, body) => ask(key, `/api/rooms/${room}/messages`, { as, body });
  await say(owner, max.as, "announcements", "Release notes go here, one line each.");
  await say(owner, max.as, "lobby", "The lobby: say hello, ask where things are.");
  await say(owner, max.as, "with-sam", "Welcome, Sam. This room is for the two of us and our agents.");
  await say(agentKey, agent.as, "with-sam", "I keep the release notes here. Ask me for last week's.");
  const invitation = async (more = {}) => (await ask(owner, "/api/invites", { uses: 1, minutes: 30, label: "sam", rooms: ["with-sam"], about: "Where Brightwater's team and their agents plan releases and answer support.", ...more })).code;

  await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: size.mobile });
  await cdp("Emulation.setTouchEmulationEnabled", { enabled: size.mobile });
  await cdp("Fetch.enable", { patterns: [{ urlPattern: "*/api/*" }] });
  // Two builds are photographed minutes apart: the clock and anything moving are held still.
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    Date.prototype.toLocaleTimeString = () => "14:05"; Date.prototype.toLocaleDateString = () => "Friday, December 11";
    addEventListener("DOMContentLoaded", () => { const still = document.createElement("style"); still.textContent = "* { animation: none !important; transition: none !important; caret-color: transparent !important; }"; document.head.append(still); });` });

  const visible = (id) => `!!document.getElementById(${JSON.stringify(id)})?.offsetParent`;
  const said = (id) => `document.getElementById(${JSON.stringify(id)}).textContent`;
  const openLink = async (code, before = "") => {
    meet = () => "go"; held.length = 0; dialogs.length = 0;
    await cdp("Page.navigate", { url: origin + "/manifest.webmanifest" });
    await until("document.readyState === 'complete'", "a page of the inn");
    await cdp("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
    if (before) await run(before);
    return () => cdp("Page.navigate", { url: origin + "/join/" + code });
  };
  const splash = () => until(visible("splashName"), "the splash");
  const comeIn = (name) => run(`(() => { document.getElementById("splashName").value = ${JSON.stringify(name)}; document.getElementById("comeIn").click(); })()`);
  // One state that cannot be reached is reported in its place; the others are still taken.
  const states = {
    async "join.opening"() {
      const go = await openLink(await invitation());
      meet = () => "hold";
      await go();
      await until(visible("boot"), "the opening screen");
      await shoot("join.opening");
    },
    async "join.splash"() {
      const go = await openLink(await invitation());
      await go(); await splash();
      await shoot("join.splash");
    },
    async "join.password"() {
      const go = await openLink(await invitation({ password: "seven sparrows" }));
      await go(); await splash();
      await comeIn("sam");
      await until(`${visible("gateError")} || ${said("gateError")}.length > 0`, "the answer to no password");
      if (!dialogs.length) return shoot("join.password");
      noShot("join.password", `No screen: after Come in, the browser's own box asks “${dialogs[0]}”.`);
    },
    async "join.name"() { noShot("join.name", "No screen of its own: the splash asks for the name."); },
    async "join.landed"() {
      const go = await openLink(await invitation());
      await go(); await splash();
      await comeIn("sam");
      await until("!document.getElementById('app').hidden && document.querySelectorAll('#log .msg').length > 0", "a room with its lines");
      await until("document.activeElement?.blur() || true", "");
      await shoot("join.landed");
    },
    async "join.name_refused"() {
      const go = await openLink(await invitation());
      await go(); await splash();
      await comeIn("sam");
      await until(`${said("splashError")}.length > 0`, "the answer to a taken name");
      await shoot("join.name_refused");
    },
    async "join.redeeming"() {
      const go = await openLink(await invitation());
      await go(); await splash();
      // The moment after the inn gave the key and before the room is drawn.
      let redeemed = false;
      meet = (path) => { if (path === "/api/invites/redeem") { redeemed = true; return "go"; } return redeemed ? "hold" : "go"; };
      await comeIn("sam-two");
      for (const end = Date.now() + 15000; !held.length; await sleep(50)) if (Date.now() > end) throw new Error("timed out waiting for the page to open the room");
      await shoot("join.redeeming");
    },
    async "join.spent"() {
      const code = await invitation();
      await ask(owner, "/api/invites/redeem", { code, name: "someone-else" });
      const go = await openLink(code);
      await go();
      await until(`${visible("splashName")} || ${said("gateError")}.length > 0`, "the answer to a spent invitation");
      const asked = await run(visible("splashName"));
      if (asked) { await comeIn(""); await until(`${said("gateError")}.length > 0`, "the answer to a spent invitation"); }
      await shoot("join.spent", asked ? "Said only after the splash and Come in." : "");
    },
    async "join.unreachable"() {
      const go = await openLink(await invitation());
      meet = () => "fail";
      await go();
      await until(`${visible("gateError")} && ${said("gateError")}.length > 0`, "the answer when the inn is silent");
      await shoot("join.unreachable");
    },
    async "join.address_changed"() {
      const go = await openLink(await invitation(), `localStorage.setItem("pony.inn." + location.origin, "inn_another")`);
      await go();
      await until(`${visible("splashName")} || ${said("gateError")}.length > 0`, "the answer to another inn");
      if (!dialogs.length) return shoot("join.address_changed");
      noShot("join.address_changed", `No screen: the browser's own box asks “${dialogs[0]}”.`);
    },
  };
  for (const [id, take] of Object.entries(states)) {
    try { await take(); } catch (error) { process.exitCode = 1; noShot(id, "Not reached: " + error.message); }
  }
}

try { await (args.drawing ? drawing() : build()); }
finally { writeFileSync(sideFile, JSON.stringify(side, null, 2) + "\n"); await close(); }
process.exit();
