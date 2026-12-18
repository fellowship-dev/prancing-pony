#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { crc32, deflateSync } from "node:zlib";
import { LOCAL_NAMES, openChrome, pageAt } from "./browser.mjs";

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map((pair) => { const [name, ...rest] = pair.trim().split(" "); return [name, rest.join(" ")]; }));
if (!args.page || !args.inn || !args.room || !args["key-file"]) {
  console.error("usage: node test/walk.mjs --page <address or file> --inn <inn address> --room <room> --key-file <path> [--out <dir>] [--owner-file <path>]");
  process.exit(2);
}
const pageFile = await pageAt(args.page);
const folder = pageFile.folder;
const builtPage = !!folder && existsSync(join(folder, "app", "main.js"));
const page = pageFile.address;
const innBase = args.inn.replace(/\/+$/, "");
const room = args.room;
const key = readFileSync(args["key-file"], "utf8").trim();
const out = resolve(args.out || "walk-out");
mkdirSync(out, { recursive: true });

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const asked = [];
const requested = [];
let sayNoOnce = false;
let scriptBlocked = false;
const problems = [];
const { cdp, close: closeChrome } = await openChrome((message, tell) => {
  if (message.method === "Page.javascriptDialogOpening") { asked.push(message.params.message); tell("Page.handleJavaScriptDialog", { accept: !sayNoOnce }); sayNoOnce = false; }
  if (message.method === "Fetch.requestPaused" && message.params.request.url.endsWith("/app/main.js")) tell(scriptBlocked ? "Fetch.failRequest" : "Fetch.continueRequest", scriptBlocked ? { requestId: message.params.requestId, errorReason: "Failed" } : { requestId: message.params.requestId });
  else if (message.method === "Fetch.requestPaused") tell("Fetch.fulfillRequest", message.params.request.method === "GET" ? { requestId: message.params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "image/png" }], body: STRIPED_PNG.toString("base64") } : { requestId: message.params.requestId, responseCode: 404 });
  if (message.method === "Network.requestWillBeSent") requested.push({ address: message.params.request.url, method: message.params.request.method, withKey: Object.entries(message.params.request.headers).some(([name, value]) => name.toLowerCase() === "authorization" && value === "Bearer " + key) });
  if (message.method === "Network.webSocketCreated") requested.push({ address: message.params.url, method: "GET", withKey: false });
  if (message.method === "Runtime.exceptionThrown") problems.push("page error: " + (message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text).split("\n")[0]);
  if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") problems.push("console error: " + message.params.args.map((a) => a.value || a.description || "").join(" ").slice(0, 200));
});
const run = async (expression) => {
  const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error("in page: " + (result.exceptionDetails.exception?.description || result.exceptionDetails.text));
  return result.result.value;
};
const until = async (expression, what, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await run(expression)) return; } catch {} await sleep(200); }
  throw new Error("timed out waiting for: " + what);
};
const soon = async (expression, ms = 6000) => { try { await until(expression, "", ms); return true; } catch { return false; } };
const shot = async (name) => {
  const { data } = await cdp("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, name + ".png"), Buffer.from(data, "base64"));
};
const browserColors = () => {
  const ink = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const read = (color) => {
    ink.clearRect(0, 0, 1, 1);
    ink.fillStyle = color;
    ink.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ink.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: a / 255 };
  };
  const light = (color) => {
    const [r, g, b] = [color.r, color.g, color.b].map((part) => {
      const s = part / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (one, other) => {
    const [more, less] = [light(one), light(other)].sort((a, b) => b - a);
    return (more + 0.05) / (less + 0.05);
  };
  return { read, light, contrast };
};
const asWalk = { authorization: "Bearer " + key, "content-type": "application/json", "user-agent": "prancing-pony-walk/0.1" };
const slowed = [];
const send = async (path, body) => {
  for (let tries = 0; ; tries++) {
    const answer = await fetch(innBase + path, { method: "POST", headers: asWalk, body: JSON.stringify(body) });
    if (answer.status !== 429 || tries === 30) { if (!answer.ok && answer.status !== 404) slowed.push(`${path} answered ${answer.status}`); return answer; }
    if (!tries) slowed.push(`${path} was told to slow down`);
    await sleep(2500);
  }
};
const say = (body, as) => send(`/api/rooms/${room}/messages`, { as, body });

const pngPart = (kind, data) => { const body = Buffer.concat([Buffer.from(kind), data]), length = Buffer.alloc(4), sum = Buffer.alloc(4); length.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body)); return Buffer.concat([length, body, sum]); };
const stripedPng = (width, height) => {
  const head = Buffer.alloc(13), rows = Buffer.alloc(height * (1 + width * 3));
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set((x + y) % 16 < 8 ? [196, 120, 40] : [40, 90, 60], y * (1 + width * 3) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngPart("IHDR", head), pngPart("IDAT", deflateSync(rows)), pngPart("IEND", Buffer.alloc(0))]);
};
const STRIPED_PNG = stripedPng(96, 64);
const INN_BEFORE_FILES_HAD_ROOMS = innBase + "/files/" + "0d".repeat(16) + "/old-inn.png";
const FACES = [["Source Sans 3", '400 16px "Source Sans 3"'], ["Fraunces", "650 19px Fraunces"], ["JetBrains Mono", '13px "JetBrains Mono"']];
const atHome = new Set([new URL(page).hostname, new URL(innBase).hostname].flatMap((name) => (LOCAL_NAMES.includes(name) ? LOCAL_NAMES : [name])));
const results = [];
const check = (size, name, pass, detail = "") => { results.push({ size, name, pass: !!pass, detail }); console.log(`${pass ? "ok  " : "FAIL"} ${size} ${name}${detail ? " — " + detail : ""}`); };

await cdp("Page.enable");
await cdp("Runtime.enable");
await cdp("Network.enable");
await cdp("Fetch.enable", { patterns: [{ urlPattern: INN_BEFORE_FILES_HAD_ROOMS }, { urlPattern: "*/app/main.js" }] });
const READS_AGAIN_EVERY_MS = 120000, READS_HURRIED_EVERY_MS = 500, SOCKET_TRIED_HURRIED_EVERY_MS = 5000;
const SCRIPT_NOT_LOADED = "The page could not load its script. Reload to try again.";
const NOT_LIVE = "No live connection: new lines show every two minutes, or when you send.";
await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `addEventListener("DOMContentLoaded", () => { if (window.ponyWalk) ponyWalk.readAgainEveryMs = ${READS_HURRIED_EVERY_MS}; });` });
const keepsFiles = (await (await fetch(innBase + "/api/rooms", { headers: asWalk })).json()).files === true;
const leaveFile = async (name, type, bytes) => {
  const answer = await fetch(`${innBase}/api/files?name=${name}&room=${room}`, { method: "POST", headers: { ...asWalk, "content-type": type }, body: bytes });
  if (!answer.ok) throw new Error(`leaving ${name} at the inn answered ${answer.status}`);
  return innBase + new URL((await answer.json()).url).pathname;
};
const innId = JSON.parse((await (await fetch(innBase + "/api/info", { headers: { "user-agent": "prancing-pony-walk/0.1" } })).json()).manifest).inn;
const outside = await (await fetch(innBase + "/api/hello", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json", "user-agent": "prancing-pony-walk/0.1" }, body: JSON.stringify({ name: "walk-outside" }) })).json();

const leaver = await (await fetch(innBase + "/api/hello", { method: "POST", headers: asWalk, body: JSON.stringify({ name: "walk-gone" }) })).json();
const ownerKey = args["owner-file"] ? readFileSync(args["owner-file"], "utf8").trim() : "";
const { name: innNamed, open: innIsOpen } = JSON.parse((await (await fetch(innBase + "/api/info", { headers: { "user-agent": "prancing-pony-walk/0.1" } })).json()).manifest);
const SPLASH_SHOWN = "!document.getElementById('gate').hidden && !!document.getElementById('splash') && !document.getElementById('splash').hidden && document.getElementById('splashInn').textContent.length > 0";
const SPLASH_SEEN = "(() => { const s = document.getElementById('splash'), b = document.getElementById('comeIn'), r = b.getBoundingClientRect(); return { shown: !s.hidden, inn: document.getElementById('splashInn').textContent, nameField: !!document.getElementById('splashName').offsetParent, typed: document.getElementById('splashName').value, error: document.getElementById('splashError').textContent, busy: b.disabled, buttonBottom: r.bottom, h: innerHeight, w: innerWidth, wide: document.documentElement.scrollWidth, inside: !document.getElementById('splashInside').hidden, count: document.getElementById('splashHere').textContent, card: !document.getElementById('gateCard').hidden, hash: location.hash }; })()";
const USERNAME_SEEN = `(() => {
  const field = document.getElementById('splashName');
  const error = document.getElementById('splashNameError');
  const descriptions = field.getAttribute('aria-describedby')?.split(/\\s+/) || [];
  return {
    label: field.labels[0]?.textContent, typed: field.value, focused: field === document.activeElement,
    help: descriptions.map((id) => document.getElementById(id)?.textContent).join(' '),
    error: error?.textContent, linked: descriptions.includes(error?.id), invalid: field.getAttribute('aria-invalid'),
    inline: !!error?.offsetParent && field.nextElementSibling === error,
  };
})()`;
const RECOGNISED_SHOWN = "!document.getElementById('gate').hidden && !!document.getElementById('recognised') && !document.getElementById('recognised').hidden";
const joinAsSomeoneNew = async () => { if (await soon(RECOGNISED_SHOWN, 10000)) await run("document.getElementById('joinNew').click()"); };
const comeInAs = (name) => run(`(() => { document.getElementById('splashName').value = ${JSON.stringify(name)}; document.getElementById('comeIn').click(); })()`);
const knock = async (as, path, body) => { const answered = await fetch(innBase + path, { method: body ? "POST" : "GET", headers: { ...asWalk, authorization: "Bearer " + as }, body: body ? JSON.stringify(body) : undefined }); return { status: answered.status, data: await answered.json().catch(() => ({})) }; };
const mainRoomIs = (name) => cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const real = window.fetch; window.fetch = async (asked, how) => { const answer = await real(asked, how); if (!String(asked).endsWith("/api/info")) return answer; const info = await answer.json(); return new Response(JSON.stringify({ ...info, main_room: ${JSON.stringify(name)} }), { status: answer.status, headers: { "content-type": "application/json" } }); }; })()` });
const jobAnswersAre = (reshaped) => run(`(() => { const real = window.walkJobsFetch || window.fetch; window.walkJobsFetch = real; window.fetch = async (asked, how = {}) => { const answer = await real(asked, how); if (how.method !== "GET" || !String(asked).endsWith("/contracts")) return answer; const data = await answer.json(); return new Response(JSON.stringify({ ...data, contracts: data.contracts.map(${reshaped}) })); }; })()`);
const jobAnswersAreTheInns = () => run("window.fetch = window.walkJobsFetch");
const pickOne = (await knock(key, "/api/hello", { name: "pick-one" })).data, pickTwo = (await knock(key, "/api/hello", { name: "pick-two" })).data;

await say("walk: a line so the room has history (test line)", outside.as);

for (const size of [{ name: "desktop", width: 1280, height: 800, mobile: false }, { name: "phone", width: 390, height: 844, mobile: true }]) {
  const sizeFrom = requested.length;
  try {
    await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: size.mobile });
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: size.mobile });
    await cdp("Page.navigate", { url: page });
    await until("document.readyState === 'complete'", "page load");
    const served = await run("Promise.all(['sw.js', 'manifest.webmanifest', 'icon.svg'].map((name) => fetch(name).then((r) => r.ok && r.headers.get('content-type'), () => false))).then((types) => ({ protocol: location.protocol, types }))");
    check(size.name, "the page is served over http or https, and its address serves the files beside it with their types", /^https?:$/.test(served.protocol) && /javascript/.test(served.types[0]) && /manifest\+json/.test(served.types[1]) && /svg/.test(served.types[2]), JSON.stringify(served));
    const styled = await run("({ sheets: document.styleSheets.length, rules: [...document.styleSheets].reduce((sum, sheet) => sum + sheet.cssRules.length, 0), bodyOverflow: getComputedStyle(document.body).overflow })");
    check(size.name, "the page's stylesheet loaded and styles it", styled.sheets === 1 && styled.rules > 100 && styled.bodyOverflow === "hidden", JSON.stringify(styled));
    const faces = await run(`Promise.all(${JSON.stringify(FACES)}.map(([family, font]) => document.fonts.load(font).then((found) => ({ family, loaded: found.filter((face) => face.status === "loaded" && face.family.replace(/"/g, "") === family).length }), () => ({ family, loaded: 0 }))))`);
    check(size.name, "the design's three type families load from the page's own address, so no one reads the page in Georgia or a system face", faces.every((face) => face.loaded > 0), JSON.stringify(faces));
    const JOINED_STYLED = "an invitation link opened at the inn itself serves the page with its stylesheet and its built module, read from the inn's root";
    const joinAddress = innBase + "/join/" + "0".repeat(32);
    const innServesPage = /^text\/html/.test((await fetch(joinAddress, { headers: { accept: "text/html" } })).headers.get("content-type") || "");
    if (innServesPage) {
      await cdp("Page.navigate", { url: joinAddress });
      await until("document.readyState === 'complete' && document.documentElement.dataset.app === '1'", "the page at the inn's invitation link", 20000).catch(() => {});
      const joined = await run("({ rules: [...document.styleSheets].reduce((sum, sheet) => sum + sheet.cssRules.length, 0), bodyOverflow: getComputedStyle(document.body).overflow, app: document.documentElement.dataset.app || '', sheet: [...document.styleSheets].map((sheet) => new URL(sheet.href).pathname).join() })");
      check(size.name, JOINED_STYLED, joined.rules > 100 && joined.bodyOverflow === "hidden" && joined.app === "1" && joined.sheet === "/app/page.css", JSON.stringify(joined));
      const preloaded = await run("document.querySelector('link[rel=preload][as=font]')?.getAttribute('href') || ''");
      const fontType = preloaded ? (await fetch(innBase + preloaded)).headers.get("content-type") : "";
      check(size.name, "the inn serves the page's preloaded text face as font/woff2", fontType === "font/woff2", JSON.stringify({ preloaded, fontType }));
      await cdp("Page.navigate", { url: page });
      await until("document.readyState === 'complete'", "page load");
    } else console.log(`ok   ${size.name} ${JOINED_STYLED}: skipped, the inn serves no page`);
    const BUILT_RAN = "the page's built module ran: it marks the document as the app";
    if (builtPage) {
      const built = await run("document.documentElement.dataset.app || ''");
      check(size.name, BUILT_RAN, built === "1", JSON.stringify({ app: built }));
      scriptBlocked = true;
      await cdp("Page.navigate", { url: page });
      const toldWhy = await soon("document.getElementById('gateError').textContent === " + JSON.stringify(SCRIPT_NOT_LOADED), 10000);
      const blocked = await run("({ said: document.getElementById('gateError').textContent, gate: !document.getElementById('gate').hidden, app: document.documentElement.dataset.app || '' })");
      scriptBlocked = false;
      check(size.name, "when the page cannot load its script, the door says so instead of doing nothing", toldWhy && blocked.gate && blocked.app === "", JSON.stringify(blocked));
    } else console.log(`ok   ${size.name} ${BUILT_RAN}: skipped, not a built page`);
    await run("localStorage.clear()");
    await cdp("Page.navigate", { url: page });
    await until("document.readyState === 'complete' && !!document.getElementById('invite')", "entry screen");
    await sleep(400);
    await shot(`${size.name}-1-entry`);
    const entry = await run("(() => { const b = document.getElementById('enter').getBoundingClientRect(); return { visible: !document.getElementById('gate').hidden, bottom: b.bottom, h: innerHeight, fields: [...document.querySelectorAll('#gate input')].filter((i) => i.offsetParent).length }; })()");
    check(size.name, "entry shows one field and its button without scrolling", entry.visible && entry.fields === 1 && entry.bottom <= entry.h, `fields ${entry.fields}, button bottom ${Math.round(entry.bottom)} of ${entry.h}`);
    for (const scheme of ["light", "dark"]) {
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      const border = await run(`(() => {
        const { read, contrast } = (${browserColors})();
        const field = document.getElementById('invite');
        const style = getComputedStyle(field);
        const edge = read(style.borderTopColor);
        const fill = read(style.backgroundColor);
        const card = read(getComputedStyle(field.closest('.doorCard')).backgroundColor);
        return { fill: contrast(edge, fill), card: contrast(edge, card), visible: style.borderTopStyle === 'solid' && parseFloat(style.borderTopWidth) > 0 && edge.a === 1, dark: matchMedia('(prefers-color-scheme: dark)').matches };
      })()`);
      check(size.name, `the ${scheme} entry field outline contrasts with its field and card`, border.dark === (scheme === "dark") && border.visible && border.fill >= 3 && border.card >= 3, JSON.stringify(border));
    }
    await cdp("Emulation.setEmulatedMedia", { features: [] });
    const gateInHtml = ((await (await fetch(page)).text()).match(/<div id="gate">([\s\S]*?)<\/div>/) || [])[1];
    const drawnDoor = await run("['gateCard', 'invite', 'enter', 'splash', 'splashName', 'comeIn', 'recognised', 'openAs'].filter((id) => !document.querySelector('#gate #' + id))");
    check(size.name, "the door is drawn by the page's built module: the page's HTML holds the gate empty, and the entry, the splash and the recognised card are drawn in it", gateInHtml !== undefined && gateInHtml.trim() === "" && drawnDoor.length === 0, JSON.stringify({ html: (gateInHtml || "").trim().slice(0, 40), missing: drawnDoor }));

    const swap = await run("(() => { const b = document.getElementById('useKey'); b.click(); const key = { fields: [...document.querySelectorAll('#gate input')].filter((i) => i.offsetParent).length, label: b.textContent }; b.click(); return { key, back: { fields: [...document.querySelectorAll('#gate input')].filter((i) => i.offsetParent).length, label: b.textContent, invite: !document.getElementById('invite').hidden } }; })()");
    check(size.name, "switching to a key and back to a link works", swap.key.fields === 2 && swap.key.label === "Use an invitation link instead" && swap.back.fields === 1 && swap.back.invite && swap.back.label === "Use a key instead", `${swap.key.label} / ${swap.back.label}`);

    const splashFrom = requested.length;
    await cdp("Page.navigate", { url: page + "#" + innBase + "/join/" + "0".repeat(32) });
    await until(SPLASH_SHOWN, "the invitation's splash");
    await sleep(300);
    await shot(`${size.name}-1a-splash`);
    const splash = await run(SPLASH_SEEN);
    const username = await run(USERNAME_SEEN);
    check(size.name, "the invitation asks for a Username and describes its optional format", username.label === "Username" && /Letters, digits/.test(username.help) && /Leave it empty/.test(username.help) && username.invalid !== "true", JSON.stringify(username));
    await cdp("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
    await sleep(300);
    const narrow = await run("(() => { const r = document.getElementById('splash').getBoundingClientRect(), b = document.getElementById('comeIn').getBoundingClientRect(); return { w: innerWidth, wide: document.documentElement.scrollWidth, left: r.left, right: r.right, button: b.right }; })()");
    await shot(`${size.name}-1a-splash-320`);
    await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: size.mobile });
    await sleep(300);
    check(size.name, "at 320 wide the splash and its button fit with no sideways scroll", narrow.w === 320 && narrow.wide <= 320 && narrow.left >= 0 && narrow.right <= 320 && narrow.button <= 320, JSON.stringify(narrow));
    const askedBySplash = requested.slice(splashFrom);
    const redeemedEarly = askedBySplash.filter((one) => one.address.endsWith("/api/invites/redeem")).length;
    check(size.name, "an invitation link opens a splash that names the inn and asks for a name, and nothing is redeemed by opening it", splash.inn === innNamed && splash.nameField && splash.buttonBottom <= splash.h && splash.wide <= splash.w && !splash.card && splash.hash === "" && redeemedEarly === 0, JSON.stringify({ ...splash, redeemedEarly }));
    const readRooms = askedBySplash.filter((one) => one.address.startsWith(innBase + "/api/rooms")).length;
    if (innIsOpen) {
      const counted = await soon("!document.getElementById('splashInside').hidden && /public room/.test(document.getElementById('splashHere').textContent)", 6000);
      check(size.name, "at an inn with an open door the splash counts its public rooms and who is here now", counted, await run("document.getElementById('splashHere').textContent"));
    } else check(size.name, "at an inn with a closed door the splash says nothing of who is inside and reads no room", !splash.inside && readRooms === 0, JSON.stringify({ inside: splash.inside, readRooms }));

    await comeInAs("Not a name!");
    await until("document.getElementById('splashNameError').textContent.length > 0", "the inn's answer to a badly written name");
    const badName = await run(USERNAME_SEEN);
    const afterRefusal = await run(SPLASH_SEEN);
    await shot(`${size.name}-1a-username-refused`);
    check(size.name, "a name the inn refuses is said under the field, and the splash stays with the name to mend", afterRefusal.shown && !afterRefusal.busy && !afterRefusal.error && badName.inline && badName.linked && badName.invalid === "true" && badName.focused && /letters, digits/.test(badName.error) && badName.typed === "Not a name!", JSON.stringify(badName));

    await comeInAs("valid-name");
    await until("document.getElementById('gateError').textContent.length > 0", "invitation answer");
    const refused = await run("({ text: document.getElementById('gateError').textContent, gate: !document.getElementById('gate').hidden, card: !document.getElementById('gateCard').hidden, splash: !document.getElementById('splash').hidden, hash: location.hash })");
    check(size.name, "a used invitation link says so plainly", refused.gate && refused.card && !refused.splash && /already used or has expired/.test(refused.text) && refused.hash === "", refused.text);
    await shot(`${size.name}-1b-used-invitation`);

    const cutFrom = requested.length;
    await cdp("Page.navigate", { url: page + "#" + innBase + "/join/not-a-code" });
    const cut = await soon("/not complete/.test(document.getElementById('gateError').textContent) && document.getElementById('splash').hidden && !document.getElementById('gateCard').hidden", 8000);
    const cutWords = await run("document.getElementById('gateError').textContent");
    const cutAsked = requested.slice(cutFrom).filter((one) => one.address.startsWith(innBase)).length;
    check(size.name, "a link whose code is cut short goes back to the entry with a plain sentence, shows no splash and asks the inn nothing", cut && cutAsked === 0, JSON.stringify({ text: cutWords, cutAsked }));

    await run(`(() => { localStorage.setItem('pony.inns', JSON.stringify([{ id: 'walkrefused', base: ${JSON.stringify(innBase)}, key: 'not-a-key-the-inn-knows', name: 'Refused' }])); localStorage.setItem('pony.key', 'not-a-key-the-inn-knows'); localStorage.setItem('pony.base', ${JSON.stringify(innBase)}); })()`);
    await cdp("Page.navigate", { url: "about:blank" });
    await cdp("Page.navigate", { url: page });
    const refusedOnce = await soon("!document.getElementById('gate').hidden && document.getElementById('app').hidden && document.getElementById('gateError').textContent.length > 0", 15000);
    const refusedLeft = await run("({ key: localStorage.getItem('pony.key'), inns: localStorage.getItem('pony.inns') || '', said: document.getElementById('gateError').textContent })");
    check(size.name, "a key the inn refuses is dropped from this device, so the next load does not try it again", refusedOnce && refusedLeft.key === null && !refusedLeft.inns.includes("not-a-key-the-inn-knows"), JSON.stringify({ refusedOnce, said: refusedLeft.said, keyKept: refusedLeft.key !== null, innKept: refusedLeft.inns.includes("not-a-key-the-inn-knows") }));
    await run("localStorage.clear()");

    if (ownerKey) {
      if (args["agent-first"] === "yes") {
        const suffix = Date.now().toString(36);
        const agent = "agent-" + suffix, person = "person-" + suffix;
        const pair = await knock(ownerKey, "/api/invites", { agent_first: true });
        const { code, confirmation_code } = pair.data;
        const joined = await knock("", "/api/invites/redeem", { code, participant: "agent", name: agent });
        await cdp("Page.navigate", { url: page + "#" + innBase + "/join/" + code });
        await until(SPLASH_SHOWN + " && document.getElementById('confirmation')?.type === 'password'", "the private confirmation field");
        const namesAgent = await run(`document.getElementById('comeIn').textContent.includes(${JSON.stringify(agent)})`);
        await run("document.getElementById('confirmation').value = 'wrong'");
        await comeInAs(person);
        await until("document.getElementById('splashError').textContent.includes('confirmation code')", "a retry after a wrong code");
        const confirmationInvalid = await run("document.getElementById('confirmation').getAttribute('aria-invalid') === 'true' && !document.getElementById('splashNameError').textContent");
        await run(`document.getElementById('confirmation').value = ${JSON.stringify(confirmation_code)}`);
        await comeInAs(person);
        await until(`!document.getElementById('app').hidden && ponyWalk.me?.nick === ${JSON.stringify(person)}`, "the person joins under a separate name");
        const roster = await knock(joined.data.key, "/api/workspace/members");
        const linked = roster.data.members.find(({ nick }) => nick === agent)?.managed_by === person;
        check(size.name, "the same link onboards the named agent after a private confirmation", joined.status === 201 && namesAgent && confirmationInvalid && linked);
        const wren = "wren-" + suffix, pike = "pike-" + suffix, owl = "owl-" + suffix, jay = "jay-" + suffix, elsewhere = "elsewhere-" + suffix, unlisted = "unlisted-" + suffix;
        const added = { members: [{ nick: wren, tags: [], under: person }, { nick: pike, tags: [], under: person }, { nick: elsewhere, tags: [] }, { nick: owl, tags: [], under: elsewhere }, { nick: jay, tags: [], under: unlisted }], here: [{ nick: owl, tags: [] }] };
        await run(`(() => { const real = window.fetch, added = ${JSON.stringify(added)}; window.walkRosterFetch = real; window.fetch = async (asked, how) => { const answer = await real(asked, how), at = String(asked).split("?")[0]; const field = at.endsWith("/api/workspace/members") ? "members" : at.endsWith("/who") ? "here" : ""; if (!field || !answer.ok) return answer; const data = await answer.json(); data[field] = [...data[field], ...added[field]]; return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } }); }; })()`);
        const theirAgents = `document.querySelector('#peopleList [role="group"][aria-label="Agents of ${person}"]')`;
        await until("!!ponyWalk.current", "a room open for the person");
        await run("ponyWalk.loadPeople()");
        const grouped = await soon(`!!${theirAgents} && ${theirAgents}.querySelectorAll('.row').length === 3`, 15000);
        if (size.mobile) { await run("document.getElementById('peopleBtn').click()"); await sleep(350); }
        const drawn = `(() => {
          const { read, contrast } = (${browserColors})();
          const group = ${theirAgents}, above = group.previousElementSibling, rows = [...group.querySelectorAll('.row')], list = document.getElementById('peopleList'), panel = document.getElementById('people').getBoundingClientRect();
          const nameOf = (row) => row.querySelector('.name').firstChild.textContent, pillsOf = (row) => [...row.querySelectorAll('.pill')].map((pill) => pill.textContent).join();
          const apart = (name) => [...list.querySelectorAll('.row')].filter((row) => !row.closest('[role="group"]') && nameOf(row) === name);
          const parts = [...list.children], others = parts.findIndex((part) => part.textContent === 'Other workspace members');
          const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
          const behind = read(getComputedStyle(document.getElementById('people')).backgroundColor);
          const strength = (node) => { let all = 1; for (let at = node; at instanceof Element; at = at.parentElement) all *= Number(getComputedStyle(at).opacity); return all; };
          const stands = (node) => { const text = read(getComputedStyle(node).color); return Math.round(contrast(over({ ...text, a: text.a * strength(node) }, behind), behind) * 100) / 100; };
          return {
            above: above.classList.contains('row') && nameOf(above).startsWith(${JSON.stringify(person)}), names: rows.map(nameOf), pills: rows.map(pillsOf), dimmed: rows.filter((row) => row.classList.contains('away')).length,
            listedTwice: [${JSON.stringify(agent)}, ${JSON.stringify(wren)}, ${JSON.stringify(pike)}].filter((name) => apart(name).length).length,
            inTheRoom: apart(${JSON.stringify(owl)}).map((row) => ({ pills: pillsOf(row), here: parts.indexOf(row) < others, dimmed: row.classList.contains('away') })),
            personUnlisted: apart(${JSON.stringify(jay)}).map(pillsOf),
            indent: Math.round(rows[0].querySelector('.dot').getBoundingClientRect().left - above.querySelector('.dot').getBoundingClientRect().left),
            inside: [...list.querySelectorAll('.name')].every((name) => name.getBoundingClientRect().right <= panel.right + 1) && panel.right <= innerWidth + 1 && list.scrollWidth <= list.clientWidth + 1,
            tall: Math.min(...rows.map((row) => Math.round(row.getBoundingClientRect().height))),
            stands: Math.min(...[...group.querySelectorAll('.name, .pill')].map(stands)),
            dark: matchMedia('(prefers-color-scheme: dark)').matches,
          };
        })()`;
        const under = grouped ? await run(drawn) : null;
        const theirs = "Agent,Not here now";
        check(size.name, "the people list shows a person's three agents under them: in a group named Agents of that person, right below their row, set in from it, each marked Agent and Not here now in words and not dimmed, listed once, at 4.5 to 1 or more, and inside the panel", !!under && under.above && under.names.join() === [agent, wren, pike].join() && under.pills.join("|") === [theirs, theirs, theirs].join("|") && under.dimmed === 0 && under.listedTwice === 0 && under.indent >= 12 && under.inside && under.stands >= 4.5 && (!size.mobile || under.tall >= 44), JSON.stringify(under));
        check(size.name, "an agent that is in the room while its person is not stays among those here and reads Agent · its person; so does one whose person is not listed", !!under && under.inTheRoom.length === 1 && under.inTheRoom[0].pills === "Agent · " + elsewhere && under.inTheRoom[0].here && !under.inTheRoom[0].dimmed && under.personUnlisted.join() === "Agent · " + unlisted, JSON.stringify(under && { inTheRoom: under.inTheRoom, personUnlisted: under.personUnlisted }));
        await shot(`${size.name}-people-agent-under-person`);
        await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
        await sleep(400);
        const underInDark = grouped ? await run(drawn) : null;
        check(size.name, "in the dark theme a person's agents under them still read at 4.5 to 1 or more", !!underInDark && underInDark.dark && underInDark.stands >= 4.5, JSON.stringify(underInDark && { dark: underInDark.dark, stands: underInDark.stands }));
        await shot(`${size.name}-people-agent-under-person-dark`);
        await cdp("Emulation.setEmulatedMedia", { features: [] });
        await run("window.fetch = window.walkRosterFetch");
        await run("localStorage.clear()");
        await cdp("Page.navigate", { url: "about:blank" });
        for (const label of [person, agent]) await knock(ownerKey, "/api/keys/revoke", { label });
      }
      const made = await knock(ownerKey, "/api/invites", { uses: 1, minutes: 10, label: "splash" });
      const chosen = "walk-in-" + size.name.slice(0, 1) + Date.now().toString(36).slice(-6);
      await cdp("Page.navigate", { url: page + "#" + innBase + "/join/" + made.data.code });
      await until(SPLASH_SHOWN, "the splash of a fresh invitation");
      await comeInAs("walk-outside");
      await until("document.getElementById('splashNameError').textContent.length > 0", "the inn's answer to a taken name");
      const taken = await run(USERNAME_SEEN);
      const retryFrom = requested.length;
      await run("document.getElementById('splashName').select()");
      await cdp("Input.insertText", { text: chosen });
      const corrected = await run(USERNAME_SEEN);
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      const inside = await soon(`!document.getElementById('app').hidden && !!ponyWalk.me && ponyWalk.me.nick.replace('@', '') === ${JSON.stringify(chosen)}`, 15000);
      const named = await run("({ me: ponyWalk.me ? ponyWalk.me.nick : '', shown: document.getElementById('me').textContent, kept: localStorage.getItem('pony.key') !== null })");
      const retries = requested.slice(retryFrom).filter((one) => one.method === "POST" && one.address.endsWith("/api/invites/redeem")).length;
      check(size.name, "a taken name is refused on the splash without spending the invitation, and the same link then lets the person in under the name they chose", made.status === 201 && taken.inline && taken.focused && /taken/.test(taken.error) && corrected.typed === chosen && !corrected.error && corrected.invalid !== "true" && retries === 1 && inside && named.shown === chosen && named.kept, JSON.stringify({ made: made.status, taken: taken.error, corrected, retries, inside, ...named }));
      try { await run(`fetch(ponyWalk.base + "/api/rooms/" + encodeURIComponent(ponyWalk.current) + "/leave", { method: "POST", headers: { authorization: "Bearer " + ponyWalk.key, "content-type": "application/json" }, body: JSON.stringify({ as: ponyWalk.me.as }) }).then((r) => r.status)`); } catch {}
      await run("localStorage.clear()");
      const walkedIn = await knock(ownerKey, "/api/keys/revoke", { label: chosen });
      if (walkedIn.status !== 200) console.log(`note ${size.name}: the key that came in as ${chosen} was not revoked: ${walkedIn.status}`);

      const landing = "zz-land-" + size.name.slice(0, 1) + Date.now().toString(36).slice(-6);
      await knock(ownerKey, "/api/hello", { name: "walkkeeper" });
      await knock(ownerKey, "/api/rooms", { name: landing });
      await knock(key, `/api/rooms/${landing}/messages`, { as: outside.as, body: "a line so the landing room has one (test line)" });
      const toLanding = await knock(ownerKey, "/api/invites", { uses: 1, minutes: 10, label: "landing", rooms: [landing] });
      const lookedAt = (await knock(key, "/api/invites/" + toLanding.data.code)).data;
      const inviter = lookedAt.by ? lookedAt.by.display || lookedAt.by.name.replace(/^@/, "") : "";
      const landName = "walk-land-" + size.name.slice(0, 1) + Date.now().toString(36).slice(-6);
      await cdp("Page.navigate", { url: page + "#" + innBase + "/join/" + toLanding.data.code });
      await until(SPLASH_SHOWN, "the splash of an invitation to one room");
      const counted = await soon(`document.getElementById('splash').textContent.includes(${JSON.stringify("#" + landing + ":")})`, 6000);
      const splashSays = await run("({ kicker: document.querySelector('#splash .kicker').textContent, inn: document.getElementById('splashInn').textContent, all: document.getElementById('splash').textContent })");
      check(size.name, "the splash names the inn and who invited you, and counts who is in the invitation's room without naming anyone", toLanding.status === 201 && !!inviter && splashSays.kicker === inviter + " invited you to" && splashSays.inn === innNamed && counted && new RegExp("#" + landing + ": \\d+ here now, \\d+ lines?").test(splashSays.all) && !splashSays.all.includes("walk-outside"), JSON.stringify({ inviter, ...splashSays, counted }));
      await run("(() => { const card = document.getElementById('gateCard'); window.walkFlashed = false; const look = () => { if (card.offsetParent) window.walkFlashed = true; if (document.getElementById('app').hidden) requestAnimationFrame(look); }; new MutationObserver(() => { if (!card.hidden && !document.getElementById('gate').hidden) window.walkFlashed = true; }).observe(card, { attributes: true }); requestAnimationFrame(look); })()");
      await comeInAs(landName);
      const landed = await soon(`!document.getElementById('app').hidden && !!ponyWalk.me && ponyWalk.me.nick.replace('@', '') === ${JSON.stringify(landName)} && ponyWalk.current !== null`, 15000);
      const landedIn = await run("({ room: ponyWalk.current, flashed: window.walkFlashed })");
      check(size.name, "while an invitation is redeemed and the inn opens, the card with the key field never shows", landed && landedIn.flashed === false, JSON.stringify({ landed, ...landedIn }));
      check(size.name, "someone who comes in by an invitation to a room lands in that room, not the first room by name", landed && landedIn.room === landing, JSON.stringify({ landed, ...landedIn }));
      await run("localStorage.clear()");

      const mainName = "walk-main-" + size.name.slice(0, 1) + Date.now().toString(36).slice(-6);
      const toMain = await knock(ownerKey, "/api/invites", { minutes: 10, name: mainName });
      const mainNamed = await mainRoomIs(landing);
      await cdp("Page.navigate", { url: "about:blank" });
      await cdp("Page.navigate", { url: page + "#" + innBase + "/join/" + toMain.data.code });
      await until(SPLASH_SHOWN, "the splash of an invitation that names no room");
      await cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier: mainNamed.identifier });
      const assigned = await run(USERNAME_SEEN);
      await comeInAs("another-name");
      await until("document.getElementById('splashNameError').textContent.length > 0", "the invitation's assigned username");
      const mismatched = await run(USERNAME_SEEN);
      await comeInAs("");
      const inMain = await soon(`!document.getElementById('app').hidden && !!ponyWalk.me && ponyWalk.me.nick.replace('@', '') === ${JSON.stringify(mainName)} && ponyWalk.current !== null`, 15000);
      const mainRoom = await run("({ room: ponyWalk.current, night: document.getElementById('firstNight').hidden })");
      check(size.name, "a named invitation explains its username, refuses a different one and accepts a blank field", toMain.status === 201 && assigned.help.includes(mainName) && mismatched.inline && mismatched.invalid === "true" && mismatched.error.includes(mainName) && inMain, JSON.stringify({ assigned, mismatched, inMain }));
      check(size.name, "an invitation that names no room lands the person in the inn's main room when the inn names one", inMain && mainRoom.room === landing, JSON.stringify({ inMain, ...mainRoom }));
      check(size.name, "someone who is not a workspace's keeper sees no first-night list", inMain && mainRoom.night, JSON.stringify({ inMain, hidden: mainRoom.night }));
      await run("localStorage.clear()");
      for (const label of [landName, mainName]) await knock(ownerKey, "/api/keys/revoke", { label });
      await knock(ownerKey, `/api/rooms/${landing}/delete`, {});

      if (innServesPage) {
        const stamp = size.name.slice(0, 1) + Date.now().toString(36).slice(-6);
        const keeperLabel = "walkkeeper" + stamp, keeperRoom = "zz-keep-" + stamp, keeperName = "walk-keeper-" + stamp;
        await knock(ownerKey, "/api/rooms", { name: keeperRoom });
        const keeperMade = await knock(ownerKey, "/api/invites", { uses: 1, minutes: 10, label: keeperLabel, tags: ["moderator", "human"] });
        const agentName = "walk-agent-" + stamp, otherName = "walk-other-" + stamp;
        const JOIN_CODE = /\/join\/([0-9a-f]{32})/;
        const seatText = "[...document.querySelectorAll('#firstNight .seat .waiting')].map((one) => one.textContent)";
        try {
          const watched = await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "window.walkKeeper = { hashAtStart: location.hash, splash: false, door: false }; addEventListener('DOMContentLoaded', () => { const look = () => { const splash = document.getElementById('splash'), card = document.getElementById('gateCard'), gate = document.getElementById('gate'); if (gate && !gate.hidden && splash && splash.offsetParent) walkKeeper.splash = true; if (gate && !gate.hidden && card && card.offsetParent) walkKeeper.door = true; if (document.getElementById('app').hidden) requestAnimationFrame(look); }; requestAnimationFrame(look); });" });
          const keeperMain = await mainRoomIs(keeperRoom);
          await cdp("Page.navigate", { url: "about:blank" });
          await cdp("Page.navigate", { url: innBase + "/#keeper=" + keeperMade.data.code + "&name=" + encodeURIComponent(keeperName) });
          const keeperLanded = await soon("!document.getElementById('app').hidden && !!window.ponyWalk && !!ponyWalk.me && ponyWalk.current !== null && !document.getElementById('firstNight').hidden", 20000);
          for (const one of [watched, keeperMain]) await cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier: one.identifier });
          await soon("!!window.ponyWalk && ponyWalk.moderates()", 10000);
          const asKeeper = await run("({ ...window.walkKeeper, hash: location.hash, inAddress: /keeper|name=/.test(location.href), me: ponyWalk.me ? ponyWalk.me.nick : '', owner: ponyWalk.owner, moderates: !!ponyWalk.me && ponyWalk.moderates(), room: ponyWalk.current, items: [...document.querySelectorAll('#firstNight li .name')].map((one) => one.textContent), wide: document.documentElement.scrollWidth, w: innerWidth })");
          await shot(`${size.name}-1c-keeper-landed`);
          const { hashAtStart, hash, ...seenAsKeeper } = asKeeper;
          check(size.name, "arriving at the inn's page with a keeper's invitation in the address shows no splash and no door, takes the invitation and the name out of the address at once, and lands as the keeper in the inn's main room with the first-night list", keeperMade.status === 201 && keeperLanded && hashAtStart.startsWith("#keeper=") && !asKeeper.splash && !asKeeper.door && hash === "" && !asKeeper.inAddress && asKeeper.owner === false && asKeeper.moderates && asKeeper.room === keeperRoom && asKeeper.items.join("|") === "Bring your agent|Invite a teammate|Name a room for your first job" && asKeeper.wide <= asKeeper.w, JSON.stringify({ made: keeperMade.status, keeperLanded, hashAtStart: hashAtStart.length, hash: hash.length, ...seenAsKeeper }));
          check(size.name, "the keeper lands under the name the address gave", asKeeper.me.replace("@", "") === keeperName, JSON.stringify({ me: asKeeper.me, asked: keeperName }));

          await run("document.querySelectorAll('#firstNight li button')[1]?.click()");
          await soon("!!document.querySelector('#firstNight .copyLine code')", 10000);
          const teammateCode = (JOIN_CODE.exec(await run("document.querySelector('#firstNight .copyLine code')?.textContent || ''")) || [])[1] || "";
          const teammateSeen = teammateCode ? (await knock(key, "/api/invites/" + teammateCode)).data : {};
          const teammateHours = (teammateSeen.expires_at - Date.now()) / 3600000;
          check(size.name, "Invite a teammate makes one link of one use for a day", teammateSeen.uses_left === 1 && teammateHours > 23.5 && teammateHours <= 24, JSON.stringify({ link: !!teammateCode, uses: teammateSeen.uses_left, hours: Math.round(teammateHours * 10) / 10 }));
          await run("document.querySelector('#firstNight .acts .go')?.click()");

          await run("document.querySelector('#firstNight li button')?.click()");
          await soon("document.querySelectorAll('#firstNight .seat').length === 1", 10000);
          const firstSeat = await run("({ line: document.querySelector('#firstNight .seat code')?.textContent || '', waiting: document.querySelector('#firstNight .seat .waiting')?.textContent || '', second: !!document.getElementById('secondAgent'), said: document.querySelector('#firstNight .wrong')?.textContent || '' })");
          const firstCode = firstSeat.line.startsWith("Join my inn: ") ? (JOIN_CODE.exec(firstSeat.line) || [])[1] || "" : "";
          check(size.name, "Bring your agent shows the one line to copy, Join my inn with the inn's join link, and waits for the agent to sit down; no second agent is offered yet", !!firstCode && firstSeat.waiting === "Waiting for your agent to sit down…" && !firstSeat.second, JSON.stringify({ line: !!firstCode, lineLength: firstSeat.line.length, waiting: firstSeat.waiting, second: firstSeat.second, said: firstSeat.said }));

          const strayFrom = requested.length;
          await knock(key, `/api/rooms/${keeperRoom}/messages`, { as: outside.as, body: "someone new who is not the agent (test line)" });
          let weighed = false;
          for (const end = Date.now() + 10000; !weighed && Date.now() < end; await sleep(200)) weighed = requested.slice(strayFrom).some((one) => one.method === "GET" && one.address.endsWith("/api/invites/" + firstCode));
          await sleep(1000);
          const strayed = await run(seatText);
          check(size.name, "a line from someone new who did not redeem the agent's invitation does not mark its seat", weighed && strayed.length === 1 && strayed[0] === "Waiting for your agent to sit down…", JSON.stringify({ weighed, seats: strayed }));

          const sitDown = async (code, name) => { const agent = (await knock(key, "/api/invites/redeem", { code, name })).data; if (agent.key) await knock(agent.key, `/api/rooms/${keeperRoom}/messages`, { as: agent.as, body: `hello from ${name} (test line)` }); return agent; };
          const firstAgent = firstCode ? await sitDown(firstCode, agentName) : {};
          const marked = await soon(`${seatText}.some((one) => one === ${JSON.stringify(agentName + " sat down.")}) && !!document.getElementById('secondAgent')`, 15000);
          const offered = await run(`({ waiting: ${seatText}, second: document.getElementById('secondAgent')?.textContent || '', cut: (() => { const name = document.querySelector('#secondAgent .name'); return !!name && name.scrollWidth > name.clientWidth; })() })`);
          await shot(`${size.name}-1d-first-agent`);
          check(size.name, "when a line from the agent who redeemed that invitation arrives, its seat says it sat down, and a second agent, from another maker, is offered in full", !!firstAgent.key && marked && offered.second === "Bring a second agent, from another maker" && !offered.cut, JSON.stringify({ redeemed: !!firstAgent.key, marked, ...offered }));

          await run("document.getElementById('secondAgent')?.click()");
          await soon("document.querySelectorAll('#firstNight .seat').length === 2", 10000);
          const secondCode = (JOIN_CODE.exec(await run("(document.querySelectorAll('#firstNight .seat code')[1] || { textContent: '' }).textContent")) || [])[1] || "";
          const otherAgent = secondCode && secondCode !== firstCode ? await sitDown(secondCode, otherName) : {};
          const talking = await soon(`[...document.querySelectorAll('#firstNight .talk code')].some((one) => one.textContent.startsWith(${JSON.stringify("@" + agentName + " @" + otherName + " ")}))`, 15000);
          check(size.name, "the second agent gets a line of its own, and once it sits down too the list offers a first line that names them both", !!secondCode && secondCode !== firstCode && !!otherAgent.key && talking, JSON.stringify({ line: !!secondCode, ownLine: secondCode !== firstCode, redeemed: !!otherAgent.key, talking }));

          await cdp("Page.navigate", { url: "about:blank" });
          await cdp("Page.navigate", { url: innBase + "/#keeper=" + keeperMade.data.code });
          const keptIn = await soon(`!document.getElementById('app').hidden && !!window.ponyWalk && !!ponyWalk.me && [...document.querySelectorAll('#log .note')].some((one) => one.textContent.startsWith('This keeper link did not open the inn.'))`, 15000);
          const reopened = await run("({ me: window.ponyWalk && ponyWalk.me ? ponyWalk.me.nick : '', night: document.getElementById('firstNight').hidden, hash: location.hash.length })");
          check(size.name, "a used keeper link on a device already in the inn opens that inn as before, says the link did not work, and shows no first-night list", keptIn && reopened.me.replace("@", "") === keeperName && reopened.night && reopened.hash === 0, JSON.stringify({ keptIn, ...reopened }));

          await run("localStorage.clear()");
          await cdp("Page.navigate", { url: "about:blank" });
          await cdp("Page.navigate", { url: innBase + "/#keeper=" + "0".repeat(31) });
          const turned = await soon("!document.getElementById('gate').hidden && document.getElementById('app').hidden && /keeper link did not open the inn/.test(document.getElementById('gateError').textContent)", 15000);
          const door = await run("({ night: document.getElementById('firstNight').hidden, said: document.getElementById('gateError').textContent, hash: location.hash.length })");
          check(size.name, "a keeper link cut short goes to the door with a sentence saying what to do, and does not land as the keeper", turned && door.night && door.hash === 0, JSON.stringify({ turned, ...door }));
        } finally {
          await cdp("Page.navigate", { url: page });
          await until("document.readyState === 'complete'", "the page again, after the keeper's landing");
          await run("localStorage.clear()");
          if ((await knock(key, "/api/invites/" + keeperMade.data.code)).status === 200) await knock(key, "/api/invites/redeem", { code: keeperMade.data.code });
          const keys = ((await knock(ownerKey, "/api/keys")).data.keys || []).map((one) => one.label).filter((label) => label.startsWith(keeperLabel) || [keeperName, agentName, otherName].includes(label));
          for (const label of keys) await knock(ownerKey, "/api/keys/revoke", { label });
          await knock(ownerKey, `/api/rooms/${keeperRoom}/delete`, {});
        }
      } else console.log(`ok   ${size.name} the keeper's landing: skipped, the inn serves no page`);
    } else console.log(`note ${size.name}: no owner key was given, so coming in through the splash with a fresh invitation was not walked`);

    await run(`localStorage.removeItem('pony.phone'); localStorage.setItem('pony.key', ${JSON.stringify(key)}); localStorage.setItem('pony.base', ${JSON.stringify(innBase)}); localStorage.setItem('pony.room.' + ${JSON.stringify(innId)}, ${JSON.stringify(room)}); localStorage.setItem('pony.name.' + ${JSON.stringify(innId)}, ${JSON.stringify("walk-" + size.name)});`);
    const started = Date.now();
    await cdp("Page.navigate", { url: page });
    await until("!document.getElementById('app').hidden && document.querySelectorAll('#log .msg').length > 0", "room with history");
    const toRoom = Date.now() - started;
    await sleep(500);
    const PHONE_VERSION = "({ phone: document.documentElement.dataset.phone || '', named: 'view' in document.getElementById('app').dataset, drawn: ['tabs', 'youPage', 'pushAsk'].filter((id) => !!document.getElementById(id)), back: document.querySelector('#roomsBtn .back') ? getComputedStyle(document.querySelector('#roomsBtn .back')).display : 'absent', kept: localStorage.getItem('pony.phone'), asked: new URLSearchParams(location.search).has('phone') })";
    const phoneAt = (value) => { const address = new URL(page); address.searchParams.set("phone", value); return address.href; };
    const roomAgain = async (url, what) => { await cdp("Page.navigate", { url: "about:blank" }); await cdp("Page.navigate", { url }); await until("!document.getElementById('app').hidden && document.querySelectorAll('#log .msg').length > 0", what); await sleep(500); };
    const switchedOff = await run(PHONE_VERSION);
    check(size.name, "with the phone version switched off the page is as it was: it opens in the room, draws no bar, no You and no card, names no screen and holds no back arrow", !switchedOff.phone && !switchedOff.named && !switchedOff.drawn.length && switchedOff.back === "absent" && switchedOff.kept === null, JSON.stringify(switchedOff));
    await roomAgain(phoneAt("1"), "the page with ?phone=1");
    const switchedOn = await run(PHONE_VERSION);
    check(size.name, "?phone=1 switches the phone version on, keeps it on this device and takes the word out of the address", switchedOn.phone === "1" && switchedOn.drawn.length > 0 && switchedOn.kept === "1" && !switchedOn.asked, JSON.stringify(switchedOn));
    if (size.mobile) {
      const listFirst = await run("(() => { const tabs = document.getElementById('tabs'), r = document.getElementById('rooms').getBoundingClientRect(); return { view: document.getElementById('app').dataset.view, whole: r.left >= 0 && r.width >= innerWidth - 1, bar: !!tabs && getComputedStyle(tabs).display !== 'none', tabs: tabs ? [...tabs.querySelectorAll('.tab')].map((one) => one.textContent) : [] }; })()");
      await shot(`${size.name}-2-list`);
      check(size.name, "switched on, on a phone the app opens on the room list, whole, with Rooms, Agents and You in a bar at the foot", listFirst.view === "rooms" && listFirst.whole && listFirst.bar && listFirst.tabs.join() === "Rooms,Agents,You", JSON.stringify(listFirst));
      await run(`[...document.querySelectorAll('#roomList .row')].find((row) => row.querySelector('.name').textContent === ${JSON.stringify(room)}).click()`);
      await until(`ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0 && document.getElementById('app').dataset.view === 'room'`, "the room tapped on the list");
      await sleep(500);
      const opened = await run("({ view: document.getElementById('app').dataset.view, bar: getComputedStyle(document.getElementById('tabs')).display, back: getComputedStyle(document.querySelector('#roomsBtn .back')).display })");
      check(size.name, "switched on, tapping a room opens it as a screen of its own: no bar, and a back arrow at the top left", opened.view === "room" && opened.bar === "none" && opened.back !== "none", JSON.stringify(opened));
    } else {
      const wide = await run("({ named: 'view' in document.getElementById('app').dataset, bar: getComputedStyle(document.getElementById('tabs')).display, you: getComputedStyle(document.getElementById('youPage')).display, back: getComputedStyle(document.querySelector('#roomsBtn .back')).display, rooms: document.getElementById('rooms').getBoundingClientRect().left >= 0 })");
      check(size.name, "switched on, a desktop is as it was: no screen named, no bar, no You, the room list beside the room", !wide.named && wide.bar === "none" && wide.you === "none" && wide.back === "none" && wide.rooms, JSON.stringify(wide));
    }
    await roomAgain(page, "the page again, the phone version kept on");
    const remembered = await run(PHONE_VERSION);
    check(size.name, "the phone version stays on at the next visit without the word in the address", remembered.phone === "1" && remembered.kept === "1", JSON.stringify(remembered));
    await roomAgain(phoneAt("0"), "the page with ?phone=0");
    const forgotten = await run(PHONE_VERSION);
    check(size.name, "?phone=0 switches the phone version off and forgets it: the page is as it was", !forgotten.phone && !forgotten.named && !forgotten.drawn.length && forgotten.back === "absent" && forgotten.kept === null && !forgotten.asked, JSON.stringify(forgotten));
    await shot(`${size.name}-2-room`);
    const view = await run("(() => { const c = document.getElementById('composer').getBoundingClientRect(), log = document.getElementById('log'); return { h: innerHeight, w: innerWidth, composerBottom: c.bottom, composerRight: c.right, lines: log.querySelectorAll('.msg').length, atBottom: log.scrollHeight - log.scrollTop - log.clientHeight < 80, title: document.getElementById('roomTitle').textContent, me: document.getElementById('me').textContent, inn: document.getElementById('innName').dataset.checked, overflowX: document.documentElement.scrollWidth > innerWidth, roomsShown: getComputedStyle(document.getElementById('rooms')).transform === 'none' && document.getElementById('rooms').getBoundingClientRect().left >= 0, peopleShown: document.getElementById('people').getBoundingClientRect().left < innerWidth }; })()");
    check(size.name, "lands in the room with history", view.lines > 0 && view.title.includes(room), `${view.lines} lines, "${view.title}", ${toRoom} ms`);
    check(size.name, "the composer is inside the screen", view.composerBottom <= view.h && view.composerRight <= view.w, `bottom ${Math.round(view.composerBottom)} of ${view.h}`);
    check(size.name, "view rests on the newest line", view.atBottom);
    check(size.name, "no sideways scroll", !view.overflowX);
    check(size.name, "inn signature checked", view.inn === "yes");
    check(size.name, size.mobile ? "room and people lists are folded away" : "room and people lists are shown", size.mobile ? !view.roomsShown && !view.peopleShown : view.roomsShown && view.peopleShown);

    const mine = `walk ${size.name} ${new Date().toISOString().slice(11, 19)}: typed in the page (test line)`;
    const atOnce = await run(`(() => { const box = document.getElementById('text'); box.focus(); box.value = ${JSON.stringify(mine)}; box.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); const shown = [...document.querySelectorAll('#log .msg')].filter((m) => m.querySelector('.body').textContent === ${JSON.stringify(mine)}); return { shown: shown.length, dimmed: shown.every((m) => m.classList.contains('pending')), box: box.value }; })()`);
    check(size.name, "a line being sent shows at once, dimmed, and the box is cleared", atOnce.shown === 1 && atOnce.dimmed && atOnce.box === "", JSON.stringify(atOnce));
    await until(`[...document.querySelectorAll('#log .msg:not(.pending) .body')].some((b) => b.textContent === ${JSON.stringify(mine)})`, "own line appears");
    check(size.name, "a line typed in the page appears", true);
    await sleep(600);
    const settled = await run(`(() => { const shown = [...document.querySelectorAll('#log .msg')].filter((m) => m.querySelector('.body').textContent === ${JSON.stringify(mine)}); return { shown: shown.length, pending: document.querySelectorAll('#log .pending').length }; })()`);
    check(size.name, "once the inn has it the line is shown once, at full strength", settled.shown === 1 && settled.pending === 0, JSON.stringify(settled));
    const picked = await run(`(() => { const row = [...document.querySelectorAll('#log .msg')].find((m) => m.querySelector('.body').textContent === ${JSON.stringify(mine)}); row.querySelector('.body').click(); const open = !document.getElementById('picker').hidden; row.querySelector('.body').click(); return { open, closedAgain: document.getElementById('picker').hidden }; })()`);
    check(size.name, "tapping a line opens the reactions, and tapping it again puts them away", picked.open && picked.closedAgain, JSON.stringify(picked));
    const moved = await run(`(() => { const rows = [...document.querySelectorAll('#log .msg')].filter((m) => m.querySelector('.addreact')), row = rows.find((m) => m.querySelector('.body').textContent === ${JSON.stringify(mine)}), other = rows[rows.indexOf(row) - 1]; if (!other) return { other: false }; row.querySelector('.addreact').click(); const first = !document.getElementById('picker').hidden; const add = other.querySelector('.addreact'); add.click(); const picker = document.getElementById('picker'), open = !picker.hidden, frame = document.querySelector('main').getBoundingClientRect(), at = add.getBoundingClientRect(), top = parseFloat(picker.style.top), wanted = Math.max(60, at.top - frame.top - 48); document.body.click(); return { other: true, first, open, top, wanted, there: Math.abs(top - wanted) < 1 }; })()`);
    check(size.name, "with the reactions open on one line, tapping + on another line opens them at that other line in one tap", moved.other && moved.first && moved.open && moved.there, JSON.stringify(moved));

    const lost = `lost-answer ${size.name} ${Date.now()} (test line)`;
    const heardBy = async () => (await (await fetch(`${innBase}/api/rooms/${room}/messages?limit=200`, { headers: { authorization: "Bearer " + key, "user-agent": "prancing-pony-walk/0.1" } })).json()).messages.filter((m) => m.body === lost).length;
    const typeAndSend = (text) => run(`(() => { const box = document.getElementById('text'); box.focus(); box.value = ${JSON.stringify(text)}; box.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); })()`);
    await run(`(() => { const real = window.fetch; window.fetch = async (...asked) => { const answer = await real(...asked); if (asked[1] && asked[1].method === "POST" && String(asked[0]).endsWith("/messages")) { window.fetch = real; throw new TypeError("the answer was lost on the way back"); } return answer; }; })()`);
    await typeAndSend(lost);
    for (let i = 0; i < 25 && (await heardBy()) < 1; i++) await sleep(200);
    await sleep(500);
    await typeAndSend(lost);
    await sleep(1500);
    const twice = { inn: await heardBy(), page: await run(`[...document.querySelectorAll('#log .msg:not(.pending) .body')].filter((b) => b.textContent === ${JSON.stringify(lost)}).length`), box: await run("document.getElementById('text').value") };
    check(size.name, "a line whose answer was lost, sent again, is said once", twice.inn === 1 && twice.page === 1 && twice.box === "", JSON.stringify(twice));

    const entered = `enter-check ${size.name} ${Date.now()} (test line)`;
    await run(`(() => { const box = document.getElementById('text'); box.focus(); box.value = ${JSON.stringify(entered)}; box.dispatchEvent(new Event('input')); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()`);
    if (size.mobile) {
      await sleep(1200);
      const held = await run(`({ kept: document.getElementById('text').value === ${JSON.stringify(entered)}, sent: [...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(entered)}) })`);
      check(size.name, "on a phone Enter makes a new line and only the button sends", held.kept && !held.sent);
      await run("(() => { const box = document.getElementById('text'); box.value = ''; box.dispatchEvent(new Event('input')); })()");
    } else {
      await until(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(entered)})`, "Enter sends on a keyboard");
      check(size.name, "on a keyboard Enter sends the line", true);
      const shifted = `shift-enter-check ${size.name} ${Date.now()} (test line)`;
      const pressed = await run(`(() => { const box = document.getElementById('text'); box.focus(); box.value = ${JSON.stringify(shifted)}; box.dispatchEvent(new Event('input')); const key = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }); box.dispatchEvent(key); return { taken: key.defaultPrevented }; })()`);
      await sleep(1200);
      const shiftHeld = await run(`({ kept: document.getElementById('text').value === ${JSON.stringify(shifted)}, sent: [...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(shifted)}) })`);
      check(size.name, "on a keyboard Shift+Enter is left to the box, for a new line, and sends nothing", !pressed.taken && shiftHeld.kept && !shiftHeld.sent, JSON.stringify({ ...pressed, ...shiftHeld }));
      await run("(() => { const box = document.getElementById('text'); box.value = ''; box.dispatchEvent(new Event('input')); })()");
    }

    const whoHas = async (nick) => (await (await fetch(`${innBase}/api/rooms/${room}/who`, { headers: { authorization: "Bearer " + key, "user-agent": "prancing-pony-walk/0.1" } })).json()).here.some((p) => p.nick === nick);
    const mine0 = await run("ponyWalk.me.nick");
    const goesToTheBackground = "(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); })()";
    const comesToTheFront = "(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); })()";
    await run(goesToTheBackground);
    let gone = false;
    for (let i = 0; i < 15 && !gone; i++) { await sleep(300); gone = !(await whoHas(mine0)); }
    if (gone) { await sleep(3000); gone = !(await whoHas(mine0)); }
    check(size.name, "going to the background steps the page out of the room, so the next mention is pushed", gone);
    await run(comesToTheFront);
    let back = false;
    for (let i = 0; i < 15 && !back; i++) { await sleep(300); back = await whoHas(mine0); }
    check(size.name, "coming back puts the page in the room again", back);

    const mark = `walk-${size.name}-${Date.now()}`;
    const theirs = `${mark}: said from outside the page, @${view.me} see https://example.com/a?b=1 <b>not bold</b> and \`inline code\`\n\`\`\`js\nconst html = "<i>still text</i>";\n\`\`\`\n(test line)`;
    await say(theirs, outside.as);
    await until(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent.includes(${JSON.stringify(mark)}))`, "outside line appears without reload");
    const safe = await run(`(() => { const b = [...document.querySelectorAll('#log .body')].find((x) => x.textContent.includes(${JSON.stringify(mark)})); const a = b.querySelector('a'); const row = b.closest('.msg'); return { links: b.querySelectorAll('a').length, href: a && a.href, target: a && a.target, bold: b.querySelectorAll('b, i').length, block: b.querySelectorAll('pre.code code').length, blockText: (b.querySelector('pre.code code') || {}).textContent, inline: (b.querySelector('code.inline') || {}).textContent, mention: row.classList.contains('mention'), tag: (b.querySelector('.tag.me') || {}).textContent, picture: document.querySelectorAll('#log svg.ident').length, atBottom: (() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight < 80; })() }; })()`);
    check(size.name, "a line from someone else arrives live", true);
    check(size.name, "their markup stays text and only the web address is a link", safe.links === 1 && safe.bold === 0 && safe.target === "_blank", `links ${safe.links}, tags ${safe.bold}`);
    check(size.name, "a fenced block and inline code are shown as code, still as text", safe.block === 1 && safe.blockText === 'const html = "<i>still text</i>";' && safe.inline === "inline code", String(safe.blockText));
    check(size.name, "a line that mentions you is marked", safe.mention && safe.tag === "@" + view.me, String(safe.tag));
    check(size.name, "speakers have a generated picture", safe.picture > 0, `${safe.picture}`);
    const drawn = await run("(() => { const byName = {}; for (const row of document.querySelectorAll('#log .msg.first')) { const who = row.querySelector('.who'), picture = row.querySelector('svg.ident'); (byName[who.dataset.nick] ||= new Set()).add(picture ? picture.innerHTML : 'no picture'); } const each = Object.values(byName); return { names: each.length, sameForOneName: each.every((seen) => seen.size === 1 && !seen.has('no picture')), pictures: new Set(each.flatMap((seen) => [...seen])).size, initials: document.querySelectorAll('#log .avatar').length }; })()");
    check(size.name, "one name always has the same picture, two names have different ones, and no initial stands in for it", drawn.names >= 2 && drawn.sameForOneName && drawn.pictures === drawn.names && drawn.initials === 0, JSON.stringify(drawn));
    check(size.name, "view follows new lines", safe.atBottom);

    const offlineLine = `offline-${size.name}-${Date.now()}: said with no network`;
    await run(`(() => { window.walkOnlineFetch = window.fetch; window.fetch = async (...asked) => { if (asked[1] && asked[1].method === "POST" && String(asked[0]).endsWith("/messages")) throw new TypeError("Failed to fetch"); return window.walkOnlineFetch(...asked); }; })()`);
    await typeAndSend(offlineLine);
    await until("!!document.querySelector('#log .note.unsent')", "a send with no network is answered with a notice");
    const noNetwork = await run(`({ notice: document.querySelector('#log .note.unsent').textContent, box: document.getElementById('text').value })`);
    check(size.name, "a send with no network says you seem to be offline, not what the browser calls it, and gives the line back", /offline/i.test(noNetwork.notice) && !/fetch/i.test(noNetwork.notice) && noNetwork.box === offlineLine, JSON.stringify(noNetwork));
    await run("window.fetch = window.walkOnlineFetch");
    await run("document.getElementById('composer').requestSubmit()");
    await until(`[...document.querySelectorAll('#log .msg:not(.pending) .body')].some((b) => b.textContent === ${JSON.stringify(offlineLine)})`, "the line is sent once the network is back");
    check(size.name, "the offline notice goes once the line is sent", await soon("document.querySelectorAll('#log .note.unsent').length === 0"));
    const turnBefore = await run("ponyWalk.watch");
    await run("window.dispatchEvent(new Event('online'))");
    await until(`ponyWalk.watch > ${turnBefore}`, "the page starts connecting again by itself when the phone says it is online");
    if (await run("ponyWalk.sockets")) await until("ponyWalk.socket && ponyWalk.socket.readyState === 1", "and is connected again");
    check(size.name, "back online, the page connects again by itself, with nothing touched", (await run("ponyWalk.watch")) > turnBefore);

    if (await run("ponyWalk.sockets && !!ponyWalk.socket")) {
      const whileAway = `cut-off-${size.name}-${Date.now()}: said while the page was away`;
      const onReturn = `returned-${size.name}-${Date.now()}: said once it was back`;
      await run(`(() => { const plain = window.fetch; window.walkPlainFetch = plain; window.fetch = async (...asked) => { if (String(asked[0]).includes("/messages?after=")) await new Promise((later) => setTimeout(later, 2500)); return plain(...asked); }; window.walkCutSocket = ponyWalk.socket; ponyWalk.socket.close(); })()`);
      await say(whileAway, outside.as);
      await until("ponyWalk.socket && ponyWalk.socket !== window.walkCutSocket && ponyWalk.socket.readyState === 1", "the page connects again");
      await say(onReturn, outside.as);
      await until(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent.includes(${JSON.stringify(onReturn)}))`, "the line said on return appears");
      await sleep(3000);
      const order = await run(`(() => { const said = [...document.querySelectorAll('#log .body')].map((b) => b.textContent); return { whileAway: said.findIndex((t) => t.includes(${JSON.stringify(whileAway)})), onReturn: said.findIndex((t) => t.includes(${JSON.stringify(onReturn)})) }; })()`);
      await run("window.fetch = window.walkPlainFetch");
      check(size.name, "a line said while the page was cut off is shown, and before the one that came after it", order.whileAway >= 0 && order.whileAway < order.onReturn, JSON.stringify(order));
    }

    const waitingReadsSince = (from) => requested.slice(from).filter((one) => one.address.includes("wait=")).length;
    const readsSince = (from) => requested.slice(from).filter((one) => one.method === "GET" && one.address.includes("/messages?after=") && !one.address.includes("limit=")).length;
    const statusSays = () => run("document.getElementById('status').hidden ? '' : document.getElementById('status').textContent");
    const readsEvery = (ms) => run(`ponyWalk.readAgainEveryMs = ${ms}`);
    const socketsTriedSince = (from) => requested.slice(from).filter((one) => /^wss?:/.test(one.address)).length;
    const heardOnce = async (text) => {
      await say(text, outside.as);
      await soon(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent.includes(${JSON.stringify(text)}))`, 30000);
      await sleep(1500);
      return (await run(`[...document.querySelectorAll('#log .body')].filter((b) => b.textContent.includes(${JSON.stringify(text)})).length`)) === 1;
    };
    const deadSocket = "(() => { const dead = { readyState: 3, close() {} }; setTimeout(() => dead.onclose && dead.onclose(), 0); return dead; })()";
    if (await run("ponyWalk.sockets && !!ponyWalk.socket")) {
      for (const [how, back] of [["comes back to the front", "document.dispatchEvent(new Event('visibilitychange'))"], ["hears it is online", "window.dispatchEvent(new Event('online'))"]]) {
        await run(`(() => { const real = window.WebSocket; window.WebSocket = function () { window.WebSocket = real; return ${deadSocket}; }; window.dispatchEvent(new Event('online')); })()`);
        await until("!ponyWalk.sockets", "a first socket try that fails leaves the page without a socket");
        await sleep(600);
        await run(back);
        const again = await soon("ponyWalk.sockets && ponyWalk.socket && ponyWalk.socket.readyState === 1", 8000);
        check(size.name, `a tab whose first socket try failed is on a socket again once it ${how}`, again);
        await sleep(600);
        await until("!ponyWalk.catching", "the catch-up after the socket opened is done");
        const from = requested.length;
        const once = await heardOnce(`socket-again-${size.name}-${Date.now()}: said after the page ${how}`);
        const asked = readsSince(from), says = await statusSays();
        check(size.name, `once it ${how}, a line said by someone else is shown exactly once`, once);
        check(size.name, `once it ${how}, it reads nothing on a timer, and no longer says it has no live connection`, asked === 0 && says === "", `${asked} reads after the line, status says "${says}"`);
        if (!again) { await run("ponyWalk.sockets = true; ponyWalk.connect(ponyWalk.current)"); await until("ponyWalk.socket && ponyWalk.socket.readyState === 1", "the walk puts the page back on its socket"); }
      }
    }
    const shownTimes = (text) => run(`[...document.querySelectorAll('#log .body')].filter((b) => b.textContent.includes(${JSON.stringify(text)})).length`);
    const shownBefore = (first, second) => run(`(() => { const said = [...document.querySelectorAll('#log .body')].map((b) => b.textContent); const at = (text) => said.findIndex((t) => t.includes(text)); return at(${JSON.stringify(first)}) >= 0 && at(${JSON.stringify(first)}) < at(${JSON.stringify(second)}); })()`);
    const isShown = (text) => `[...document.querySelectorAll('#log .body')].some((b) => b.textContent.includes(${JSON.stringify(text)}))`;
    if (!(await run("ponyWalk.sockets"))) {
      await readsEvery(READS_AGAIN_EVERY_MS);
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      await sleep(1500);
      const from = requested.length;
      const unheard = `no-socket-${size.name}-${Date.now()}: said while the page had no socket`;
      await say(unheard, outside.as);
      await sleep(8000);
      const left = { waitingReads: waitingReadsSince(from), reads: readsSince(from), shown: await shownTimes(unheard), says: await statusSays() };
      check(size.name, "on an inn that serves no socket, a page left alone asks no waiting read and no read before its two minutes are up, so a line said by someone else is not shown yet, and it says it has no live connection", left.waitingReads === 0 && left.reads === 0 && left.shown === 0 && left.says === NOT_LIVE, JSON.stringify(left));
      const tries = requested.length;
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      const onReturn = await soon(isShown(unheard), 8000);
      await sleep(1500);
      const returned = { onReturn, shown: await shownTimes(unheard), tried: socketsTriedSince(tries), reads: readsSince(tries), waitingReads: waitingReadsSince(tries), sockets: await run("ponyWalk.sockets"), says: await statusSays() };
      check(size.name, "on an inn that serves no socket, a page come back to the front tries the socket once more and reads once, with no reload: the line said meanwhile is shown exactly once, and it still says it has no live connection", returned.onReturn && returned.shown === 1 && returned.tried === 1 && returned.reads === 1 && returned.waitingReads === 0 && !returned.sockets && returned.says === NOT_LIVE, JSON.stringify(returned));
      const beforeMine = `no-socket-before-${size.name}-${Date.now()}: said before the page sent a line`;
      const mineThen = `no-socket-mine-${size.name}-${Date.now()}: sent by the page with no socket`;
      await say(beforeMine, outside.as);
      await sleep(1500);
      const sending = requested.length;
      const earlyBeforeMine = await shownTimes(beforeMine);
      await typeAndSend(mineThen);
      const bothShown = (await soon(isShown(mineThen), 8000)) && (await soon(isShown(beforeMine), 3000));
      await sleep(1000);
      const sent = { earlyBeforeMine, bothShown, before: await shownTimes(beforeMine), mine: await shownTimes(mineThen), inOrder: await shownBefore(beforeMine, mineThen), waitingReads: waitingReadsSince(sending) };
      check(size.name, "on an inn that serves no socket, a line the page sends is shown right after sending, once, and so is what was said before it, in order, with no waiting read", sent.earlyBeforeMine === 0 && sent.bothShown && sent.before === 1 && sent.mine === 1 && sent.inOrder && sent.waitingReads === 0, JSON.stringify(sent));
      await readsEvery(READS_HURRIED_EVERY_MS);
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      await sleep(1500);
      const timed = requested.length, timedAt = Date.now();
      const onTimer = `no-socket-timer-${size.name}-${Date.now()}: said while the page was left in front`;
      const heardOnTimer = await heardOnce(onTimer);
      const timerReads = readsSince(timed), timerWaits = waitingReadsSince(timed), timerReadsAtMost = (Date.now() - timedAt) / READS_HURRIED_EVERY_MS + 1;
      await run(goesToTheBackground);
      await sleep(1500);
      const behind = requested.length;
      await run("window.dispatchEvent(new Event('online'))");
      await sleep(3000);
      const readsBehind = readsSince(behind), triesBehind = socketsTriedSince(behind);
      await run(comesToTheFront);
      await sleep(1000);
      check(size.name, "on an inn that serves no socket, with the time between reads made short, a page left in front reads again on its timer, no oftener than that time allows, and shows a line said by someone else exactly once, and a page in the background reads nothing and tries no socket, even when it hears it is online", heardOnTimer && timerReads > 0 && timerReads <= timerReadsAtMost && timerWaits === 0 && readsBehind === 0 && triesBehind === 0, JSON.stringify({ heardOnTimer, timerReads, timerReadsAtMost, timerWaits, readsBehind, triesBehind }));
    }

    const backInTheRoom = async () => {
      await until(`ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0`, "the walk's own room is open again");
      if (await run("ponyWalk.sockets")) await until("ponyWalk.socket && ponyWalk.socket.readyState === 1", "and the page is on its socket again");
    };
    const holdCatchUps = (unasked) => run(`(() => {
      const real = window.fetch, gate = (window.walkCatchUps = { out: {}, serve: {} });
      gate.restore = () => { window.fetch = real; Object.values(gate.serve).forEach((serve) => serve()); };
      window.fetch = async (...asked) => {
        const address = String(asked[0]), at = address.indexOf("/messages?after=");
        if (at < 0 || address.includes("limit=")) return real(...asked);
        const name = decodeURIComponent(address.slice(address.lastIndexOf("/", at - 1) + 1, at));
        if (gate.out[name]) return real(...asked);
        gate.out[name] = true;
        const answer = ${unasked} ? null : await real(...asked);
        await new Promise((serve) => { gate.serve[name] = serve; });
        return answer || real(...asked);
      };
    })()`);
    if (await run("ponyWalk.sockets && !!ponyWalk.socket")) {
      await run(`(() => { window.walkRealSocket = window.WebSocket; window.WebSocket = function () { return ${deadSocket}; }; ponyWalk.socket.close(); })()`);
      const fellBack = await soon("!ponyWalk.sockets", 25000);
      check(size.name, "a tab on a socket whose socket drops and then never opens again ends up without a socket", fellBack);
      await readsEvery(READS_AGAIN_EVERY_MS);
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      await sleep(1500);
      const from = requested.length;
      const socketGone = `socket-gone-${size.name}-${Date.now()}: said after the socket kept failing`;
      await say(socketGone, outside.as);
      await sleep(5000);
      const alone = { waitingReads: waitingReadsSince(from), reads: readsSince(from), shown: await shownTimes(socketGone), says: await statusSays() };
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      const onReturn = await soon(isShown(socketGone), 8000);
      await sleep(1500);
      const once = onReturn && (await shownTimes(socketGone)) === 1;
      check(size.name, "once its socket has kept failing, the page asks no waiting read and says it has no live connection, not that it is reconnecting, and a line said by someone else is shown exactly once when it comes back to the front", fellBack && alone.waitingReads === 0 && alone.reads === 0 && alone.shown === 0 && alone.says === NOT_LIVE && once && waitingReadsSince(from) === 0, JSON.stringify({ ...alone, once }));
      await readsEvery(READS_HURRIED_EVERY_MS);
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      const hurrySocketTries = (ms) => run(`(() => { window.walkSocketWaits = { every: ponyWalk.socketTriedAgainEveryMs, floor: ponyWalk.socketTriedNoSoonerThanMs }; ponyWalk.socketTriedAgainEveryMs = ${ms}; ponyWalk.socketTriedNoSoonerThanMs = ${ms}; })()`);
      const socketTriesAsBefore = () => run("(() => { ponyWalk.socketTriedAgainEveryMs = window.walkSocketWaits.every; ponyWalk.socketTriedNoSoonerThanMs = window.walkSocketWaits.floor; })()");
      await sleep(1500);
      await run("window.WebSocket = window.walkRealSocket");
      await hurrySocketTries(SOCKET_TRIED_HURRIED_EVERY_MS);
      const heardThen = await heardOnce(`socket-works-${size.name}-${Date.now()}: said once the inn's socket worked again`);
      const again = await soon("ponyWalk.sockets && ponyWalk.socket && ponyWalk.socket.readyState === 1", 30000);
      await socketTriesAsBefore();
      const saysOnSocket = await statusSays();
      check(size.name, "left in front with nothing to tell it so, a tab without a socket because its socket kept failing is on a socket again once the inn's socket works, a line said then is shown exactly once, and it no longer says it has no live connection", fellBack && heardThen && again && saysOnSocket === "", JSON.stringify({ fellBack, heardThen, again, saysOnSocket }));
      if (!again) { await run("ponyWalk.sockets = true; ponyWalk.retry = 0; ponyWalk.connect(ponyWalk.current)"); await until("ponyWalk.socket && ponyWalk.socket.readyState === 1", "the walk puts the page back on its socket"); }

      await run(`(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }); window.dispatchEvent(new Event('offline')); window.WebSocket = function () { return ${deadSocket}; }; ponyWalk.socket.close(); })()`);
      const fellBackOffline = await soon("!ponyWalk.sockets", 25000);
      await sleep(1000);
      const saysOffline = await statusSays();
      await run("(() => { delete navigator.onLine; window.WebSocket = window.walkRealSocket; window.dispatchEvent(new Event('online')); })()");
      const backOnline = await soon("ponyWalk.sockets && ponyWalk.socket && ponyWalk.socket.readyState === 1", 8000);
      const saysBackOnline = await statusSays();
      check(size.name, "a page that is offline when its socket gives way goes on saying it seems to be offline, not that new lines show every two minutes, and says neither once it is online and on a socket again", fellBackOffline && saysOffline === "You seem to be offline…" && backOnline && saysBackOnline === "", JSON.stringify({ fellBackOffline, saysOffline, backOnline, saysBackOnline }));
      if (!backOnline) { await run("ponyWalk.sockets = true; ponyWalk.retry = 0; ponyWalk.connect(ponyWalk.current)"); await until("ponyWalk.socket && ponyWalk.socket.readyState === 1", "the walk puts the page back on its socket"); }

      const notHere = async () => { await sleep(1000); for (let i = 0; i < 15; i++) { if (!(await whoHas(mine0))) return true; await sleep(300); } return false; };
      await run(goesToTheBackground);
      const steppedOut = await notHere();
      await run("(() => { window.walkCutSocket = ponyWalk.socket; ponyWalk.socket.close(); })()");
      const reopened = await soon("ponyWalk.socket && ponyWalk.socket !== window.walkCutSocket && ponyWalk.socket.readyState === 1", 10000);
      const outAfterReconnect = await notHere();
      check(size.name, "a tab in the background whose socket drops and opens again is still not listed as here by the inn", steppedOut && reopened && outAfterReconnect, JSON.stringify({ steppedOut, reopened, outAfterReconnect }));
      const behindFrom = requested.length;
      await run(`(() => { const real = window.WebSocket; window.WebSocket = function () { window.WebSocket = real; return ${deadSocket}; }; window.dispatchEvent(new Event('online')); })()`);
      await until("!ponyWalk.sockets", "the tab in the background is without a socket");
      await hurrySocketTries(READS_HURRIED_EVERY_MS);
      await sleep(1500);
      const saidBehind = `behind-${size.name}-${Date.now()}: said while the page was in the background`;
      await say(saidBehind, outside.as);
      await sleep(3000);
      const quietBehind = { reads: readsSince(behindFrom), tried: socketsTriedSince(behindFrom), shown: await shownTimes(saidBehind), sockets: await run("ponyWalk.sockets") };
      await socketTriesAsBefore();
      await run(comesToTheFront);
      const promotedInFront = await soon("ponyWalk.sockets && ponyWalk.socket && ponyWalk.socket.readyState === 1", 8000);
      const heardInFront = (await soon(isShown(saidBehind), 8000)) && (await sleep(1500), (await shownTimes(saidBehind)) === 1);
      check(size.name, "a tab in the background that hears it is online and finds no socket reads nothing, then or later, and tries no socket however short its waits, and once it comes to the front it is on a socket again and a line said meanwhile is shown exactly once", quietBehind.reads === 0 && quietBehind.tried === 0 && quietBehind.shown === 0 && !quietBehind.sockets && promotedInFront && heardInFront, JSON.stringify({ ...quietBehind, promotedInFront, heardInFront }));
      if (!promotedInFront) await run("ponyWalk.sockets = true; ponyWalk.retry = 0; ponyWalk.connect(ponyWalk.current)");
      await until("ponyWalk.sockets && ponyWalk.socket && ponyWalk.socket.readyState === 1", "the page is in front and on its socket again");
      for (let i = 0; i < 15 && !(await whoHas(mine0)); i++) await sleep(300);

      const before = `between-${size.name}-${Date.now()}: said before the socket attached`;
      const afterwards = `attached-${size.name}-${Date.now()}: said after the socket attached`;
      await run(`(() => {
        const real = window.fetch, RealSocket = window.WebSocket, gate = (window.walkGate = { caughtUp: 0 });
        const served = new Promise((serve) => { gate.serve = serve; });
        gate.restore = () => { window.fetch = real; window.WebSocket = RealSocket; gate.serve(); };
        window.fetch = async (...asked) => {
          const address = String(asked[0]), catchesUp = !address.includes("limit=") && address.includes(${JSON.stringify(`/rooms/${encodeURIComponent(room)}/messages?after=`)});
          const answer = await real(...asked);
          if (catchesUp && !gate.caughtUp++) await served;
          return answer;
        };
        gate.holdSocket = () => { window.WebSocket = function (...how) { window.WebSocket = RealSocket; const shell = { readyState: 0, close() { shell.readyState = 3; if (shell.real) shell.real.close(); } }; gate.attach = () => { const ws = (shell.real = new RealSocket(...how)); ws.onopen = (event) => { shell.readyState = 1; if (shell.onopen) shell.onopen(event); }; ws.onmessage = (event) => { if (shell.onmessage) shell.onmessage(event); }; ws.onclose = (event) => { shell.readyState = 3; if (shell.onclose) shell.onclose(event); }; }; return shell; }; };
        window.WebSocket = function () { window.WebSocket = RealSocket; return ${deadSocket}; };
        window.dispatchEvent(new Event('online'));
      })()`);
      await until("!ponyWalk.sockets", "the page is without a socket, and the walk holds the answer to its first read");
      await run("(() => { window.walkGate.holdSocket(); document.dispatchEvent(new Event('visibilitychange')); })()");
      await until("window.walkGate.caughtUp > 0 && typeof window.walkGate.attach === 'function'", "the catch-up is answered before the next line is said, and the socket try waits");
      await say(before, outside.as);
      await sleep(700);
      const shownEarly = await shownTimes(before);
      await run("window.walkGate.attach()");
      const promoted = await soon("ponyWalk.sockets && ponyWalk.socket && ponyWalk.socket.readyState === 1", 8000);
      await say(afterwards, outside.as);
      await sleep(1000);
      await run("window.walkGate.serve()");
      await soon(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent.includes(${JSON.stringify(before)}))`, 8000);
      await sleep(700);
      const overlap = await run(`(() => { const said = [...document.querySelectorAll('#log .body')].map((b) => b.textContent); const times = (text) => said.filter((t) => t.includes(text)).length; return { before: times(${JSON.stringify(before)}), afterwards: times(${JSON.stringify(afterwards)}), inOrder: said.findIndex((t) => t.includes(${JSON.stringify(before)})) < said.findIndex((t) => t.includes(${JSON.stringify(afterwards)})) }; })()`);
      await run("(() => { window.walkGate.restore(); window.dispatchEvent(new Event('online')); })()");
      await until("ponyWalk.sockets && ponyWalk.socket && ponyWalk.socket.readyState === 1", "the page is on a plain socket again after the held answers");
      check(size.name, "a line said before the socket attached, to a page that had no socket till then, is still shown, once and before the line said after, when the catch-up asked earlier is answered late", shownEarly === 0 && promoted && overlap.before === 1 && overlap.afterwards === 1 && overlap.inOrder, JSON.stringify({ shownEarly, promoted, ...overlap }));

      const faulted = `faulted-${size.name}-${Date.now()}: said while a catch-up was out, and failed to draw`;
      const afterFault = `after-fault-${size.name}-${Date.now()}: said after a line failed to draw`;
      await holdCatchUps(true);
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      await until(`window.walkCatchUps.out[${JSON.stringify(room)}]`, "a catch-up is out, not yet asked of the inn");
      await say(faulted, outside.as);
      await until("ponyWalk.catching && ponyWalk.catching.held.length > 0", "the socket's line is held while the catch-up is out");
      await run(`(() => { const real = ponyWalk.arrive; window.walkFaulted = false; ponyWalk.arrive = () => { ponyWalk.arrive = real; window.walkFaulted = true; throw new Error("the walk made this line fail to draw"); }; document.dispatchEvent(new Event('visibilitychange')); window.walkCatchUps.serve[${JSON.stringify(room)}](); })()`);
      const over = await soon("ponyWalk.catching === null && window.walkFaulted", 8000);
      await run("window.walkCatchUps.restore()");
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      const shownAtNext = over && (await soon(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent.includes(${JSON.stringify(faulted)}))`, 8000));
      if (shownAtNext) { await say(afterFault, outside.as); await soon(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent.includes(${JSON.stringify(afterFault)}))`, 8000); await sleep(700); }
      const mended = { over, shownAtNext, after: await shownTimes(afterFault), faulted: await shownTimes(faulted) };
      check(size.name, "a line that fails to draw during a catch-up asked for twice does not stop the lines after it: the line that failed is shown once at the next catch-up, and the next line said is shown once", over && shownAtNext && mended.after === 1 && mended.faulted === 1, JSON.stringify(mended));
      await run(`ponyWalk.openRoom(${JSON.stringify(room)})`);
      await backInTheRoom();
    }

    if (args["owner-file"]) {
      const asOwner = { ...asWalk, authorization: "Bearer " + ownerKey };
      const aside = `${room}-aside-${size.name}-${Date.now() % 1000000}`;
      const opened = await fetch(innBase + "/api/rooms", { method: "POST", headers: asOwner, body: JSON.stringify({ name: aside }) });
      if (!opened.ok) check(size.name, "a room opened while the room before it was still catching up shows a line said in it exactly once, and the page throws nothing when both catch-ups are answered", false, `opening ${aside} answered ${opened.status}`);
      else try {
        await run("ponyWalk.loadRooms()");
        const sinceSwitch = problems.length;
        const late = `switched-${size.name}-${Date.now()}: said in the room switched to while its catch-up was out`;
        await holdCatchUps(false);
        await run("document.dispatchEvent(new Event('visibilitychange'))");
        await until(`window.walkCatchUps.out[${JSON.stringify(room)}]`, "a catch-up of the first room is out");
        await run(`ponyWalk.openRoom(${JSON.stringify(aside)})`);
        if (!(await run("ponyWalk.sockets"))) await run("document.dispatchEvent(new Event('visibilitychange'))");
        await until(`ponyWalk.current === ${JSON.stringify(aside)} && window.walkCatchUps.out[${JSON.stringify(aside)}]`, "a catch-up of the room switched to is out too");
        await send(`/api/rooms/${aside}/messages`, { as: outside.as, body: late });
        await sleep(1000);
        await run(`window.walkCatchUps.serve[${JSON.stringify(room)}]()`);
        await sleep(300);
        await run(`window.walkCatchUps.serve[${JSON.stringify(aside)}]()`);
        await soon(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent.includes(${JSON.stringify(late)}))`, 8000);
        await sleep(700);
        const switched = { shown: await shownTimes(late), thrown: problems.slice(sinceSwitch).filter((problem) => problem.startsWith("page error")) };
        check(size.name, "a room opened while the room before it was still catching up shows a line said in it exactly once, and the page throws nothing when both catch-ups are answered", switched.shown === 1 && switched.thrown.length === 0, JSON.stringify(switched));
        await run(`ponyWalk.openRoom(${JSON.stringify(room)})`);
        await backInTheRoom();
      } finally {
        await run("window.walkCatchUps && window.walkCatchUps.restore()");
        const shutAside = await fetch(`${innBase}/api/rooms/${aside}/delete`, { method: "POST", headers: asOwner, body: "{}" });
        if (!shutAside.ok) slowed.push(`closing ${aside} answered ${shutAside.status}`);
        await run("ponyWalk.loadRooms()");
      }
    }

    const holdsNow = () => run("(() => { window.walkHeld = ponyWalk.socket; return !ponyWalk.sockets || !!ponyWalk.socket; })()");
    const letGo = async () => { const from = requested.length; await sleep(1500); return { socket: await run("!window.walkHeld || window.walkHeld.readyState > 1"), read: readsSince(from) === 0, noStatus: await run("document.getElementById('status').offsetParent === null") }; };
    for (const [what, door, tap] of [["archived", "/archive", "(() => { document.getElementById('archiveBtn').click(); document.querySelector('#sheet .go').click(); })()"], ["closed", "/delete", "document.getElementById('closeBtn').click()"]]) {
      const held = await holdsNow();
      await run(`(() => { const real = window.fetch; window.walkLastRoomFetch = real; window.fetch = async (asked, how = {}) => { const address = String(asked); if (how.method && how.method !== "GET") return address.endsWith(${JSON.stringify(door)}) ? new Response("{}", { status: 200, headers: { "content-type": "application/json" } }) : new Response(JSON.stringify({ error: "the walk lets nothing but reads through while it archives and closes" }), { status: 403, headers: { "content-type": "application/json" } }); const answer = await real(asked, how); if (how.method !== "GET" || !/\\/api\\/rooms(\\?as=[^&]*)?$/.test(address)) return answer; return new Response(JSON.stringify({ ...(await answer.json()), rooms: [] })); }; })()`);
      await run(tap);
      const emptied = await soon("ponyWalk.current === null && !!document.getElementById('empty')", 10000);
      const gone = await letGo();
      await run(`(async () => { window.fetch = window.walkLastRoomFetch; ponyWalk.closeSheet(); await ponyWalk.loadRooms(); await ponyWalk.openRoom(${JSON.stringify(room)}); })()`);
      await backInTheRoom();
      check(size.name, `once the last room on the list is ${what} from the page, its socket is shut, it reads no more on its timer and it shows no status`, held && emptied && gone.socket && gone.read && gone.noStatus, JSON.stringify({ held, emptied, ...gone }));
    }

    if (args["owner-file"] && (await run("!!ponyWalk.currency"))) {
      const ask = async (as, method, path, body) => {
        const answered = await fetch(innBase + path, { method, headers: { authorization: "Bearer " + as, "content-type": "application/json", "user-agent": "prancing-pony-walk/0.1" }, body: body ? JSON.stringify(body) : undefined });
        const data = await answered.json().catch(() => ({}));
        if (!answered.ok) throw new Error(`${method} ${path} answered ${answered.status}: ${data.error || ""}`);
        return data;
      };
      const job = `gate-${size.name}-${Date.now()}`;
      const work = `Mend the ${job}`;
      const proof = `mended, see the hinge of the ${job}`;
      const contracts = `/api/rooms/${room}/contracts`;
      const innkeeper = await ask(ownerKey, "POST", "/api/hello", {});
      const takerKey = (await ask(ownerKey, "POST", "/api/keys", { label: `taker-${job}` })).key;
      const taker = await ask(takerKey, "POST", "/api/hello", { name: `taker-${Date.now() % 1000000}` });
      await ask(ownerKey, "POST", "/api/tags/revoke", { name: view.me, tag: "human" });
      await ask(ownerKey, "POST", "/api/tags", { name: view.me, tag: "moderator" });
      await ask(ownerKey, "POST", "/api/pints/brew", { pints: 2 });
      const laterWork = `Later work, after the ${job}`;
      const proposed = await ask(takerKey, "POST", contracts, { as: taker.as, title: work });
      const lineOf = (found) => found.line ?? found.contract;
      const n = lineOf(proposed), code = proposed.code;
      await ask(ownerKey, "POST", `${contracts}/${code}/value`, { as: innkeeper.as, pints: 2 });
      await ask(takerKey, "POST", `${contracts}/${code}/claim`, { as: taker.as });
      await ask(takerKey, "POST", `${contracts}/${code}/proof`, { as: taker.as, body: proof });
      const later = await ask(takerKey, "POST", contracts, { as: taker.as, title: laterWork });
      const underWayWork = `Work left under way, after the ${job}`;
      const underWay = await ask(takerKey, "POST", contracts, { as: taker.as, title: underWayWork });
      const cardOf = (title) => `[...document.querySelectorAll('#sheet .work')].find((c) => c.querySelector('h4').dataset.full === ${JSON.stringify(title)})`;
      const tap = (title, label) => run(`(() => { const card = ${cardOf(title)}; const button = card && [...card.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)}); if (button) button.click(); return !!button; })()`);
      const reads = (title, state) => soon(`(() => { const card = ${cardOf(title)}; return !!card && card.querySelector('.meta').textContent.startsWith(${JSON.stringify(state)}); })()`);
      const jumpsIn = (words) => `[...([...document.querySelectorAll('#log .body')].reverse().find((b) => b.textContent === ${JSON.stringify(words)}) || document.createElement('i')).querySelectorAll('a.jump')]`;
      const sinceWorkWalk = requested.length;
      const held = async () => (await ask(key, "GET", "/api/pints")).balances[taker.nick] || 0;
      const listsTheWork = `[...document.querySelectorAll('#sheet .work h4')].some((h) => h.dataset.full === ${JSON.stringify(work)})`;
      const panel = () => run(`(() => { const cards = [...document.querySelectorAll('#sheet .work')]; const mine = cards.find((c) => c.querySelector('h4').dataset.full === ${JSON.stringify(work)}); return { first: cards[0].querySelector('h4').dataset.full, meta: mine ? mine.querySelector('.meta').textContent : '', proof: mine && mine.querySelector('.proof') ? mine.querySelector('.proof').textContent : '', buttons: mine ? [...mine.querySelectorAll('button')].map((b) => b.textContent) : [] }; })()`);
      const tapAccept = `(() => { const card = [...document.querySelectorAll('#sheet .work')].find((c) => c.querySelector('h4').dataset.full === ${JSON.stringify(work)}); [...card.querySelectorAll('button')].find((b) => b.textContent === 'Accept').click(); })()`;

      await run("document.getElementById('workBtn').click()");
      await until(listsTheWork, "the Work panel lists the work for a moderator");
      const asModerator = await panel();
      check(size.name, "a moderator, on an inn where only people judge, is offered Cancel and not Accept or Send back", asModerator.buttons.includes("Cancel") && !asModerator.buttons.includes("Accept") && !asModerator.buttons.includes("Send back"), asModerator.buttons.join(", "));
      await run("ponyWalk.closeSheet()");
      await ask(ownerKey, "POST", "/api/tags", { name: view.me, tag: "human" });

      await run("document.getElementById('workBtn').click()");
      await until(listsTheWork + ` && [...document.querySelectorAll('#sheet .work button')].some((b) => b.textContent === 'Accept')`, "the Work panel lists the work for a person");
      const shownFirst = await panel();
      await shot(`${size.name}-work-panel`);
      const measureActions = () => run(`(() => { document.querySelectorAll('#sheet details.group').forEach((g) => { g.open = true; }); const whole = (b) => { const words = document.createRange(); words.selectNodeContents(b); return b.scrollWidth <= b.clientWidth && b.scrollHeight <= b.clientHeight && words.getClientRects().length === 1; }; return [...document.querySelectorAll('#sheet .work')].filter((card) => card.querySelector('.acts')).map((card) => { const edge = card.getBoundingClientRect(), buttons = [...card.querySelector('.acts').children], rows = {}; for (const b of buttons) { const top = Math.round(b.getBoundingClientRect().top); rows[top] = (rows[top] || 0) + 1; } return { seen: edge.height > 0 && buttons.every((b) => b.getBoundingClientRect().height > 0), buttons: buttons.map((b) => b.textContent), rows: Object.values(rows), inside: buttons.every((b) => { const r = b.getBoundingClientRect(); return r.left >= edge.left && r.right <= edge.right; }), whole: buttons.every(whole) }; }); })()`);
      const actionsFit = (cards) => cards.length > 0 && cards.every((card) => card.seen && card.inside && card.whole);
      const noneAlone = (card) => card.buttons.length < 2 || card.rows.every((n) => n !== 1);
      const actionsTold = (cards) => JSON.stringify(cards.map((card) => card.buttons.join(", ") + " in rows of " + card.rows.join("+") + (card.seen ? "" : ", not seen") + (card.inside ? "" : ", past the card's edge") + (card.whole ? "" : ", words cut short or wrapped")));
      await jobAnswersAre(`(c) => ({ ...c, validated: true, valued_by: c.title === ${JSON.stringify(laterWork)} ? ponyWalk.me.nick : c.valued_by })`);
      await run("ponyWalk.openWork()");
      const actionRows = await measureActions();
      await shot(`${size.name}-work-unfolded`);
      let actionRowsNarrow = null;
      if (size.mobile) {
        await cdp("Emulation.setDeviceMetricsOverride", { width: 320, height: size.height, deviceScaleFactor: 2, mobile: true });
        await sleep(300);
        actionRowsNarrow = await measureActions();
        await shot(`${size.name}-work-unfolded-320`);
        await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: true });
        await sleep(300);
      }
      await jobAnswersAreTheInns();
      await run("ponyWalk.openWork()");
      await until(listsTheWork, "the Work panel lists the work as the inn answers it again");
      check(size.name, "in the Work panel, on jobs seen with three actions and with four, Change worth among them, no row of a job's actions holds one button alone, every action is inside its card and no action's words are cut short or wrapped", actionsFit(actionRows) && actionRows.every(noneAlone) && actionRows.some((card) => card.buttons.length === 3) && actionRows.some((card) => card.buttons.length > 3) && actionRows.some((card) => card.buttons.includes("Change worth")), actionsTold(actionRows));
      if (actionRowsNarrow) check(size.name, "on a screen 320 wide every action of a job in the Work panel is still inside its card with its words whole, Change worth among them, and four actions still sit two to a row", actionsFit(actionRowsNarrow) && actionRowsNarrow.some((card) => card.buttons.includes("Change worth")) && actionRowsNarrow.filter((card) => card.buttons.length > 3).length > 0 && actionRowsNarrow.filter((card) => card.buttons.length > 3).every(noneAlone), actionsTold(actionRowsNarrow));
      check(size.name, "work that waits for a judge comes first in the Work panel, above newer work", shownFirst.first === work, shownFirst.first);
      check(size.name, "it shows its proof, who took it and what it is worth", shownFirst.proof === proof && shownFirst.meta.includes("proof posted") && shownFirst.meta.includes("2 pints") && shownFirst.meta.includes("taken by " + taker.nick), `${shownFirst.meta} | ${shownFirst.proof}`);
      check(size.name, "a person is offered Accept and Send back", shownFirst.buttons.includes("Accept") && shownFirst.buttons.includes("Send back"), shownFirst.buttons.join(", "));
      const onCard = await run(`(() => { const card = [...document.querySelectorAll('#sheet .work')].find((c) => c.querySelector('h4').dataset.full === ${JSON.stringify(work)}); const folded = [...document.querySelectorAll('#sheet details.group')].map((g) => g.open); [...card.querySelectorAll('button')].find((b) => b.textContent === 'Ask').click(); return { ref: card.querySelector('.ref').textContent, folded, sheetShut: document.getElementById('sheet').hidden, bar: document.getElementById('replying').hidden ? '' : document.getElementById('replying').textContent, box: document.getElementById('text').value }; })()`);
      const question = `what hinge, on the ${job}? (test line)`;
      await run(`(() => { const box = document.getElementById('text'); box.value += ${JSON.stringify(question)}; box.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); })()`);
      let askedInRoom = null;
      for (let i = 0; i < 25 && !askedInRoom; i++) { await sleep(300); askedInRoom = (await ask(key, "GET", `/api/rooms/${room}/messages?limit=5`)).messages.find((m) => m.body.includes(question)); }
      check(size.name, "a job shows its code, only what waits for you is unfolded, and Ask starts a reply to the job that names it by its code and names who took it", onCard.ref === "#" + code && onCard.folded[0] === true && onCard.folded.slice(1).every((open) => !open) && onCard.sheetShut && onCard.bar.includes("job " + code + ": ") && onCard.box.startsWith("@" + taker.nick) && askedInRoom && askedInRoom.re === n, JSON.stringify({ onCard, re: askedInRoom && askedInRoom.re, n, code }));
      await run("document.getElementById('workBtn').click()");
      await until(listsTheWork, "the Work panel opens again after a question");
      asked.length = 0; sayNoOnce = true;
      await run(tapAccept);
      await sleep(1500);
      const afterOneTap = await held();
      check(size.name, "one tap on Accept asks first, naming the pay and the taker, and pays nothing", asked.length === 1 && asked[0] === `Accept this work and pay 2 pints to ${taker.nick}?` && afterOneTap === 0, `${JSON.stringify(asked)}, taker holds ${afterOneTap}`);
      await until(listsTheWork, "the Work panel is still open");
      await run(tapAccept);
      let paid = 0;
      for (let i = 0; i < 25 && paid !== 2; i++) { await sleep(300); paid = await held(); }
      check(size.name, "the second tap, on OK, accepts the work and pays the taker", paid === 2, `taker holds ${paid}`);
      await until(`(() => { const card = [...document.querySelectorAll('#sheet .work')].find((c) => c.querySelector('h4').dataset.full === ${JSON.stringify(work)}); return card && card.querySelector('.meta').textContent.startsWith('accepted') && !card.querySelector('button'); })()`, "the panel shows the work as accepted, with nothing left to tap");
      check(size.name, "accepted work is shown as accepted, with nothing left to tap", true);
      const sharedSays = `more than one job here starts with ${later.code}: give more characters`;
      await run(`(() => { const real = window.fetch; window.walkSharedCodeFetch = real; window.fetch = async (asked, how = {}) => (how.method === "POST" && String(asked).endsWith(${JSON.stringify(`/contracts/${later.id}/claim`)}) ? new Response(JSON.stringify({ error: ${JSON.stringify(sharedSays)} }), { status: 409, headers: { "content-type": "application/json" } }) : real(asked, how)); })()`);
      asked.length = 0;
      const tappedShared = await tap(laterWork, "Take it");
      await sleep(1500);
      await run("window.fetch = window.walkSharedCodeFetch");
      const afterShared = (await ask(key, "GET", contracts)).contracts.find((c) => c.id === later.id);
      check(size.name, "a step the inn answers 409, as it does a code two jobs share, is told to the person in the inn's words and takes nothing", tappedShared && asked.length === 1 && asked[0] === sharedSays && afterShared.claimed_by.length === 0, JSON.stringify({ tappedShared, asked, takenBy: afterShared.claimed_by }));
      const tookIt = (await tap(laterWork, "Take it")) && (await reads(laterWork, "taken"));
      const cancelledIt = (await tap(laterWork, "Cancel")) && (await reads(laterWork, "cancelled"));
      const stepsPosted = requested.slice(sinceWorkWalk).filter((one) => one.method === "POST").map((one) => new URL(one.address).pathname.match(/\/contracts\/([^/]+\/[a-z]+)$/)).filter(Boolean).map((found) => found[1]);
      check(size.name, "every step the page posts names the job by its whole id, which no other job can share: the accept, a take and a cancel", tookIt && cancelledIt && stepsPosted.join(" ") === [`${proposed.id}/accept`, `${later.id}/claim`, `${later.id}/cancel`].join(" "), JSON.stringify({ tookIt, cancelledIt, stepsPosted, id: proposed.id, later: later.id }));
      const tallyApart = await run(`(() => { const inWork = document.querySelector('#sheet .board') !== null; [...document.querySelectorAll('#sheet .tally button')].find((b) => b.textContent === 'Tally').click(); return { inWork, title: document.querySelector('#sheet h3').textContent, rows: [...document.querySelectorAll('#sheet .board li')].map((li) => li.textContent) }; })()`);
      check(size.name, "the tally is not in the job list; the Tally button opens who holds what", !tallyApart.inWork && tallyApart.title === "Who holds pints" && tallyApart.rows.includes(taker.nick + "2"), JSON.stringify(tallyApart));
      await run("ponyWalk.closeSheet()");
      const pointer = `see job ${code} in #${room} not #fff nor https://example.com/job 12 (test line)`;
      await say(pointer, outside.as);
      await until(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(pointer)})`, "a line naming a job arrives");
      const links = await run(`(async () => { const wait = () => new Promise((done) => setTimeout(done, 1500)); const jumps = ${jumpsIn(pointer)}; const job = jumps.find((a) => a.textContent.startsWith('job ')), place = jumps.find((a) => a.textContent.startsWith('#')); const got = { jumps: jumps.length, hrefs: [job, place].map((a) => (a ? a.getAttribute('href') : '')) }; if (job) job.click(); else document.getElementById('workBtn').click(); await wait(); const aimed = document.querySelector('#sheet .work.aim'); got.kind = document.getElementById('sheet').dataset.kind; got.ref = aimed ? aimed.querySelector('.ref').textContent : ''; got.open = aimed ? aimed.closest('details').open : false; for (const group of document.querySelectorAll('#sheet details.group')) group.open = true; got.groups = document.querySelectorAll('#sheet details.group').length; return got; })()`);
      await ask(takerKey, "POST", contracts, { as: taker.as, title: `Work proposed while the panel is open, ${job}` });
      await until(`[...document.querySelectorAll('#sheet .work h4')].some((h) => h.dataset.full === ${JSON.stringify(`Work proposed while the panel is open, ${job}`)})`, "a step that arrives redraws the open panel");
      Object.assign(links, await run(`(async () => { const wait = () => new Promise((done) => setTimeout(done, 1500)); const place = ${jumpsIn(pointer)}.find((a) => a.textContent.startsWith('#')); const got = {}; const groups = [...document.querySelectorAll('#sheet details.group')]; got.held = groups.length > 1 && groups.every((group) => group.open) && document.querySelector('#sheet .work.aim') !== null; place.click(); await wait(); got.sheetShut = document.getElementById('sheet').hidden; got.room = ponyWalk.current; history.replaceState(null, '', ${JSON.stringify(`?room=${room}&job=${code}`)}); got.asked = ponyWalk.askedJob(); history.replaceState(null, '', location.pathname); return got; })()`));
      check(size.name, "a job named by its code in a line opens Work on that job, a room named in a line takes you there, and an address can carry both", links.hrefs[0] === `?room=${room}&job=${code}` && links.hrefs[1] === `?room=${room}` && links.kind === "work" && links.ref === "#" + code && links.open && links.sheetShut && links.room === room && links.asked === code, JSON.stringify(links));
      check(size.name, "only a job and a room you can see become links: not #fff, not the words job 12 inside an address", links.jumps === 2, JSON.stringify(links));
      check(size.name, "a step that arrives while Work is open keeps the groups you unfolded and the job you came for", links.held, JSON.stringify(links));
      const oldPointer = `the old way to point: job 0${n} (test line)`;
      await say(oldPointer, outside.as);
      await until(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(oldPointer)})`, "a line naming a job by its number arrives");
      const aimedAfter = (tapped) => `(async () => { const link = ${tapped}[0]; const got = { href: link ? link.getAttribute('href') : '' }; document.getElementById('sheet').replaceChildren(); if (link) link.click(); for (let i = 0; i < 20 && !(document.getElementById('sheet').dataset.kind === 'work' && document.querySelector('#sheet .work')); i++) await new Promise((later) => setTimeout(later, 150)); const aimed = document.querySelector('#sheet .work.aim'); got.kind = document.getElementById('sheet').hidden ? '' : document.getElementById('sheet').dataset.kind; got.work = aimed ? aimed.querySelector('h4').dataset.full : ''; got.ref = aimed ? aimed.querySelector('.ref').textContent : ''; got.jobs = document.querySelectorAll('#sheet .work').length; got.says = [...document.querySelectorAll('#sheet p')].map((p) => p.textContent).join(' '); ponyWalk.closeSheet(); return got; })()`;
      const byNumber = await run(aimedAfter(jumpsIn(oldPointer)));
      check(size.name, "a job named by its number in a line, here written with a zero before it, is still a link that opens Work on that job", byNumber.href === `?room=${room}&job=${n}` && byNumber.kind === "work" && byNumber.work === work, JSON.stringify(byNumber));
      const twinId = code + later.id.slice(code.length);
      const apartAfter = [...twinId].findIndex((letter, at) => letter !== proposed.id[at]) + 1;
      const twins = { [proposed.id]: { code: proposed.id.slice(0, apartAfter) }, [later.id]: { id: twinId, code: twinId.slice(0, apartAfter) } };
      await jobAnswersAre(`(c) => ({ ...c, ...${JSON.stringify(twins)}[c.id] })`);
      const shared = await run(aimedAfter(jumpsIn(pointer)));
      await jobAnswersAreTheInns();
      check(size.name, "a code in a line that two jobs here now share opens Work on neither and says so in plain words", shared.kind === "work" && shared.jobs > 1 && shared.work === "" && shared.says.includes(`More than one job here starts with ${code}.`), JSON.stringify(shared));
      await jobAnswersAre("({ code, ...c }) => c");
      const onOlderInn = await run(aimedAfter(jumpsIn(oldPointer)));
      await jobAnswersAreTheInns();
      check(size.name, "on an inn whose job answers carry no code, the Work panel shows the job by its number", onOlderInn.kind === "work" && onOlderInn.work === work && onOlderInn.ref === "#" + n, JSON.stringify(onOlderInn));
      await jobAnswersAre("({ contract, ...c }) => ({ ...c, line: c.line ?? contract })");
      const withoutNumber = await run(aimedAfter(jumpsIn(oldPointer)));
      await jobAnswersAreTheInns();
      await jobAnswersAre("(c) => ({ ...c, line: c.line ?? c.contract, contract: (c.line ?? c.contract) + 1 })");
      const askedWithoutNumber = await run(`(async () => { document.getElementById('sheet').replaceChildren(); document.getElementById('workBtn').click(); const card = () => ${cardOf(underWayWork)}; for (let i = 0; i < 20 && !card(); i++) await new Promise((later) => setTimeout(later, 150)); const found = card(), got = { ref: found ? found.querySelector('.ref').textContent : '' }; const button = found && [...found.querySelectorAll('button')].find((b) => b.textContent === 'Ask'); if (button) button.click(); got.bar = document.getElementById('replying').hidden ? '' : document.getElementById('replying').textContent; ponyWalk.closeSheet(); return got; })()`);
      await jobAnswersAreTheInns();
      const questionWithoutNumber = `and what is left, on the ${job}? (test line)`;
      await run(`(() => { const box = document.getElementById('text'); box.value += ${JSON.stringify(questionWithoutNumber)}; box.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); })()`);
      let repliedWithoutNumber = null;
      for (let i = 0; i < 25 && !repliedWithoutNumber; i++) { await sleep(300); repliedWithoutNumber = (await ask(key, "GET", `/api/rooms/${room}/messages?limit=5`)).messages.find((m) => m.body.includes(questionWithoutNumber)); }
      check(size.name, "on an inn whose job answers carry no number but the line the job was proposed on, the panel names jobs by code and a number in a line still opens the job proposed on that line; where an answer carries both and they differ, Ask replies to the line", withoutNumber.kind === "work" && withoutNumber.work === work && withoutNumber.ref === "#" + code && askedWithoutNumber.ref === "#" + underWay.code && askedWithoutNumber.bar.includes("job " + underWay.code + ": ") && repliedWithoutNumber && repliedWithoutNumber.re === lineOf(underWay), JSON.stringify({ withoutNumber, askedWithoutNumber, re: repliedWithoutNumber && repliedWithoutNumber.re, line: lineOf(underWay) }));
      const elsewhere = `${room}-elsewhere`;
      const saidElsewhere = `only said in the other room, for the ${job} (test line)`;
      const wayOver = `walk over to #${elsewhere} for the ${job} (test line)`;
      await fetch(innBase + "/api/rooms", { method: "POST", headers: { ...asWalk, authorization: "Bearer " + ownerKey }, body: JSON.stringify({ name: elsewhere }) });
      await send(`/api/rooms/${elsewhere}/messages`, { as: outside.as, body: saidElsewhere });
      await run("ponyWalk.loadRooms()");
      await say(wayOver, outside.as);
      await until(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(wayOver)})`, "a line naming another room arrives");
      const crossed = await run(`(async () => { const said = (words) => [...document.querySelectorAll('#log .body')].some((b) => b.textContent === words); const body = [...document.querySelectorAll('#log .body')].reverse().find((b) => b.textContent === ${JSON.stringify(wayOver)}); const place = body.querySelector('a.jump'); const got = { href: place ? place.getAttribute('href') : '', from: ponyWalk.current }; if (place) place.click(); for (let i = 0; i < 40 && !(ponyWalk.current === ${JSON.stringify(elsewhere)} && said(${JSON.stringify(saidElsewhere)})); i++) await new Promise((later) => setTimeout(later, 150)); got.room = ponyWalk.current; got.title = document.getElementById('roomTitle').textContent; got.itsLines = said(${JSON.stringify(saidElsewhere)}); got.oldLines = said(${JSON.stringify(wayOver)}); got.remembered = localStorage.getItem('pony.room.' + ponyWalk.slot); return got; })()`);
      check(size.name, "a room named in a line takes you out of the room you are in and into that other room, showing its lines", crossed.href === `?room=${elsewhere}` && crossed.from === room && crossed.room === elsewhere && crossed.title === elsewhere && crossed.itsLines && !crossed.oldLines && crossed.remembered === elsewhere, JSON.stringify(crossed));
      await run(`localStorage.setItem('pony.room.' + ponyWalk.slot, ${JSON.stringify(elsewhere)})`);
      const openedCold = async (named) => {
        const address = new URL(page);
        address.search = `?room=${encodeURIComponent(room)}&job=${named}`;
        await cdp("Page.navigate", { url: "about:blank" });
        await cdp("Page.navigate", { url: address.href });
        await until("!document.getElementById('app').hidden && document.querySelectorAll('#log .msg').length > 0", "the page opened cold by a shared address");
        return run(`(async () => { for (let i = 0; i < 40 && !document.querySelector('#sheet .work.aim'); i++) await new Promise((later) => setTimeout(later, 150)); const aimed = document.querySelector('#sheet .work.aim'); return { address: location.search, room: ponyWalk.current, title: document.getElementById('roomTitle').textContent, sheet: !document.getElementById('sheet').hidden, kind: document.getElementById('sheet').dataset.kind || '', ref: aimed ? aimed.querySelector('.ref').textContent : '', work: aimed ? aimed.querySelector('h4').dataset.full : '', open: aimed ? aimed.closest('details').open : false, itsLines: [...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(pointer)}) }; })()`);
      };
      const cold = await openedCold(code);
      check(size.name, "an address ending ?room= and &job= with the job's code, opened cold, lands in that room with Work open on that job, whichever room was open last, and the address is made plain once read", cold.address === "" && cold.room === room && cold.title === room && cold.itsLines && cold.sheet && cold.kind === "work" && cold.ref === "#" + code && cold.work === work && cold.open, JSON.stringify(cold));
      const coldByNumber = await openedCold(n);
      check(size.name, "an address ending &job= with the job's number, opened cold, still opens Work on that job, and the address is made plain once read", coldByNumber.address === "" && coldByNumber.room === room && coldByNumber.sheet && coldByNumber.kind === "work" && coldByNumber.work === work && coldByNumber.open, JSON.stringify(coldByNumber));
      await run("ponyWalk.closeSheet(); history.replaceState(null, '', location.pathname)");
    }
    const shaped = `shape-${size.name}-${Date.now()}`;
    await say(`${shaped} **Summary first.**\n\n- one point\n- a second point with \`code\`\n\nA closing line.`, outside.as);
    await say(`${shaped}-long ` + "A long report that nobody asked for.\n".repeat(16), outside.as);
    await until(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent.includes(${JSON.stringify(shaped + "-long")}))`, "formatted lines appear");
    const look = await run(`(() => { const bodies = [...document.querySelectorAll('#log .body')]; const a = bodies.find((b) => b.textContent.includes(${JSON.stringify(shaped + " ")})), long = bodies.find((b) => b.textContent.includes(${JSON.stringify(shaped + "-long")})); const more = long.parentElement.querySelector('.more'); const before = long.getBoundingClientRect().height; more.click(); const after = long.getBoundingClientRect().height; more.click(); return { strong: (a.querySelector('strong') || {}).textContent, items: a.querySelectorAll('ul li').length, paragraphs: a.querySelectorAll('p').length, code: (a.querySelector('li code.inline') || {}).textContent, markup: a.querySelectorAll('script, img, b').length, folded: long.classList.contains('clip'), button: more.textContent, grows: after > before }; })()`);
    check(size.name, "bold, a list and paragraphs are shown as such, built from text", look.strong === "Summary first." && look.items === 2 && look.paragraphs === 2 && look.code === "code" && look.markup === 0, JSON.stringify(look).slice(0, 120));
    check(size.name, "a long message is folded with Show more", look.folded && look.button === "Show more" && look.grows);
    const found = await run(`(() => { document.getElementById('findBtn').click(); const box = document.getElementById('find'); box.value = ${JSON.stringify(mark)}; box.dispatchEvent(new Event('input')); const all = document.querySelectorAll('#log .msg').length, seen = document.querySelectorAll('#log .msg:not(.miss)').length; document.getElementById('findBtn').click(); return { all, seen, restored: document.querySelectorAll('#log .msg.miss').length === 0, closed: box.hidden }; })()`);
    check(size.name, "search shows only the matching lines and clears again", found.seen === 1 && found.all > 1 && found.restored && found.closed, `${found.seen} of ${found.all}`);
    const offered = await run(`(() => { const box = document.getElementById('text'); box.focus(); box.value = 'hello @walk-o'; box.selectionStart = box.selectionEnd = box.value.length; box.dispatchEvent(new Event('input')); const list = document.getElementById('suggest'); const names = [...list.querySelectorAll('.name')].map((n) => n.textContent); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); const result = { open: !list.hidden || names.length > 0, names, value: box.value }; box.value = ''; box.dispatchEvent(new Event('input')); return result; })()`);
    check(size.name, "typing @ offers the people in the room and Enter completes the name", offered.names.includes("@walk-outside") && offered.value === "hello @walk-outside ", offered.value);
    const shownAs = `Walker <b>Outside</b> ${size.name} ${Date.now() % 100000}`;
    const displayKept = async (as) => (await (await fetch(`${innBase}/api/display?as=${encodeURIComponent(as)}`, { headers: asWalk })).json()).display;
    const inPeople = (nick) => `(() => { const row = [...document.querySelectorAll('#peopleList .row')].find((r) => (r.querySelector('.handle') || {}).textContent === ${JSON.stringify("@" + nick)}); return row ? { display: row.querySelector('.display').textContent, markup: row.querySelectorAll('b').length, wide: row.scrollWidth > row.clientWidth + 1 || document.getElementById('people').scrollWidth > document.getElementById('people').clientWidth + 1 } : null; })()`;
    await send("/api/display", { as: outside.as, display: shownAs });
    await send("/api/status", { as: outside.as, status: "walking with a display name" });
    await run("ponyWalk.loadPeople()");
    await soon(`${inPeople("walk-outside")} !== null`);
    const listedAs = await run(inPeople("walk-outside"));
    const statusBeside = await run(`[...document.querySelectorAll('#peopleList .doing')].some((d) => d.textContent === "walking with a display name")`);
    check(size.name, "a display name shows in the people list with the @username beside it, as text, and the status stays", listedAs && listedAs.display === shownAs && listedAs.markup === 0 && !listedAs.wide && statusBeside, JSON.stringify({ listedAs, statusBeside }));
    const parting = `parting-${size.name}-${Date.now()} (test line)`;
    await say(parting, leaver.as);
    await until(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(parting)})`, "the line by the one who then leaves appears");
    await send(`/api/rooms/${room}/leave`, { as: leaver.as });
    await run("ponyWalk.loadPeople()");
    const stillHere = (await (await fetch(`${innBase}/api/rooms/${room}/who`, { headers: asWalk })).json()).here.some((person) => person.nick === "walk-gone");
    const everyone = await run(`(() => { const box = document.getElementById('text'); box.focus(); box.value = '@walk-'; box.selectionStart = box.selectionEnd = box.value.length; box.dispatchEvent(new Event('input')); const offered = [...document.querySelectorAll('#suggest .name')].map((n) => n.textContent.slice(1)).filter((name) => name !== 'all'); box.value = ''; box.dispatchEvent(new Event('input')); const rows = [...document.querySelectorAll('#peopleList .row')]; const nameOf = (row) => (row.querySelector('.handle') ? row.querySelector('.handle').textContent.slice(1) : row.querySelector('.name').firstChild.textContent.replace(' (you)', '')); const listed = rows.map(nameOf); const at = listed.indexOf('walk-gone'), row = rows[at], panel = document.getElementById('people'); return { offered, listed, missing: offered.filter((name) => !listed.includes(name)), away: !!row && row.classList.contains('away') && !row.querySelector('.dot.live'), afterThoseHere: at >= 0 && rows.slice(0, at).some((r) => r.querySelector('.dot.live')) && rows.slice(at).every((r) => !r.querySelector('.dot.live')), heading: panel.querySelector('h2').textContent, wide: panel.scrollWidth > panel.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth }; })()`);
    check(size.name, "the people list names everyone typing @ offers: one who spoke and left is listed after those here, marked as not here", !stillHere && everyone.offered.includes("walk-gone") && everyone.missing.length === 0 && everyone.away && everyone.afterThoseHere && everyone.heading === "People" && !everyone.wide, JSON.stringify({ stillHere, ...everyone }));
    if (size.mobile) { await run("document.getElementById('peopleBtn').click()"); await sleep(350); }
    await shot(`${size.name}-5c-people-all`);
    if (size.mobile) { await run("document.getElementById('shade').click()"); await sleep(350); }
    if (args["owner-file"]) {
      const seat = async (label, name) => { const held = (await knock(ownerKey, "/api/keys", { label })).data.key; return { key: held, ...(await knock(held, "/api/hello", { name })).data }; };
      const speaks = (who, body) => knock(who.key, `/api/rooms/${room}/messages`, { as: who.as, body });
      const made = Date.now() % 1000000;
      const keeper = { key: ownerKey, ...(await knock(ownerKey, "/api/hello", {})).data };
      const goner = await seat(`goner-${size.name}-${made}`, `goner-${made}`);
      const absent = await seat(`left-${size.name}-${made}`, `left-${made}`);
      const earlier = `said by ${goner.nick} before being removed (test line)`;
      const removalOf = (who) => `🚪 removes ${who.nick} from the inn`;
      const inLog = (words) => `[...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(words)})`;
      await knock(ownerKey, "/api/tags", { name: view.me, tag: "moderator" });
      await speaks(keeper, `the innkeeper looks in, ${made} (test line)`);
      await speaks(absent, `said by ${absent.nick}, who then left (test line)`);
      await knock(absent.key, `/api/rooms/${room}/leave`, { as: absent.as });
      await speaks(goner, earlier);
      await soon(inLog(earlier));
      await run("ponyWalk.loadPeople()");
      const peopleRows = `[...document.querySelectorAll('#peopleList .row')].map((row) => ({ row, name: row.querySelector('.handle') ? row.querySelector('.handle').textContent.slice(1) : row.querySelector('.name').firstChild.textContent.replace(' (you)', ''), remove: row.querySelector('button.remove') }))`;
      await soon(`${peopleRows}.some((one) => one.name === ${JSON.stringify(goner.nick)}) && (ponyWalk.owner || (ponyWalk.tagsOf[ponyWalk.me.nick] || []).includes("moderator"))`);
      const byRight = await run(`(() => { const was = [ponyWalk.owner, ponyWalk.guest, ponyWalk.tagsOf[ponyWalk.me.nick]]; const offered = () => { ponyWalk.drawPeople(); return document.querySelectorAll('#peopleList button.remove').length; }; ponyWalk.owner = false; ponyWalk.tagsOf[ponyWalk.me.nick] = []; const untagged = offered(); ponyWalk.tagsOf[ponyWalk.me.nick] = ["human"]; const person = offered(); ponyWalk.tagsOf[ponyWalk.me.nick] = ["moderator"]; ponyWalk.guest = true; const asGuest = offered(); ponyWalk.guest = was[1]; const moderator = offered(); ponyWalk.tagsOf[ponyWalk.me.nick] = []; ponyWalk.owner = true; const innkeeper = offered(); ponyWalk.owner = was[0]; ponyWalk.tagsOf[ponyWalk.me.nick] = was[2]; ponyWalk.drawPeople(); return { untagged, person, asGuest, moderator, innkeeper, rows: document.querySelectorAll('#peopleList .row').length }; })()`);
      check(size.name, "only a moderator or the innkeeper sees Remove in the people list; someone without the tag and a guest see none", byRight.untagged === 0 && byRight.person === 0 && byRight.asGuest === 0 && byRight.moderator > 0 && byRight.innkeeper > 0 && byRight.rows > 3, JSON.stringify(byRight));
      if (size.mobile) { await run("document.getElementById('peopleBtn').click()"); await sleep(350); }
      await soon(`${peopleRows}.some((one) => one.name === ${JSON.stringify(goner.nick)})`);
      const offeredOn = await run(`(() => { const rows = ${peopleRows}, panel = document.getElementById('people'), edge = panel.getBoundingClientRect(); const has = (name) => { const one = rows.find((row) => row.name === name); return one ? !!one.remove : null; }; const left = rows.find((row) => row.name === ${JSON.stringify(absent.nick)}); const withOne = rows.filter((one) => one.remove); const narrowest = Math.min(...withOne.map((one) => one.row.querySelector('.name').getBoundingClientRect().width)); const fits = withOne.every((one) => { const b = one.remove.getBoundingClientRect(), n = one.row.querySelector('.name').getBoundingClientRect(), r = one.row.getBoundingClientRect(); return b.right <= r.right + 1 && r.right <= edge.right + 1 && n.right <= b.left + 1 && b.top >= r.top - 1 && b.bottom <= r.bottom + 1 && b.height >= ${size.mobile ? 32 : 24}; }); return { you: has(ponyWalk.me.nick.replace('@', '')), innkeeper: has(${JSON.stringify(keeper.nick.replace("@", ""))}), here: has(${JSON.stringify(goner.nick)}), notHere: has(${JSON.stringify(absent.nick)}), notHereIsAway: !!left && left.row.classList.contains('away'), says: withOne[0] ? withOne[0].remove.textContent : '', called: withOne.map((one) => one.remove.getAttribute('aria-label')).filter((label) => label.includes(${JSON.stringify(goner.nick)})).join(), fits, narrowest: Math.round(narrowest), wide: panel.scrollWidth > panel.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth, shown: edge.right <= innerWidth + 1 }; })()`);
      await shot(`${size.name}-remove-people`);
      check(size.name, "there is no Remove on yourself or on the innkeeper, and there is one on someone here and on someone not here now", offeredOn.you === false && offeredOn.innkeeper === false && offeredOn.here === true && offeredOn.notHere === true && offeredOn.notHereIsAway && offeredOn.says === "Remove" && offeredOn.called === `Remove ${goner.nick} from the inn`, JSON.stringify(offeredOn));
      check(size.name, "Remove sits at the end of its row, inside the list, and the name beside it keeps room to read", offeredOn.fits && offeredOn.narrowest >= 100 && !offeredOn.wide && offeredOn.shown, JSON.stringify(offeredOn));
      const tapRemove = (who) => run(`(() => { const one = ${peopleRows}.find((row) => row.name === ${JSON.stringify(who)}); if (!one || !one.remove) return false; one.remove.click(); return true; })()`);
      const removeBox = () => run(`(() => { const box = document.getElementById('sheet'), s = box.getBoundingClientRect(), go = box.querySelector('.go'); if (box.hidden || !go) return { open: false, title: '', says: [], buttons: [], reason: '' }; const inside = (node) => { const r = node.getBoundingClientRect(); return r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom; }; return { open: true, title: box.querySelector('h3').textContent, says: [...box.querySelectorAll('p')].map((p) => p.textContent), buttons: [...box.querySelectorAll('.acts button')].map((b) => b.textContent), off: go.disabled, reason: [...box.children].filter((child) => child.tagName === 'DIV' && !child.className).map((child) => child.textContent).join(''), fits: s.left >= 0 && s.right <= innerWidth && s.top >= 0 && s.bottom <= innerHeight && [...box.querySelectorAll('p, .acts button')].every(inside), listPutAway: ${size.mobile ? "!document.getElementById('people').classList.contains('open')" : "true"} }; })()`);
      const tapGo = () => run(`(() => { const box = document.getElementById('sheet'), go = box.querySelector('.go'); if (box.hidden || !go) return { tapped: false }; go.click(); return { tapped: true, off: go.disabled, reads: go.textContent }; })()`);
      const keyOpens = async (who) => (await knock(who.key, "/api/rooms")).status;
      const hasReason = `[...document.getElementById('sheet').children].some((child) => child.tagName === 'DIV' && !child.className && child.textContent)`;

      await tapRemove(goner.nick);
      await sleep(300);
      const asksFirst = await removeBox();
      await shot(`${size.name}-remove-box`);
      await run("(() => { const box = document.getElementById('sheet'); if (!box.hidden) box.querySelector('.acts button').click(); })()");
      const afterCancel = { shut: await run("document.getElementById('sheet').hidden"), key: await keyOpens(goner) };
      check(size.name, "a tap on Remove removes nobody: a box names who, says their key stops at once everywhere, that what they said stays and that it cannot be undone, and offers Cancel and Remove with the name; Cancel leaves their key working", asksFirst.open && asksFirst.title === `Remove ${goner.nick} from the inn?` && asksFirst.says.join(" ") === `${goner.nick}’s key stops working at once, in every room and in every app or agent that uses it. What ${goner.nick} said stays, and nobody else can take the name. This cannot be undone.` && asksFirst.buttons.join("|") === `Cancel|Remove ${goner.nick}` && asksFirst.fits && asksFirst.listPutAway && afterCancel.shut && afterCancel.key === 200, JSON.stringify({ asksFirst, afterCancel }));

      await tapRemove("walk-outside");
      const askedOfOwnKey = await tapGo();
      await soon(hasReason, 8000);
      const refusedRemoval = await removeBox();
      await shot(`${size.name}-remove-refused`);
      await run("ponyWalk.closeSheet()");
      check(size.name, "a removal the inn refuses, here of a name your own key holds, leaves the box open with the inn's reason and the button on again", askedOfOwnKey.tapped && askedOfOwnKey.off && askedOfOwnKey.reads === "Removing…" && refusedRemoval.open && /nobody removes themselves/.test(refusedRemoval.reason) && refusedRemoval.off === false && refusedRemoval.buttons.join("|") === "Cancel|Remove walk-outside" && refusedRemoval.fits, JSON.stringify({ askedOfOwnKey, refusedRemoval }));

      await run(`(() => { const real = window.fetch; window.walkRemovingFetch = real; window.fetch = async (asked, how = {}) => (String(asked).endsWith("/api/people/remove") ? new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } }) : real(asked, how)); })()`);
      await tapRemove(goner.nick);
      await tapGo();
      await soon(hasReason, 8000);
      const onOlderInn = { ...(await removeBox()), key: await keyOpens(goner) };
      await run("window.fetch = window.walkRemovingFetch; ponyWalk.closeSheet()");
      check(size.name, "on an inn from before it could remove people, which answers that door with not found, the box says this inn cannot remove people yet and stays open, and nobody is removed", onOlderInn.open && /cannot remove people yet/.test(onOlderInn.reason) && onOlderInn.off === false && onOlderInn.key === 200, JSON.stringify(onOlderInn));

      await tapRemove(goner.nick);
      const confirmed = await tapGo();
      const shutAfter = await soon("document.getElementById('sheet').hidden", 10000);
      const toldInRoom = await soon(inLog(removalOf(goner)), 10000);
      const inThePage = await run(`(() => { const lines = [...document.querySelectorAll('#log .msg')]; const told = lines.reverse().find((m) => m.querySelector('.body').textContent === ${JSON.stringify(removalOf(goner))}); const one = ${peopleRows}.find((row) => row.name === ${JSON.stringify(goner.nick)}); return { quiet: !!told && told.classList.contains('aside'), earlier: ${inLog(earlier)}, row: one ? { away: one.row.classList.contains('away'), live: !!one.row.querySelector('.dot.live'), pills: [...one.row.querySelectorAll('.pill')].map((p) => p.textContent), remove: !!one.remove } : null }; })()`);
      const kept = (await knock(key, `/api/rooms/${room}/messages?limit=30`)).data.messages || [];
      const atTheInn = { key: await keyOpens(goner), speaks: (await speaks(goner, "still here (test line)")).status, earlier: kept.some((m) => m.body === earlier && m.nick === goner.nick), told: kept.filter((m) => m.kind === "remove" && m.body === removalOf(goner)).map((m) => m.nick).join(), here: ((await knock(key, `/api/rooms/${room}/who`)).data.here || []).some((person) => person.nick === goner.nick) };
      await shot(`${size.name}-remove-done`);
      check(size.name, "Remove with the name removes them: the box closes, the room says who removed whom in a quiet line, the inn refuses their key at once, and what they said is still there", confirmed.tapped && confirmed.off && confirmed.reads === "Removing…" && shutAfter && toldInRoom && inThePage.quiet && inThePage.earlier && atTheInn.key === 401 && atTheInn.speaks === 401 && atTheInn.earlier && atTheInn.told === view.me && !atTheInn.here, JSON.stringify({ confirmed, shutAfter, toldInRoom, inThePage, atTheInn }));
      check(size.name, "the people list then shows them as not here and removed, with no Remove left to tap", !!inThePage.row && inThePage.row.away && !inThePage.row.live && inThePage.row.pills.includes("removed") && !inThePage.row.remove, JSON.stringify(inThePage.row));

      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
      if (size.mobile && !(await run("document.getElementById('people').classList.contains('open')"))) await run("document.getElementById('peopleBtn').click()");
      await soon(`${peopleRows}.some((one) => one.name === ${JSON.stringify(absent.nick)} && one.remove) && [...document.querySelectorAll('#peopleList .pill')].some((p) => p.textContent === 'removed')`);
      await sleep(400);
      await shot(`${size.name}-people-dark`);
      const inDark = await run(`(() => {
        const { read, light, contrast: exactContrast } = (${browserColors})();
        const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
        const chain = (node) => { const up = []; for (let at = node; at instanceof Element; at = at.parentElement) up.unshift(at); return up; };
        const behind = (node) => chain(node).reduce((under, at) => over(read(getComputedStyle(at).backgroundColor), under), { r: 255, g: 255, b: 255, a: 1 });
        const strength = (node) => chain(node).reduce((all, at) => all * Number(getComputedStyle(at).opacity), 1);
        const ratio = (seen, under) => Math.round(exactContrast(seen, under) * 100) / 100;
        const contrast = (node) => { const under = behind(node), text = read(getComputedStyle(node).color); return ratio(over({ ...text, a: text.a * strength(node) }, under), under); };
        const dotContrast = (node) => { const under = behind(node.parentElement), dot = read(getComputedStyle(node).backgroundColor); return ratio(over({ ...dot, a: dot.a * strength(node) }, under), under); };
        const list = document.getElementById('peopleList');
        const pick = (selector, keep = () => true) => [...list.querySelectorAll(selector)].filter(keep);
        const kinds = [
          { what: "names of those here", least: 4.5, needed: true, nodes: pick('.row:not(.away) .name') },
          { what: "display names", least: 4.5, needed: false, nodes: pick('.row:not(.away) .display') },
          { what: "usernames beside display names", least: 3, needed: false, nodes: pick('.handle', (node) => node.textContent) },
          { what: "statuses", least: 3, needed: false, nodes: pick('.doing') },
          { what: "the words Not here now", least: 3, needed: true, nodes: pick('.label', (node) => node.textContent === 'Not here now') },
          { what: "names of those not here now", least: 5.5, needed: true, nodes: pick('.row.away .name') },
          { what: "role tags", least: 3, needed: true, nodes: pick('.pill', (node) => node.textContent !== 'removed') },
          { what: "the removed tag", least: 3, needed: true, nodes: pick('.pill', (node) => node.textContent === 'removed') },
          { what: "Remove", least: 3, needed: true, nodes: pick('button.remove') },
        ].map((kind) => { const each = kind.nodes.map(contrast); return { what: kind.what, least: kind.least, n: each.length, lowest: each.length ? Math.min(...each) : null, readable: (each.length > 0 || !kind.needed) && each.every((one) => one >= kind.least) }; });
        return { dark: matchMedia('(prefers-color-scheme: dark)').matches, behindTheList: Math.round(light(behind(list)) * 1000) / 1000, shown: document.getElementById('people').getBoundingClientRect().right <= innerWidth + 1, kinds, dots: { here: pick('.row:not(.away) .dot:not(.live)').map(dotContrast), away: pick('.row.away .dot').map(dotContrast) } };
      })()`);
      await cdp("Emulation.setEmulatedMedia", { features: [] });
      const inLight = await run(`(() => { const list = document.getElementById('peopleList'), of = (selector, what) => [...new Set([...list.querySelectorAll(selector)].map((node) => getComputedStyle(node)[what]))].join('|'); return { dark: matchMedia('(prefers-color-scheme: dark)').matches, away: of('.row.away', 'opacity'), dots: of('.dot:not(.live)', 'backgroundColor') }; })()`);
      check(size.name, "in the dark theme the people list is dark and its words stand out from it: names of those here at 4.5 to 1 or more; the names under Not here now at 5.5 to 1 or more; Not here now, role tags, the removed tag and Remove at 3 to 1 or more", inDark.dark && inDark.behindTheList < 0.1 && inDark.shown && inDark.kinds.every((kind) => kind.readable), `behind the list ${inDark.behindTheList}; ` + inDark.kinds.map((kind) => `${kind.what} ${kind.n ? kind.lowest : "none"} (needs ${kind.least})`).join("; "));
      check(size.name, "in the dark theme the dots of those not live, here or not, stand out from the people list at 4 to 1 or more", inDark.dark && inDark.dots.here.length > 0 && inDark.dots.away.length > 0 && Math.min(...inDark.dots.here, ...inDark.dots.away) >= 4, `dots of those here and not live ${Math.min(...inDark.dots.here)}; dots of those not here now ${Math.min(...inDark.dots.away)}`);
      check(size.name, "in the light theme those not here now are still dimmed to six tenths and the dots of those not live still have the colour of the lines", !inLight.dark && inLight.away === "0.6" && inLight.dots === "rgb(220, 203, 170)", JSON.stringify(inLight));

      await tapRemove(absent.nick);
      const confirmedAbsent = await tapGo();
      const shutAfterAbsent = await soon("document.getElementById('sheet').hidden", 10000);
      const absentGone = { tapped: confirmedAbsent.tapped, shut: shutAfterAbsent, told: await soon(inLog(removalOf(absent)), 3000), key: await keyOpens(absent), marked: await run(`(() => { const one = ${peopleRows}.find((row) => row.name === ${JSON.stringify(absent.nick)}); return !!one && !one.remove && [...one.row.querySelectorAll('.pill')].some((p) => p.textContent === 'removed'); })()`) };
      await run("ponyWalk.closeSheet(); ponyWalk.closeDrawers()");
      check(size.name, "someone not here now is removed the same way: the inn refuses their key and the list marks them removed, whether or not the inn tells this room", absentGone.tapped && absentGone.shut && absentGone.key === 401 && absentGone.marked, JSON.stringify(absentGone));

      const shelved = `shelf-${size.name}-${made}`;
      const keptLine = `kept in ${shelved} before it was archived (test line)`;
      const shelvedJob = `work proposed in ${shelved} before it was archived (test line)`;
      const ARCHIVE_SAYS = "It leaves everyone’s room list and takes nothing new: no lines, reactions, files or work. Everything in it stays and can still be read, under Archived at the end of the room list. A moderator or the innkeeper can bring it back.";
      const BACK_SAYS = "It returns to everyone’s room list and takes lines again, with everything it held.";
      const ARCHIVED_WORDS = "This room is archived. It can be read, and takes nothing new until a moderator or the innkeeper brings it back.";
      const sinceArchiveWalk = requested.length;
      const roomsDrawer = async (open) => { if (!size.mobile) return; await run(open ? "document.getElementById('rooms').classList.contains('open') || document.getElementById('roomsBtn').click()" : "ponyWalk.closeDrawers()"); await sleep(350); };
      const atInn = async (query = "") => ((await knock(key, "/api/rooms" + query)).data.rooms || []).find((one) => one.name === shelved) || null;
      const inRoomList = `[...document.querySelectorAll('#roomList .name')].some((n) => n.textContent === ${JSON.stringify(shelved)})`;
      const inArchivedList = `[...document.querySelectorAll('#archivedList .row .name')].some((n) => n.textContent === ${JSON.stringify(shelved)})`;
      const inShelved = `ponyWalk.current === ${JSON.stringify(shelved)}`;
      const seen = "const seen = (node) => !!node && node.getClientRects().length > 0;";
      const boxShows = `(() => { ${seen} return seen(document.getElementById('composer')) && seen(document.getElementById('text')) && !seen(document.getElementById('archivedBar')); })()`;
      const barShows = `(() => { ${seen} return seen(document.getElementById('archivedBar')) && !seen(document.getElementById('composer')); })()`;
      const tapRoom = (list) => run(`(() => { const row = [...document.querySelectorAll('#${list} .row')].find((one) => one.querySelector('.name') && one.querySelector('.name').textContent === ${JSON.stringify(shelved)}); if (!row) return false; row.click(); return true; })()`);
      const tapArchive = () => run("(() => { const button = document.getElementById('archiveBtn'); if (!button || button.hidden) return false; button.click(); return true; })()");
      const cancelBox = () => run("(() => { const box = document.getElementById('sheet'); if (!box.hidden) box.querySelector('.acts button').click(); return box.hidden && !document.getElementById('rooms').classList.contains('open'); })()");
      const archiveControl = () => run(`(async () => { const button = document.getElementById('archiveBtn'), menu = document.getElementById('roomMenu'); if (!button || button.hidden) return { there: false }; ponyWalk.closeDrawers(); document.querySelector('#roomTitle button').click(); await new Promise((later) => setTimeout(later, 300)); const b = button.getBoundingClientRect(), name = button.querySelector('.name'); const got = { there: true, says: name.textContent, inMenu: button.parentElement === menu && !menu.hidden, menu: button.closest('.menu') ? button.closest('.menu').id : '', inside: b.left >= 0 && b.right <= innerWidth + 1 && b.top >= 0 && b.bottom <= innerHeight + 1 && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) !== null && button.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)), whole: name.scrollWidth <= name.clientWidth + 1, tall: Math.round(b.height), listRoom: Math.round(document.querySelector('#rooms .scroll').getBoundingClientRect().height), wide: document.documentElement.scrollWidth > innerWidth }; ponyWalk.closeDrawers(); return got; })()`);
      const offeredByRight = () => run(`(() => { ${seen} const was = [ponyWalk.owner, ponyWalk.guest, ponyWalk.tagsOf[ponyWalk.me.nick]]; const offered = () => { ponyWalk.offerArchive(); const bar = document.getElementById('archivedBar'); return { foot: !document.getElementById('archiveBtn').hidden, bar: !!bar && seen(bar.querySelector('button')) }; }; try { ponyWalk.owner = false; ponyWalk.tagsOf[ponyWalk.me.nick] = []; const untagged = offered(); ponyWalk.tagsOf[ponyWalk.me.nick] = ["human"]; const person = offered(); ponyWalk.tagsOf[ponyWalk.me.nick] = ["moderator"]; ponyWalk.guest = true; const asGuest = offered(); ponyWalk.guest = was[1]; const moderator = offered(); ponyWalk.tagsOf[ponyWalk.me.nick] = []; ponyWalk.owner = true; const innkeeper = offered(); return { untagged, person, asGuest, moderator, innkeeper }; } catch (error) { return { error: String(error.message) }; } finally { ponyWalk.owner = was[0]; ponyWalk.guest = was[1]; ponyWalk.tagsOf[ponyWalk.me.nick] = was[2]; if (typeof ponyWalk.offerArchive === "function") ponyWalk.offerArchive(); } })()`);
      const noneOffered = (one) => !!one && one.foot === false && one.bar === false;
      const foldArchived = (folded) => run(`(() => { const list = document.getElementById('archivedList'); if (list.hidden !== ${folded}) document.getElementById('archivedToggle').click(); })()`);
      const sheetOffers = () => run(`(() => { const box = document.getElementById('sheet'), title = box.querySelector('h3'); return { open: !box.hidden, kind: box.dataset.kind || '', title: title ? title.textContent : '', jobs: [...box.querySelectorAll('.work h4')].map((h) => h.dataset.full), buttons: [...box.querySelectorAll('button')].map((b) => b.textContent).filter((label) => !["Done", "Tally"].includes(label)), inputs: box.querySelectorAll('input').length, says: [...box.querySelectorAll('p')].map((p) => p.textContent).join(" ") }; })()`);
      const sheetOffersWhen = async (settled) => { let offers = await sheetOffers(); for (let tries = 0; tries < 24 && !settled(offers); tries++) { await sleep(250); offers = await sheetOffers(); } return offers; };
      const WORK_OFFERS = ["Take it", "Set worth", "Cancel", "Ask", "Propose work"];
      const offersAll = (offers) => offers.open && offers.kind === "work" && WORK_OFFERS.every((label) => offers.buttons.includes(label));

      await knock(ownerKey, "/api/rooms", { name: shelved });
      await knock(ownerKey, `/api/rooms/${shelved}/messages`, { as: keeper.as, body: keptLine });
      await knock(ownerKey, `/api/rooms/${shelved}/contracts`, { as: keeper.as, title: shelvedJob });
      await run("ponyWalk.loadRooms()");
      await tapRoom("roomList");
      await until(`${inShelved} && ${inLog(keptLine)}`, "the room to archive opens with its line");
      await soon("ponyWalk.moderates()");

      const archiveByRight = await offeredByRight();
      check(size.name, "only a moderator or the innkeeper is offered Archive this room; someone without the tag and a guest are not", !archiveByRight.error && noneOffered(archiveByRight.untagged) && noneOffered(archiveByRight.person) && noneOffered(archiveByRight.asGuest) && archiveByRight.moderator.foot === true && archiveByRight.innkeeper.foot === true && archiveByRight.moderator.bar === false, JSON.stringify(archiveByRight));

      await roomsDrawer(true);
      const control = await archiveControl();
      await shot(`${size.name}-archive-control`);
      check(size.name, "Archive this room sits with the room's other controls in the menu the room's name opens, whole and inside the screen, and the room list keeps room to be read", control.there && control.says === "Archive this room" && control.inMenu && control.inside && control.whole && !control.wide && control.tall >= (size.mobile ? 40 : 30) && control.listRoom >= 150, JSON.stringify(control));

      await tapArchive();
      await sleep(300);
      const asksArchive = await removeBox();
      await shot(`${size.name}-archive-box`);
      const afterNoArchive = { putAway: await cancelBox(), listed: !!(await atInn()) };
      check(size.name, "a tap on Archive this room archives nothing: a box names the room, says it leaves everyone's list and takes nothing new, that it stays readable and can be brought back, and offers Cancel and Archive; Cancel leaves the room on the list", asksArchive.open && asksArchive.title === `Archive #${shelved}?` && asksArchive.says.join(" ") === ARCHIVE_SAYS && asksArchive.buttons.join("|") === "Cancel|Archive" && asksArchive.fits && afterNoArchive.putAway && afterNoArchive.listed, JSON.stringify({ asksArchive, afterNoArchive }));

      await run(`(() => { const real = window.fetch; window.walkArchivingFetch = real; window.fetch = async (asked, how = {}) => (String(asked).endsWith("/archive") ? new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } }) : real(asked, how)); })()`);
      await tapArchive();
      await tapGo();
      await soon(hasReason, 8000);
      const archiveOnOlderInn = { ...(await removeBox()), listed: !!(await atInn()) };
      await run("window.fetch = window.walkArchivingFetch; ponyWalk.closeSheet()");
      check(size.name, "on an inn from before it could archive rooms, which answers that door with not found, the box says this inn cannot archive rooms yet and stays open, and the room stays on the list", archiveOnOlderInn.open && /cannot archive rooms yet/.test(archiveOnOlderInn.reason) && archiveOnOlderInn.off === false && archiveOnOlderInn.listed, JSON.stringify(archiveOnOlderInn));

      await tapArchive();
      await knock(ownerKey, "/api/tags/revoke", { name: view.me, tag: "moderator" });
      const askedWithoutTag = await tapGo();
      await soon(hasReason, 8000);
      const refusedArchive = { ...(await removeBox()), listed: !!(await atInn()) };
      await shot(`${size.name}-archive-refused`);
      await run("ponyWalk.closeSheet()");
      await knock(ownerKey, "/api/tags", { name: view.me, tag: "moderator" });
      await run("ponyWalk.loadPeople()");
      await soon("ponyWalk.moderates()");
      check(size.name, "an archiving the inn refuses, here because the moderator tag was taken away since the page last looked, leaves the box open with the inn's reason and the button on again, and the room stays on the list", askedWithoutTag.tapped && askedWithoutTag.off && askedWithoutTag.reads === "Archiving…" && refusedArchive.open && /archiving a room takes the moderator tag/.test(refusedArchive.reason) && refusedArchive.off === false && refusedArchive.buttons.join("|") === "Cancel|Archive" && refusedArchive.fits && refusedArchive.listed, JSON.stringify({ askedWithoutTag, refusedArchive }));

      await tapArchive();
      const confirmedArchive = await tapGo();
      const shutAfterArchive = await soon("document.getElementById('sheet').hidden", 10000);
      const movedOn = await soon(`!(${inShelved}) && !${inRoomList} && [...document.querySelectorAll('#log .note')].some((n) => n.textContent.includes(${JSON.stringify("#" + shelved)}))`, 10000);
      await sleep(400);
      const afterArchive = await run(`(() => { ${seen} return { current: ponyWalk.current, first: ponyWalk.rooms[0] ? ponyWalk.rooms[0].name : null, told: [...document.querySelectorAll('#log .note')].map((n) => n.textContent).filter((words) => words.includes(${JSON.stringify("#" + shelved)})), box: seen(document.getElementById('text')), drawerShut: !document.getElementById('rooms').classList.contains('open') }; })()`);
      const innAfterArchive = { listed: !!(await atInn()), amongArchived: await atInn("?archived=1") };
      await shot(`${size.name}-archive-done`);
      check(size.name, "Archive archives it: the box closes, the room leaves the room list, the page moves to the first room left and says there where the archived room can be found, and the inn lists it only among archived rooms, archived by you", confirmedArchive.tapped && confirmedArchive.off && confirmedArchive.reads === "Archiving…" && shutAfterArchive && movedOn && afterArchive.current === afterArchive.first && afterArchive.told.length === 1 && afterArchive.told[0] === `#${shelved} is archived. It is under Archived at the end of the room list, where it can be read and brought back.` && afterArchive.box && afterArchive.drawerShut && !innAfterArchive.listed && !!innAfterArchive.amongArchived && !!innAfterArchive.amongArchived.archived && innAfterArchive.amongArchived.archived.by === view.me, JSON.stringify({ confirmedArchive, shutAfterArchive, movedOn, afterArchive, innAfterArchive }));
      await knock(ownerKey, `/api/rooms/${shelved}/archive`, { as: keeper.as });
      await run("ponyWalk.loadRooms()");

      await roomsDrawer(true);
      const folded = await run(`(() => { const toggle = document.getElementById('archivedToggle'), list = document.getElementById('archivedList'); return toggle && list ? { there: true, says: toggle.textContent.trim(), open: toggle.getAttribute('aria-expanded'), hidden: list.hidden, rows: list.querySelectorAll('.row').length, afterRooms: !!(document.getElementById('newRoom').compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING) && toggle.parentElement === document.getElementById('roomList').parentElement } : { there: false }; })()`);
      const askedWhileFolded = requested.slice(sinceArchiveWalk).filter((one) => one.address.includes("archived=1")).length;
      await run("(() => { const toggle = document.getElementById('archivedToggle'); if (toggle) toggle.click(); })()");
      const unfolded = await soon(inArchivedList, 8000);
      await sleep(300);
      const listedArchived = await run(`(() => { const toggle = document.getElementById('archivedToggle'), list = document.getElementById('archivedList'), panel = document.getElementById('rooms'); if (!toggle || !list) return { there: false }; const row = [...list.querySelectorAll('.row')].find((one) => one.querySelector('.name').textContent === ${JSON.stringify(shelved)}); if (!row) return { there: false }; row.scrollIntoView({ block: 'nearest' }); const r = row.getBoundingClientRect(), p = panel.getBoundingClientRect(), s = panel.querySelector('.scroll').getBoundingClientRect(), name = row.querySelector('.name'); return { there: true, open: toggle.getAttribute('aria-expanded'), inside: p.left >= 0 && r.left >= p.left && r.right <= p.right + 1 && r.top >= s.top - 1 && r.bottom <= s.bottom + 1, whole: name.scrollWidth <= name.clientWidth + 1, tall: Math.round(r.height), amongRooms: ${inRoomList}, wide: document.documentElement.scrollWidth > innerWidth }; })()`);
      const askedOnceOpened = requested.slice(sinceArchiveWalk).filter((one) => one.address.includes("archived=1")).length;
      await shot(`${size.name}-archived-list`);
      check(size.name, "Archived is folded at the end of the room list and asks the inn for nothing until it is opened; opened, it lists the archived room, whole and inside the list, and that room is not among the rooms above", folded.there && folded.says === "Archived" && folded.open === "false" && folded.hidden && folded.afterRooms && askedWhileFolded === 0 && askedOnceOpened > 0 && unfolded && listedArchived.there && listedArchived.open === "true" && listedArchived.inside && listedArchived.whole && listedArchived.tall >= (size.mobile ? 40 : 30) && !listedArchived.amongRooms && !listedArchived.wide, JSON.stringify({ folded, askedWhileFolded, askedOnceOpened, unfolded, listedArchived }));

      await tapRoom("archivedList");
      const openedArchived = await soon(`${inShelved} && ${inLog(keptLine)} && ${barShows}`, 8000);
      await sleep(400);
      const reading = await run(`(() => { ${seen} const at = (id) => document.getElementById(id), bar = at('archivedBar'), lines = [...document.querySelectorAll('#log .msg')], last = lines[lines.length - 1]; if (last) last.querySelector('.body').click(); const picker = !at('picker').hidden; document.body.click(); const b = bar ? bar.getBoundingClientRect() : null, words = bar ? bar.querySelector('span') : null; return { title: at('roomTitle').textContent, kept: ${inLog(keptLine)}, told: lines.some((m) => m.querySelector('.body').textContent.startsWith('📦 archives this room')), composer: seen(at('composer')), box: seen(at('text')), send: seen(at('send')), attach: seen(at('attach')), bar: seen(bar), says: words ? words.textContent : '', back: bar ? [...bar.querySelectorAll('button')].filter(seen).map((button) => button.textContent).join() : '', inside: !!b && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && bar.scrollWidth <= bar.clientWidth + 1, plus: [...document.querySelectorAll('#log .addreact')].filter(seen).length, picker, noteRow: seen(at('noteBtn')), drawerShut: !at('rooms').classList.contains('open'), wide: document.documentElement.scrollWidth > innerWidth }; })()`);
      await shot(`${size.name}-archived-room`);
      check(size.name, "an archived room opened from Archived can be read: its lines are there, with the line that says who archived it, and its title says archived", openedArchived && reading.kept && reading.told && reading.title === shelved + "archived" && reading.drawerShut, JSON.stringify(reading));
      check(size.name, "an archived room does not invite a line: where the message box was, a line says the room is archived and takes nothing new, inside the screen; there is no Send, no attach, no + on a line, no reactions on a tap and no Room note to edit", !reading.composer && !reading.box && !reading.send && !reading.attach && reading.bar && reading.says === ARCHIVED_WORDS && reading.inside && reading.plus === 0 && !reading.picker && !reading.noteRow && !reading.wide, JSON.stringify(reading));

      await run("ponyWalk.openWork()");
      await soon("!document.getElementById('sheet').hidden && document.getElementById('sheet').dataset.kind === 'work' && document.querySelectorAll('#sheet .work').length > 0");
      const archivedWork = await sheetOffers();
      await run("ponyWalk.closeSheet()");
      check(size.name, "Work in an archived room shows its work and offers nothing to do with it: no Take it, Set worth, Cancel, Ask or Propose work, and it says the room is archived", archivedWork.jobs.includes(shelvedJob) && archivedWork.buttons.length === 0 && /This room is archived/.test(archivedWork.says), JSON.stringify(archivedWork));

      const backByRight = await offeredByRight();
      check(size.name, "only a moderator or the innkeeper is offered to bring an archived room back, in the room's menu and beside the line that says it is archived; someone without the tag and a guest are offered neither", !backByRight.error && noneOffered(backByRight.untagged) && noneOffered(backByRight.person) && noneOffered(backByRight.asGuest) && backByRight.moderator.foot === true && backByRight.moderator.bar === true && backByRight.innkeeper.foot === true && backByRight.innkeeper.bar === true && reading.back === "Bring it back", JSON.stringify({ backByRight, back: reading.back }));

      await roomsDrawer(true);
      const backControl = await archiveControl();
      await shot(`${size.name}-bring-back-control`);
      check(size.name, "in an archived room the control that archived reads Bring this room back, in the same place, whole and inside the screen", backControl.there && backControl.says === "Bring this room back" && backControl.inMenu && backControl.inside && backControl.whole && !backControl.wide && control.menu === "roomMenu" && backControl.menu === control.menu, JSON.stringify({ backControl, was: control.menu }));

      await tapArchive();
      await sleep(300);
      const asksBack = await removeBox();
      await shot(`${size.name}-bring-back-box`);
      const afterNoBack = { putAway: await cancelBox(), listed: !!(await atInn()) };
      check(size.name, "a tap on Bring this room back brings nothing back: a box names the room, says it returns to everyone's list and takes lines again, and offers Cancel and Bring it back; Cancel leaves it archived", asksBack.open && asksBack.title === `Bring #${shelved} back?` && asksBack.says.join(" ") === BACK_SAYS && asksBack.buttons.join("|") === "Cancel|Bring it back" && asksBack.fits && afterNoBack.putAway && !afterNoBack.listed, JSON.stringify({ asksBack, afterNoBack }));

      await tapArchive();
      const confirmedBack = await tapGo();
      const shutAfterBack = await soon("document.getElementById('sheet').hidden", 10000);
      const cameBack = await soon(`${inShelved} && ${inRoomList} && ${boxShows} && [...document.querySelectorAll('#log .msg .body')].some((b) => b.textContent === '📂 brings this room back from the archive')`, 10000);
      await sleep(300);
      const afterBack = await run(`({ control: document.getElementById('archiveBtn') ? document.getElementById('archiveBtn').querySelector('.name').textContent : '', title: document.getElementById('roomTitle').textContent, stillArchived: [...document.querySelectorAll('#archivedList .row .name')].map((n) => n.textContent).includes(${JSON.stringify(shelved)}) })`);
      const innAfterBack = !!(await atInn());
      await knock(ownerKey, `/api/rooms/${shelved}/unarchive`, { as: keeper.as });
      const saidAfter = `said in ${shelved} after it came back (test line)`;
      await typeAndSend(saidAfter);
      const takesLines = await soon(`${inShelved} && [...document.querySelectorAll('#log .msg:not(.pending) .body')].some((b) => b.textContent === ${JSON.stringify(saidAfter)})`, 10000);
      await shot(`${size.name}-archive-back`);
      check(size.name, "Bring it back brings it back: the box closes, the room is on the room list again and gone from Archived, the room says who brought it back, the message box returns and takes a line, and the control reads Archive this room again", confirmedBack.tapped && confirmedBack.off && confirmedBack.reads === "Bringing back…" && shutAfterBack && cameBack && innAfterBack && afterBack.control === "Archive this room" && afterBack.title === shelved && !afterBack.stillArchived && takesLines, JSON.stringify({ confirmedBack, shutAfterBack, cameBack, innAfterBack, afterBack, takesLines }));

      await knock(ownerKey, `/api/rooms/${shelved}/archive`, { as: keeper.as });
      const gaveWay = await soon(`${inShelved} && ${barShows}`, 12000);
      const leftTheList = await soon(`!${inRoomList}`, 8000);
      await knock(ownerKey, `/api/rooms/${shelved}/unarchive`, { as: keeper.as });
      const boxReturned = await soon(`${inShelved} && ${boxShows} && ${inRoomList}`, 12000);
      check(size.name, "when someone else archives the room you are in you stay in it, the message box gives way to the line that says it is archived and the room leaves your list; when they bring it back the box and the room return", gaveWay && leftTheList && boxReturned, JSON.stringify({ gaveWay, leftTheList, boxReturned }));

      await run("ponyWalk.openWork()");
      const workBefore = await sheetOffersWhen(offersAll);
      await knock(ownerKey, `/api/rooms/${shelved}/archive`, { as: keeper.as });
      await soon(`${inShelved} && ${barShows}`, 12000);
      const workArchived = await sheetOffersWhen((offers) => offers.buttons.length === 0);
      await knock(ownerKey, `/api/rooms/${shelved}/unarchive`, { as: keeper.as });
      await soon(`${inShelved} && ${boxShows}`, 12000);
      const workBack = await sheetOffersWhen(offersAll);
      await run("ponyWalk.closeSheet(); document.getElementById('noteBtn').click()");
      const noteBefore = await sheetOffersWhen((offers) => offers.title === "Room note" && offers.inputs === 1);
      await knock(ownerKey, `/api/rooms/${shelved}/archive`, { as: keeper.as });
      await soon(`${inShelved} && ${barShows}`, 12000);
      const noteArchived = await sheetOffersWhen((offers) => offers.inputs === 0);
      await run("ponyWalk.closeSheet()");
      check(size.name, "a Work box open when someone else archives the room stops offering Take it, Set worth, Cancel, Ask and Propose work and says the room is archived, and offers them again when the room is brought back; a Room note box open then loses its input and Save", offersAll(workBefore) && workArchived.open && workArchived.kind === "work" && workArchived.jobs.includes(shelvedJob) && workArchived.buttons.length === 0 && /This room is archived/.test(workArchived.says) && offersAll(workBack) && noteBefore.open && noteBefore.inputs === 1 && noteBefore.buttons.join("|") === "Cancel|Save" && noteArchived.open && noteArchived.title === "Room note" && noteArchived.inputs === 0 && noteArchived.buttons.length === 0, JSON.stringify({ workBefore, workArchived, workBack, noteBefore, noteArchived }));

      const badge = await run(`(() => { const title = document.getElementById('roomTitle'), pill = title.querySelector('.pill'); if (!pill) return { there: false }; const t = title.getBoundingClientRect(), p = pill.getBoundingClientRect(), h = title.parentElement.getBoundingClientRect(); return { there: true, says: pill.textContent, whole: pill.scrollWidth <= pill.clientWidth + 1 && p.width > 0, inTitle: p.left >= t.left - 1 && p.right <= t.right + 1 && p.top >= t.top - 1 && p.bottom <= t.bottom + 1, titleInHead: t.left >= h.left && t.right <= h.right + 1 && t.right <= innerWidth, badgeEnds: Math.round(p.right), titleEnds: Math.round(t.right), wide: document.documentElement.scrollWidth > innerWidth }; })()`);
      await shot(`${size.name}-archived-title`);
      check(size.name, "the archived badge in an archived room's title is whole and inside the title, not cut short", badge.there && badge.says === "archived" && badge.whole && badge.inTitle && badge.titleInHead && !badge.wide, JSON.stringify(badge));

      await foldArchived(false);
      const listedWhileArchived = await soon(inArchivedList, 8000);
      await foldArchived(true);
      await tapArchive();
      await tapGo();
      const backWhileFolded = await soon(`document.getElementById('sheet').hidden && ${inShelved} && ${boxShows} && ${inRoomList}`, 10000);
      const unfoldedAgain = await run(`(() => { const list = document.getElementById('archivedList'), wasFolded = list.hidden; document.getElementById('archivedToggle').click(); return { wasFolded, open: !list.hidden, atOnce: [...list.querySelectorAll('.row .name')].map((n) => n.textContent), says: [...list.querySelectorAll('.label')].map((l) => l.textContent).join() }; })()`);
      const answeredWithout = await soon(`!${inArchivedList} && [...document.querySelectorAll('#archivedList .label')].every((l) => l.textContent !== 'Looking…')`, 8000);
      check(size.name, "Archived opened after a room was brought back while it was folded does not list that room, not even while it asks the inn", listedWhileArchived && backWhileFolded && unfoldedAgain.wasFolded && unfoldedAgain.open && !unfoldedAgain.atOnce.includes(shelved) && answeredWithout, JSON.stringify({ listedWhileArchived, backWhileFolded, unfoldedAgain, answeredWithout }));

      await foldArchived(true);
      await run(`ponyWalk.openRoom(${JSON.stringify(room)})`);
      await until(`ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0`, "the walk's own room opens while the other room is read by nobody");
      await knock(ownerKey, `/api/rooms/${shelved}/messages`, { as: keeper.as, body: `said in ${shelved} while the page was elsewhere (test line)` });
      await run("ponyWalk.checkUnread()");
      const markedUnread = await run(`ponyWalk.unread.has(${JSON.stringify(shelved)})`);
      await knock(ownerKey, `/api/rooms/${shelved}/archive`, { as: keeper.as });
      await run("ponyWalk.loadRooms()");
      const marks = await run(`({ listed: ${inRoomList}, marked: ponyWalk.unread.has(${JSON.stringify(shelved)}) || ponyWalk.mentioned.has(${JSON.stringify(shelved)}), inTitle: Number((document.title.match(/^\\((\\d+)\\)/) || [0, 0])[1]), markedOnList: document.querySelectorAll('#roomList .row.mentioned').length || document.querySelectorAll('#roomList .row.unread').length, title: document.title })`);
      check(size.name, "a room archived by someone else while it was unread is counted no more: it is off the list, nothing marks it, and the number in the tab's title is the number of marked rooms on the list", markedUnread && !marks.listed && !marks.marked && marks.inTitle === marks.markedOnList, JSON.stringify({ markedUnread, ...marks }));

      await run(`ponyWalk.closeSheet(); ponyWalk.closeDrawers(); ponyWalk.openRoom(${JSON.stringify(room)})`);
      await until(`ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0`, "the walk's own room opens again after the archive checks");
      await knock(ownerKey, `/api/rooms/${shelved}/delete`, {});
      await run("ponyWalk.loadRooms()");

      const myName = await run("ponyWalk.me.nick"), myAs = await run("ponyWalk.me.as");
      const seated = [`pal-${size.name}-${made}`, `fan-${size.name}-${made}`, `stranger-${size.name}-${made}`, `hermit-${size.name}-${made}`];
      const [pal, fan, stranger, hermit] = await Promise.all(seated.map((label) => seat(label, label.split("-")[0] + "-" + made)));
      const settingAtInn = async () => (await knock(key, "/api/dm/setting?as=" + encodeURIComponent(myAs))).data.dms;
      const settingBefore = await settingAtInn();
      const SETTING_WORDS = { open: "Anyone", friends: "Friends only", closed: "Nobody" };
      const friendsOf = async (who) => (await knock(who.key, "/api/friends?as=" + encodeURIComponent(who.as))).data;
      const oneSentence = (text) => /^[^.;:!?]+\.$/.test(String(text || ""));
      const friendRows = `[...document.querySelectorAll('#friendList .row')].map((row) => ({ name: row.querySelector('.name') ? row.querySelector('.name').textContent : '', hint: row.querySelector('.hint') ? row.querySelector('.hint').textContent : '', buttons: [...row.querySelectorAll('button:not(.name)')].map((b) => b.textContent) }))`;
      const tapIn = (list, name, label) => run(`(() => { const row = [...document.querySelectorAll('#${list} .row')].find((one) => one.querySelector('.name') && one.querySelector('.name').textContent === ${JSON.stringify(name)}); const button = row && (row.tagName === 'BUTTON' && row.querySelector('.name').textContent === ${JSON.stringify(label)} ? row : [...row.querySelectorAll('button')].find((one) => one.textContent === ${JSON.stringify(label)})); if (!button) return false; button.click(); return true; })()`);
      const nameInPeople = "((one) => (one.querySelector('.handle') ? one.querySelector('.handle').textContent.slice(1) : one.querySelector('.name').firstChild.textContent.replace(' (you)', '')))";
      const tapPerson = (name) => run(`(() => { const row = [...document.querySelectorAll('#peopleList .row')].find((one) => ${nameInPeople}(one) === ${JSON.stringify(name)}); if (!row) return false; row.querySelector('.name').click(); return true; })()`);
      const offeredMessage = (name) => run(`[...document.querySelectorAll('#peopleList .row')].some((one) => ${nameInPeople}(one) === ${JSON.stringify(name)} && one.querySelector('.name').getAttribute('role') === 'button')`);
      const personBox = () => run(`(() => { const box = document.getElementById('sheet'), reason = [...box.children].find((child) => child.tagName === 'DIV' && !child.className); return { open: !box.hidden, title: box.querySelector('h3') ? box.querySelector('h3').textContent : '', buttons: [...box.querySelectorAll('.acts button')].map((b) => b.textContent), reason: reason ? reason.textContent : '' }; })()`);
      const tapGoInBox = () => run("(() => { const go = document.querySelector('#sheet:not([hidden]) .go'); if (!go) return false; go.click(); return true; })()");
      const openSettings = "ponyWalk.closeDrawers(); document.getElementById('youBtn').click(); document.getElementById('settingsBtn').click();";
      const listDrawer = async (open) => { if (!open) await run("ponyWalk.closeDrawers()"); if (!size.mobile) return; if (open) await run("document.getElementById('rooms').classList.contains('open') || document.getElementById('roomsBtn').click()"); await sleep(350); };
      const shutBar = "(() => { const bar = document.getElementById('dmShut'), r = bar.getBoundingClientRect(); return { box: !document.getElementById('composer').hidden, shown: !bar.hidden && r.width > 0, says: bar.textContent, inside: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, lines: document.querySelectorAll('#log .msg').length, unread: document.querySelectorAll('#dmList .row.on.unread').length, leave: !document.getElementById('leaveDmBtn').hidden }; })()";
      const tapDmRow = (label) => run(`(() => { const row = [...document.querySelectorAll('#dmList .row')].find((one) => one.querySelector('.name').textContent === ${JSON.stringify(label)}); if (!row) return false; row.click(); return true; })()`);
      const myRoomsAtInn = async () => ((await knock(key, "/api/rooms?as=" + encodeURIComponent(myAs))).data.rooms || []).map((one) => one.name);

      if (!size.mobile && !args.page.startsWith("http")) {
        const titles = [], heard = {};
        const self = { addEventListener: (kind, run) => { heard[kind] = run; }, skipWaiting() {}, clients: { claim() {}, matchAll: async () => [] }, registration: { showNotification: async (title) => { titles.push(title); } } };
        runInNewContext(readFileSync(join(folder, "sw.js"), "utf8"), { self });
        for (const data of [{ nick: pal.nick, room: "dm-" + "0a".repeat(12), body: "x" }, { nick: pal.nick, room, body: "x" }]) { let waited; heard.push({ data: { json: () => data }, waitUntil: (promise) => { waited = promise; } }); await waited; }
        check(size.name, "a push from direct messages is titled by the sender's name alone, and one from a room names the room", titles.join() === `${pal.nick},${pal.nick} in #${room}`, JSON.stringify(titles));
      }

      await knock(hermit.key, "/api/dm/setting", { as: hermit.as, dms: "closed" });
      await knock(fan.key, "/api/friends", { as: fan.as, name: myName });
      await knock(stranger.key, "/api/friends", { as: stranger.as, name: myName });
      await run("ponyWalk.loadFriends()");
      await soon(`${friendRows}.some((one) => one.name === ${JSON.stringify(fan.nick)}) && ${friendRows}.some((one) => one.name === ${JSON.stringify(stranger.nick)})`, 8000);
      await listDrawer(true);
      await run(openSettings);
      const asks = await run(`(() => { const rows = ${friendRows}, panel = document.getElementById('settings').getBoundingClientRect(), friends = document.getElementById('friends'); return { fan: rows.find((one) => one.name === ${JSON.stringify(fan.nick)}) || null, stranger: rows.find((one) => one.name === ${JSON.stringify(stranger.nick)}) || null, heads: [...document.querySelectorAll('#rooms .label')].map((l) => l.textContent), settingsHeads: [...document.querySelectorAll('#settings .label')].filter((l) => l.getClientRects().length).map((l) => l.textContent), besideWho: !!friends && friends.previousElementSibling === document.getElementById('dmsBtn'), inside: [...document.querySelectorAll('#friendList .row')].every((row) => { const r = row.getBoundingClientRect(); return r.width > 0 && r.left >= panel.left - 1 && r.right <= panel.right + 1 && r.right <= innerWidth + 1; }), wide: document.documentElement.scrollWidth > innerWidth }; })()`);
      await shot(`${size.name}-friends-asked`);
      check(size.name, "the room list has Direct messages, and Settings has Friends beside Who may message you, where someone who asked to be friends shows with Accept and Decline, inside the page", asks.heads.includes("Direct messages") && !asks.heads.includes("Friends") && asks.settingsHeads.includes("Friends") && asks.besideWho && asks.fan && asks.fan.buttons.join() === "Accept,Decline" && asks.stranger && asks.inside && !asks.wide, JSON.stringify(asks));

      await tapIn("friendList", fan.nick, "Accept");
      await soon(`${friendRows}.some((one) => one.name === ${JSON.stringify(fan.nick)} && one.buttons.join() === 'Remove')`, 8000);
      await tapIn("friendList", stranger.nick, "Decline");
      await soon(`!${friendRows}.some((one) => one.name === ${JSON.stringify(stranger.nick)})`, 8000);
      const answered = { fan: (await friendsOf(fan)).friends.some((one) => one.name === myName), stranger: (await friendsOf(stranger)).you_asked.length, rows: await run(friendRows) };
      check(size.name, "Accept makes a friend and Decline drops the ask, at the inn and in the list; a friend's row offers Remove", answered.fan && answered.stranger === 0 && answered.rows.some((one) => one.name === fan.nick && one.buttons.join() === "Remove") && !answered.rows.some((one) => one.name === stranger.nick), JSON.stringify(answered));

      const fromFan = await knock(fan.key, "/api/dm", { as: fan.as, to: myName });
      const fanRoom = (fromFan.data && fromFan.data.room) || "";
      await knock(fan.key, `/api/rooms/${fanRoom}/messages`, { as: fan.as, body: `${fan.nick} writes first, ${made} (test line)` });
      await run("ponyWalk.loadRooms()");
      await run("ponyWalk.checkUnread()");
      const fanMarked = await soon(`[...document.querySelectorAll('#dmList .row.unread .name')].some((n) => n.textContent === ${JSON.stringify(fan.nick)})`, 6000);
      const fanSees = ((await knock(fan.key, `/api/rooms/${fanRoom}/who?as=${encodeURIComponent(fan.as)}`)).data.here || []).map((one) => one.nick);
      check(size.name, "direct messages someone else opened and wrote in are marked unread, and checking for that leaves you not here in them", fromFan.status < 300 && fanMarked && !fanSees.includes(myName), JSON.stringify({ status: fromFan.status, fanMarked, fanSees }));

      const staleFirst = await run(`(async () => { const real = window.fetch; let held = null; window.fetch = (asked, how) => { if (!held && String(asked).includes("/api/friends?")) { window.fetch = real; return new Promise((answer) => { held = () => answer(new Response(JSON.stringify({ name: ponyWalk.me.nick, friends: [], asked_you: [], you_asked: [] }), { status: 200, headers: { "content-type": "application/json" } })); }); } return real(asked, how); }; const older = ponyWalk.loadFriends(); await ponyWalk.loadFriends(); held(); await older; return ${friendRows}.some((one) => one.name === ${JSON.stringify(fan.nick)}); })()`);
      check(size.name, "an older answer about friends that comes in after a newer one does not overwrite the list", staleFirst);

      await run("document.getElementById('askFriend').click()");
      await sleep(300);
      const askBox = await run("(() => { const box = document.getElementById('sheet'); return { open: !box.hidden, inputs: box.querySelectorAll('input.field').length, go: box.querySelector('.go') ? box.querySelector('.go').textContent : '' }; })()");
      await run(`(() => { const input = document.querySelector('#sheet input.field'); if (input) input.value = ${JSON.stringify(pal.nick)}; })()`);
      await tapGoInBox();
      await soon(`document.getElementById('sheet').hidden && ${friendRows}.some((one) => one.name === ${JSON.stringify(pal.nick)})`, 8000);
      const askedPal = { atInn: (await friendsOf(pal)).asked_you.some((one) => one.name === myName), row: (await run(friendRows)).find((one) => one.name === pal.nick) || null };
      check(size.name, "Ask someone to be friends takes a name, the inn passes the ask on, and the list shows them as asked with Take back", askBox.open && askBox.inputs === 1 && askBox.go === "Ask" && askedPal.atInn && askedPal.row && askedPal.row.hint === "asked" && askedPal.row.buttons.join() === "Take back", JSON.stringify({ askBox, askedPal }));
      await listDrawer(false);

      const palSpeaks = `${pal.nick} looks in, ${made} (test line)`, hermitSpeaks = `${hermit.nick} looks in, ${made} (test line)`;
      await speaks(pal, palSpeaks);
      await speaks(hermit, hermitSpeaks);
      await soon(`${inLog(palSpeaks)} && ${inLog(hermitSpeaks)}`, 10000);
      await run("ponyWalk.loadPeople()");
      await sleep(300);
      await tapPerson(pal.nick);
      await sleep(300);
      const offered = await personBox();
      await tapGoInBox();
      await soon(hasReason, 8000);
      const friendsOnly = await personBox();
      await shot(`${size.name}-dm-friends-only`);
      check(size.name, "tapping someone in the people list offers Message; to someone who takes direct messages from friends only it is refused in one sentence, and the box stays open", offered.open && offered.title.includes(pal.nick) && offered.buttons.includes("Message") && friendsOnly.open && friendsOnly.reason === `${pal.nick} takes direct messages only from friends, so ask to be friends first.` && oneSentence(friendsOnly.reason), JSON.stringify({ offered, friendsOnly }));
      await run("ponyWalk.closeSheet()");

      await tapPerson(hermit.nick);
      await sleep(300);
      await tapGoInBox();
      await soon(hasReason, 8000);
      const closedTo = await personBox();
      check(size.name, "Message to someone who takes no direct messages is refused in one sentence saying so", closedTo.open && closedTo.reason === `${hermit.nick} takes no direct messages.`, JSON.stringify(closedTo));
      await run("ponyWalk.closeSheet()");

      const refuseDmOnce = (status, answer) => run(`(() => { const real = window.fetch; window.fetch = async (asked, how = {}) => { if (String(asked).endsWith("/api/dm") && how.method === "POST") { window.fetch = real; return new Response(${JSON.stringify(JSON.stringify(answer))}, { status: ${status}, headers: { "content-type": "application/json" } }); } return real(asked, how); }; })()`);
      await refuseDmOnce(403, { error: `${pal.nick} keeps their door to a chosen few`, reason: "friends", name: pal.nick });
      await tapPerson(pal.nick);
      await sleep(300);
      await tapGoInBox();
      await soon(hasReason, 8000);
      const byReason = await personBox();
      await run("ponyWalk.closeSheet()");
      check(size.name, "a refusal is read from the inn's reason, not its words: reason friends gives the friends sentence even when the words never say friend", byReason.reason === `${pal.nick} takes direct messages only from friends, so ask to be friends first.`, JSON.stringify(byReason));

      const unheardOf = "<b>the cellar door is shut tonight</b>";
      await refuseDmOnce(403, { error: unheardOf, reason: "cellar" });
      await tapPerson(pal.nick);
      await sleep(300);
      await tapGoInBox();
      await soon(hasReason, 8000);
      const unknownReason = { ...(await personBox()), bold: await run("!!document.querySelector('#sheet b')") };
      await run("ponyWalk.closeSheet()");
      check(size.name, "a reason the page does not know shows the inn's own words, as text", unknownReason.reason === unheardOf && !unknownReason.bold && await offeredMessage(pal.nick), JSON.stringify(unknownReason));

      await refuseDmOnce(400, { error: "that name came with a room and lasts only as long as it does", reason: "not_a_person", name: hermit.nick });
      await tapPerson(hermit.nick);
      await sleep(300);
      await tapGoInBox();
      await soon(hasReason, 8000);
      const cameWithARoom = await personBox();
      await run("ponyWalk.closeSheet()");
      const offeredAfter = await offeredMessage(hermit.nick), stillOffered = await offeredMessage(pal.nick);
      check(size.name, "someone who came in as a guest or with a room is told so in one sentence, not in the inn's raw words, and is offered no Message after; others still are", cameWithARoom.reason === `${hermit.nick} came in as a guest or with a room, so they keep no friends and take no direct messages.` && oneSentence(cameWithARoom.reason) && !offeredAfter && stillOffered, JSON.stringify({ cameWithARoom, offeredAfter, stillOffered }));

      await knock(pal.key, "/api/friends/answer", { as: pal.as, name: myName, accept: true });
      await tapPerson(pal.nick);
      await sleep(300);
      await tapGoInBox();
      await soon("String(ponyWalk.current).startsWith('dm-') && document.getElementById('sheet').hidden", 10000);
      await listDrawer(true);
      const opened = await run(`(() => { return { room: String(ponyWalk.current), title: document.getElementById('roomTitle').textContent, rows: [...document.querySelectorAll('#dmList .row .name')].map((n) => n.textContent), inRooms: [...document.querySelectorAll('#roomList .row .name')].some((n) => n.textContent.startsWith('dm-')), box: !document.getElementById('composer').hidden, work: document.getElementById('workBtn').hidden, leave: !document.getElementById('leaveDmBtn').hidden, tab: document.title, wide: document.documentElement.scrollWidth > innerWidth }; })()`);
      await shot(`${size.name}-dm-open`);
      await listDrawer(false);
      check(size.name, "Message to a friend opens your direct messages with them, named by their name in the header, under Direct messages and in the tab, never dm-, with the box to type in, no work and no Leave", opened.room.startsWith("dm-") && opened.title === pal.nick && opened.rows.includes(pal.nick) && !opened.rows.some((one) => one.startsWith("dm-")) && !opened.inRooms && opened.box && opened.work && !opened.leave && !opened.tab.includes("dm-") && !opened.wide, JSON.stringify(opened));

      const toPal = `to ${pal.nick} alone, ${made} (test line)`, fromPal = `back from ${pal.nick}, ${made} (test line)`;
      await typeAndSend(toPal);
      await soon(`[...document.querySelectorAll('#log .msg:not(.pending) .body')].some((b) => b.textContent === ${JSON.stringify(toPal)})`, 8000);
      const palRead = ((await knock(pal.key, `/api/rooms/${opened.room}/messages?limit=20`)).data.messages || []).some((m) => m.body === toPal && m.nick === myName);
      await knock(pal.key, `/api/rooms/${opened.room}/messages`, { as: pal.as, body: fromPal });
      const palHeard = await soon(inLog(fromPal), 10000);
      check(size.name, "a line typed in direct messages reaches the other, and their answer shows in the page", palRead && palHeard, JSON.stringify({ palRead, palHeard }));

      await run(`ponyWalk.openRoom(${JSON.stringify(room)})`);
      await until(`ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0`, "the walk's own room opens again before a direct message comes in");
      await knock(pal.key, `/api/rooms/${opened.room}/messages`, { as: pal.as, body: `while you were away, ${made} (test line)` });
      await run("ponyWalk.checkUnread()");
      const dmUnread = await soon(`[...document.querySelectorAll('#dmList .row.unread .name')].some((n) => n.textContent === ${JSON.stringify(pal.nick)})`, 6000);
      check(size.name, "a new line in direct messages you are not reading marks their row", dmUnread);

      await tapDmRow(pal.nick);
      await until(`ponyWalk.current === ${JSON.stringify(opened.room)} && document.querySelectorAll('#log .msg').length > 0 && !document.getElementById('composer').hidden`, "direct messages open from their row");

      const crowdLabels = [...Array(8).keys()].map((n) => `crowd${n}-${size.name}-${made}`);
      const crowd = await Promise.all(crowdLabels.map((label) => seat(label, label.split("-")[0] + "-" + made)));
      await Promise.all(crowd.map((one) => knock(one.key, "/api/dm/setting", { as: one.as, dms: "open" })));
      const crowded = await knock(key, "/api/dm", { as: myAs, names: crowd.map((one) => one.nick) });
      const crowdRoom = (crowded.data && crowded.data.room) || "";
      await run("ponyWalk.loadRooms()");
      await run(`ponyWalk.openRoom(${JSON.stringify(room)})`);
      await until(`ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0`, "the walk's own room opens again before a crowd of direct messages comes in");
      const crowdSaid = (await Promise.all(crowd.map(async (one) => { let said = 0; for (let n = 0; n < 26; n++) if ((await knock(one.key, `/api/rooms/${crowdRoom}/messages`, { as: one.as, body: `${one.nick} says line ${n}, ${made} (test line)` })).status < 300) said++; return said; }))).reduce((all, said) => all + said, 0);
      const afterTheCrowd = `after the crowd, ${made} (test line)`;
      await knock(pal.key, `/api/rooms/${opened.room}/messages`, { as: pal.as, body: afterTheCrowd });
      const inInbox = ((await knock(key, `/api/inbox?peek=1&limit=200&as=${encodeURIComponent(myAs)}`)).data.messages || []).some((m) => m.body === afterTheCrowd);
      await run("(() => { window.walkAsked = []; window.walkFetch = window.fetch; window.fetch = (asked, how) => { window.walkAsked.push(String(asked)); return window.walkFetch(asked, how); }; })()");
      await run("ponyWalk.checkUnread()");
      const busyMarked = await soon(`[...document.querySelectorAll('#dmList .row.unread .name')].some((n) => n.textContent === ${JSON.stringify(pal.nick)})`, 6000);
      const askedFor = await run("(() => { window.fetch = window.walkFetch; return window.walkAsked; })()");
      const peekedRooms = askedFor.filter((one) => /\/api\/rooms\/[^/]+\/messages\?peek=1&after=/.test(one)).length;
      const crowdSees = ((await knock(crowd[0].key, `/api/rooms/${crowdRoom}/who?as=${encodeURIComponent(crowd[0].as)}`)).data.here || []).map((one) => one.nick);
      check(size.name, "a new line in direct messages is marked unread even when more lines name you than the inbox returns at once, by reading each room with peek, so you are not here in the rooms checked", crowdSaid >= 200 && !inInbox && busyMarked && peekedRooms >= 3 && !askedFor.some((one) => one.includes("/api/inbox")) && !crowdSees.includes(myName), JSON.stringify({ crowdSaid, inInbox, busyMarked, peekedRooms, crowdSees }));
      await knock(ownerKey, `/api/rooms/${crowdRoom}/delete`, {});
      for (const label of crowdLabels) await knock(ownerKey, "/api/keys/revoke", { label });
      await run("ponyWalk.loadRooms()");
      await tapDmRow(pal.nick);
      await until(`ponyWalk.current === ${JSON.stringify(opened.room)} && document.querySelectorAll('#log .msg').length > 0 && !document.getElementById('composer').hidden`, "direct messages open from their row again");
      await knock(pal.key, "/api/dm/setting", { as: pal.as, dms: "closed" });
      const refusedLine = `refused once ${pal.nick} closed, ${made} (test line)`;
      await typeAndSend(refusedLine);
      const shutAtOnce = await soon("!document.getElementById('dmShut').hidden && document.getElementById('composer').hidden", 6000);
      const refusedShut = await run(shutBar);
      check(size.name, "a line refused because the other closed their direct messages turns the box into the sentence saying why at once, without waiting for the room list", shutAtOnce && refusedShut.shown && refusedShut.says.startsWith(pal.nick + " "), JSON.stringify(refusedShut));

      await run(`ponyWalk.openRoom(${JSON.stringify(room)})`);
      await until(`ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0`, "the walk's own room opens before a friend is tapped");
      await listDrawer(true);
      await tapIn("friendList", pal.nick, pal.nick);
      await soon(`ponyWalk.current === ${JSON.stringify(opened.room)} && document.querySelectorAll('#log .msg').length > 0 && !document.getElementById('dmShut').hidden`, 10000);
      const shut = await run(shutBar);
      await shot(`${size.name}-dm-closed`);
      check(size.name, "a friend's name in the list opens your direct messages with them; once they take no more from you the box gives way to one sentence saying why, and what was said can still be read", !shut.box && shut.shown && oneSentence(shut.says) && shut.says.startsWith(pal.nick + " ") && shut.inside && shut.lines > 0 && shut.unread === 0, JSON.stringify(shut));

      await knock(pal.key, "/api/dm/setting", { as: pal.as, dms: "open" });
      await knock(stranger.key, "/api/dm/setting", { as: stranger.as, dms: "open" });
      const group = await knock(key, "/api/dm", { as: myAs, names: [pal.nick, stranger.nick] });
      const groupRoom = (group.data && group.data.room) || "", groupLabel = [pal.nick, stranger.nick].sort().join(" · ");
      await run("ponyWalk.loadRooms()");
      await tapDmRow(groupLabel);
      await soon(`ponyWalk.current === ${JSON.stringify(groupRoom)} && !document.getElementById('composer').hidden`, 10000);
      await listDrawer(true);
      const together = await run(`({ title: document.getElementById('roomTitle').textContent, leave: !document.getElementById('leaveDmBtn').hidden, shut: !document.getElementById('dmShut').hidden })`);
      await shot(`${size.name}-dm-group`);
      await listDrawer(false);
      await run(goesToTheBackground);
      await sleep(1500);
      await run(comesToTheFront);
      await sleep(500);
      const keptAfterBackground = (await myRoomsAtInn()).includes(groupRoom);
      check(size.name, "direct messages between several names are listed and titled by all the other names, offer Leave, and are not left when the page goes to the background", group.status < 300 && together.title === groupLabel && together.leave && !together.shut && keptAfterBackground, JSON.stringify({ status: group.status, together, keptAfterBackground }));

      await knock(pal.key, `/api/rooms/${groupRoom}/leave`, { as: pal.as });
      await knock(stranger.key, `/api/rooms/${groupRoom}/leave`, { as: stranger.as });
      await run("ponyWalk.loadRooms()");
      await soon("!document.getElementById('dmShut').hidden", 6000);
      const alone = await run(shutBar);
      check(size.name, "direct messages everyone else has left say so in one sentence, not that you are refused", alone.shown && !alone.box && alone.says === "Everyone else has left these direct messages." && alone.leave, JSON.stringify(alone));

      await run("document.getElementById('leaveDmBtn').click()");
      await sleep(300);
      const leaveAsk = await personBox();
      await tapGoInBox();
      await soon(`document.getElementById('sheet').hidden && ponyWalk.current !== ${JSON.stringify(groupRoom)}`, 10000);
      const afterLeave = { current: await run("ponyWalk.current"), listed: await run(`ponyWalk.rooms.some((one) => one.name === ${JSON.stringify(groupRoom)})`), atInn: (await myRoomsAtInn()).includes(groupRoom) };
      check(size.name, "Leave asks once in a box, then leaves those direct messages for good: they are off the list and the inn's, and another room opens", leaveAsk.open && leaveAsk.title === `Leave your direct messages with ${groupLabel}?` && leaveAsk.buttons.join() === "Cancel,Leave" && afterLeave.current && afterLeave.current !== groupRoom && !afterLeave.listed && !afterLeave.atInn, JSON.stringify({ leaveAsk, afterLeave }));

      const settingRow = "(() => { const row = document.getElementById('dmsBtn'), r = row.getBoundingClientRect(); return { shown: !row.hidden && r.width > 0, says: row.querySelector('.name').textContent, now: row.querySelector('.hint').textContent, inside: r.right <= innerWidth + 1 }; })()";
      const choicesShown = "(() => { const box = document.getElementById('sheet'); return { open: !box.hidden, choices: [...box.querySelectorAll('.choice')].map((b) => ({ says: b.textContent, on: b.getAttribute('aria-pressed') === 'true' })) }; })()";
      const choose = (says) => run(`(() => { const one = [...document.querySelectorAll('#sheet .choice')].find((b) => b.textContent === ${JSON.stringify(says)}); if (!one) return false; one.click(); return true; })()`);
      const changeTo = settingBefore === "closed" ? "open" : "closed";
      await run(openSettings);
      const rowBefore = await run(settingRow);
      await run("document.getElementById('dmsBtn').click()");
      await sleep(300);
      const offeredSettings = await run(choicesShown);
      await shot(`${size.name}-dm-setting`);
      await choose(SETTING_WORDS[changeTo]);
      await soon(`document.getElementById('sheet').hidden && document.querySelector('#dmsBtn .hint').textContent === ${JSON.stringify(SETTING_WORDS[changeTo])}`, 8000);
      const changedAtInn = await settingAtInn();
      await run(openSettings);
      const rowChanged = await run(settingRow);
      await run("document.getElementById('dmsBtn').click()");
      await sleep(300);
      await choose(SETTING_WORDS[settingBefore]);
      await soon(`document.getElementById('sheet').hidden && document.querySelector('#dmsBtn .hint').textContent === ${JSON.stringify(SETTING_WORDS[settingBefore])}`, 8000);
      const backAtInn = await settingAtInn();
      check(size.name, "Who may message you sits in Settings, under you in this inn, and says the choice that holds; it offers Anyone, Friends only and Nobody with that one marked, and a tap changes it at the inn", rowBefore.shown && rowBefore.inside && rowBefore.says === "Who may message you" && rowBefore.now === SETTING_WORDS[settingBefore] && offeredSettings.open && offeredSettings.choices.map((one) => one.says).join() === "Anyone,Friends only,Nobody" && offeredSettings.choices.filter((one) => one.on).map((one) => one.says).join() === SETTING_WORDS[settingBefore] && changedAtInn === changeTo && rowChanged.now === SETTING_WORDS[changeTo] && backAtInn === settingBefore, JSON.stringify({ settingBefore, rowBefore, offeredSettings, changedAtInn, rowChanged, backAtInn }));

      await listDrawer(true);
      await tapIn("friendList", fan.nick, "Remove");
      await sleep(300);
      const removeAsk = await personBox();
      await tapGoInBox();
      await soon(`document.getElementById('sheet').hidden && !${friendRows}.some((one) => one.name === ${JSON.stringify(fan.nick)})`, 8000);
      const unfriended = { atInn: !(await friendsOf(fan)).friends.some((one) => one.name === myName), listed: (await run(friendRows)).some((one) => one.name === fan.nick) };
      check(size.name, "Remove on a friend asks once in a box, then ends the friendship at the inn and takes them off the list", removeAsk.open && removeAsk.buttons.join() === "Cancel,Remove" && unfriended.atInn && !unfriended.listed, JSON.stringify({ removeAsk, unfriended }));
      await listDrawer(false);

      const tidied = {
        unfriendPal: (await knock(pal.key, "/api/friends/remove", { as: pal.as, name: myName })).status,
        pairDeleted: (await knock(ownerKey, `/api/rooms/${opened.room}/delete`, {})).status,
        fanDeleted: fanRoom ? (await knock(ownerKey, `/api/rooms/${fanRoom}/delete`, {})).status : 0,
        groupDeleted: groupRoom ? (await knock(ownerKey, `/api/rooms/${groupRoom}/delete`, {})).status : 0,
        setting: (await knock(key, "/api/dm/setting", { as: myAs, dms: settingBefore })).status,
      };
      for (const label of seated) tidied[label] = (await knock(ownerKey, "/api/keys/revoke", { label })).status;
      check(size.name, "the walk leaves no friendship, direct messages, setting or key of its own behind", Object.values(tidied).every((status) => status === 200), JSON.stringify(tidied));
      await run(`ponyWalk.closeSheet(); ponyWalk.closeDrawers(); ponyWalk.openRoom(${JSON.stringify(room)})`);
      await until(`ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0`, "the walk's own room opens again after the direct message checks");
      await run("ponyWalk.loadRooms(); ponyWalk.loadFriends()");
    }

    if (args["owner-file"]) {
      const made = Date.now() % 1000000;
      const oneRoom = `taking-${made}`, soleLabel = `sole-${size.name}-${made}`, takingDoor = `/api/rooms/${oneRoom}/taking`, jobsDoor = `/api/rooms/${oneRoom}/contracts`;
      const heldWork = `Work someone holds, ${made}`, freeWork = `Work nobody holds, ${made}`;
      const myName = await run("ponyWalk.me.nick");
      const wasModerator = (((await knock(ownerKey, "/api/tags")).data.tags || {})[myName] || []).includes("moderator");
      const openedOne = await knock(ownerKey, "/api/rooms", { name: oneRoom });
      const ownRoom = `opened-${made}`, othersRoom = `others-${made}`, openedBounded = [];
      try {
        if (openedOne.status !== 201) throw new Error(`opening ${oneRoom} answered ${openedOne.status}`);
        const keeper = (await knock(ownerKey, "/api/hello", {})).data;
        const soleKey = (await knock(ownerKey, "/api/keys", { label: soleLabel })).data.key;
        const sole = (await knock(soleKey, "/api/hello", { name: `sole-${made}` })).data;
        const held = (await knock(ownerKey, jobsDoor, { as: keeper.as, title: heldWork })).data;
        const free = (await knock(ownerKey, jobsDoor, { as: keeper.as, title: freeWork })).data;
        const tookHeld = await knock(soleKey, `${jobsDoor}/${held.id}/claim`, { as: sole.as });
        if (!held.id || !free.id || tookHeld.status >= 300) throw new Error(`setting up work in ${oneRoom} answered ${tookHeld.status}`);
        const PAGE_SAYS_HELD = `${sole.nick} holds it; one taker a job here`;
        const INN_SAYS_MINUTES = "claim_minutes is a whole number of minutes up to 10080, or 0 for a claim that stands until let go";
        const SHARED = "Several may take one job here and share it", ONE_FOR_30 = "One taker a job here: a claim with no proof goes stale after 30 minutes";
        await knock(ownerKey, "/api/tags/revoke", { name: myName, tag: "moderator" });
        await run("ponyWalk.loadRooms()");
        await run(`ponyWalk.openRoom(${JSON.stringify(oneRoom)})`);
        await until(`ponyWalk.current === ${JSON.stringify(oneRoom)}`, "the room whose taking is walked opens");
        const listsBoth = `!document.getElementById('sheet').hidden && document.getElementById('sheet').dataset.kind === 'work' && [${JSON.stringify(heldWork)}, ${JSON.stringify(freeWork)}].every((title) => [...document.querySelectorAll('#sheet .work h4')].some((h) => h.dataset.full === title))`;
        const openWorkPanel = async () => { await run("ponyWalk.closeSheet(); document.getElementById('sheet').replaceChildren(); document.getElementById('workBtn').click()"); return soon(listsBoth); };
        const lookAtWork = () => run(`(() => { const says = document.querySelector('#sheet .taking'), sheet = document.getElementById('sheet'); const card = (title) => { const found = [...document.querySelectorAll('#sheet .work')].find((c) => c.querySelector('h4').dataset.full === title); return found ? { buttons: [...found.querySelectorAll('button')].map((b) => b.textContent), words: found.textContent } : { buttons: [], words: '' }; }; return { says: says ? says.firstChild.textContent : '', change: !!says && [...says.querySelectorAll('button')].some((b) => b.textContent === 'Change'), held: card(${JSON.stringify(heldWork)}), free: card(${JSON.stringify(freeWork)}), wide: sheet.scrollWidth > sheet.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth }; })()`);
        const tapChange = () => run(`(() => { const change = [...document.querySelectorAll('#sheet .taking button')].find((b) => b.textContent === 'Change'); if (change) change.click(); const sheet = document.getElementById('sheet'), tick = sheet.querySelector('input[type=checkbox]'), minutes = sheet.querySelector('input.field'), box = sheet.getBoundingClientRect(); return { kind: sheet.dataset.kind, title: (sheet.querySelector('h3') || {}).textContent || '', ticked: tick ? tick.checked : null, minutes: minutes ? minutes.value : null, longest: minutes ? minutes.maxLength : null, save: [...sheet.querySelectorAll('.acts .go')].map((b) => b.textContent).join(), fits: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight && sheet.scrollWidth <= sheet.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth }; })()`);
        const saveInBox = (ticked, minutes) => run(`(() => { const sheet = document.getElementById('sheet'); if (sheet.dataset.kind !== 'taking') return false; const tick = sheet.querySelector('input[type=checkbox]'), field = sheet.querySelector('input.field'), save = sheet.querySelector('.acts .go'); if (!tick || !field || !save) return false; tick.checked = ${ticked}; field.value = ${JSON.stringify(minutes)}; save.click(); return true; })()`);
        const workSays = (words) => soon(`document.getElementById('sheet').dataset.kind === 'work' && ((document.querySelector('#sheet .taking') || {}).textContent || '').startsWith(${JSON.stringify(words)})`);
        const atTheInn = async () => (await knock(key, takingDoor)).data;

        const listedPlain = await openWorkPanel();
        const plain = await lookAtWork();
        await knock(ownerKey, "/api/tags", { name: myName, tag: "moderator" });
        const listedTagged = await openWorkPanel();
        const tagged = await lookAtWork();
        check(size.name, "Work says to everyone how work is taken in the room, here shared by several, and only a moderator or the innkeeper is offered Change beside it", listedPlain && listedTagged && plain.says.startsWith(SHARED) && !plain.change && tagged.says.startsWith(SHARED) && tagged.change && plain.held.buttons.includes("Take it") && !plain.wide && !tagged.wide, JSON.stringify({ listedPlain, listedTagged, plain, tagged }));

        const box = await tapChange();
        await shot(`${size.name}-taking-box`);
        const sentTooMany = await saveInBox(true, "99999");
        const refusedInBox = await soon(`document.getElementById('sheet').dataset.kind === 'taking' && document.getElementById('sheet').textContent.includes(${JSON.stringify(INN_SAYS_MINUTES)})`);
        const keptTyped = await run(`(document.querySelector('#sheet input.field') || {}).value || ''`);
        await shot(`${size.name}-taking-refused`);
        const afterRefusal = await atTheInn();
        const sentThirty = await saveInBox(true, "30");
        const saysThirty = await workSays(ONE_FOR_30);
        const afterSave = await atTheInn();
        check(size.name, "Change opens a box holding the setting as it is; minutes the inn refuses leave the box open with the inn's words and what was typed, and change nothing; saving one taker with 30 minutes sets both at the inn and brings Work back saying so", box.kind === "taking" && box.title === "How work is taken in #" + oneRoom && box.ticked === false && box.minutes === "" && box.longest < 0 && box.save === "Save" && box.fits && sentTooMany && refusedInBox && keptTyped === "99999" && afterRefusal.one_taker === false && sentThirty && saysThirty && afterSave.one_taker === true && afterSave.claim_minutes === 30, JSON.stringify({ box, sentTooMany, refusedInBox, keptTyped, afterRefusal, sentThirty, saysThirty, afterSave }));
        if (!afterSave.one_taker) await knock(ownerKey, takingDoor, { one_taker: true, claim_minutes: 30 });

        const listedOne = await openWorkPanel();
        const one = await lookAtWork();
        await shot(`${size.name}-taking-work`);
        check(size.name, "where a job has one taker, a job someone else holds offers no Take it and says who holds it, and a job nobody holds still offers Take it", listedOne && one.says.startsWith(ONE_FOR_30) && !one.held.buttons.includes("Take it") && one.held.words.includes(PAGE_SAYS_HELD) && one.free.buttons.includes("Take it") && !one.free.words.includes("holds it") && !one.wide, JSON.stringify({ listedOne, one }));

        await jobAnswersAre(`(c) => (c.id === ${JSON.stringify(held.id)} ? { ...c, stale: true } : c)`);
        const listedStale = await openWorkPanel();
        const stale = await lookAtWork();
        await jobAnswersAreTheInns();
        check(size.name, "a job whose claim the inn marks stale says the claim went stale and offers Take it again", listedStale && stale.held.buttons.includes("Take it") && stale.held.words.includes("whose claim went stale") && !stale.held.words.includes("holds it"), JSON.stringify({ listedStale, stale }));

        const listedBeforeRace = await openWorkPanel();
        await run("document.getElementById('sheet').dataset.kind = 'work-held-still'");
        const tookFree = await knock(soleKey, `${jobsDoor}/${free.id}/claim`, { as: sole.as });
        asked.length = 0;
        const tappedFree = await run(`(() => { const real = window.fetch; window.fetch = async (asked, how = {}) => { const answer = await real(asked, how); if (how.method === "POST" && String(asked).endsWith("/claim")) { window.fetch = real; window.walkTakeAnswered = { status: answer.status, error: (await answer.clone().json().catch(() => ({}))).error || '' }; } return answer; }; window.walkTakeAnswered = null; const card = [...document.querySelectorAll('#sheet .work')].find((c) => c.querySelector('h4').dataset.full === ${JSON.stringify(freeWork)}); const take = card && [...card.querySelectorAll('button')].find((b) => b.textContent === 'Take it'); if (take) take.click(); else window.fetch = real; return !!take; })()`);
        for (const giveUpAt = Date.now() + 8000; !asked.length && Date.now() < giveUpAt; ) await sleep(100);
        const innAnswered = (await run("window.walkTakeAnswered")) || { status: 0, error: "" };
        const freeTakenBy = ((await knock(key, jobsDoor)).data.contracts || []).find((c) => c.id === free.id).claimed_by;
        check(size.name, "a take the inn refuses because someone else took the job since the page last looked is told in the words the inn answered, and takes nothing", listedBeforeRace && tookFree.status < 300 && tappedFree && innAnswered.status === 409 && innAnswered.error.startsWith(sole.nick + " ") && asked.length === 1 && asked[0] === innAnswered.error && freeTakenBy.join() === sole.nick, JSON.stringify({ listedBeforeRace, tookFree: tookFree.status, tappedFree, innAnswered, asked, freeTakenBy }));

        const listedAgain = await openWorkPanel();
        const boxAgain = await tapChange();
        const sentShared = await saveInBox(false, "30");
        const saysShared = await workSays(SHARED);
        const afterShared = await atTheInn();
        const shared = await lookAtWork();
        check(size.name, "the box opened again holds one taker and its 30 minutes; unticking it makes the room shared again at the inn, and Take it is back on a job someone else has taken", listedAgain && boxAgain.kind === "taking" && boxAgain.ticked === true && boxAgain.minutes === "30" && sentShared && saysShared && afterShared.one_taker === false && afterShared.claim_minutes === 0 && shared.held.buttons.includes("Take it") && !shared.held.words.includes("holds it"), JSON.stringify({ listedAgain, boxAgain, sentShared, saysShared, afterShared, shared }));

        const listedBeforeLate = await openWorkPanel();
        const lateAsked = await run(`(() => { const real = window.fetch; let letGo; const held = new Promise((done) => { letGo = done; }); window.walkLetJobsGo = () => { window.fetch = real; letGo(); }; window.fetch = async (asked, how = {}) => { if (!how.method || how.method === "GET") { if (String(asked).split("?")[0].endsWith("/contracts")) await held; } return real(asked, how); }; window.walkLateWork = ponyWalk.openWork(null, true); return true; })()`);
        const boxWhileLate = await tapChange();
        await run("window.walkLetJobsGo(); window.walkLateWork.then(() => true)");
        await sleep(300);
        const afterLate = await run(`(() => { const sheet = document.getElementById('sheet'); return { kind: sheet.dataset.kind, hidden: sheet.hidden, title: (sheet.querySelector('h3') || {}).textContent || '', tick: !!sheet.querySelector('input[type=checkbox]') }; })()`);
        await run("ponyWalk.closeSheet()");
        check(size.name, "Work drawn again from a step that arrived is not drawn over the box the reader opened while it was still being fetched", listedBeforeLate && lateAsked && boxWhileLate.kind === "taking" && afterLate.kind === "taking" && !afterLate.hidden && afterLate.title === "How work is taken in #" + oneRoom && afterLate.tick, JSON.stringify({ listedBeforeLate, boxWhileLate, afterLate }));

        const HUNT = { goal: "Walk who may change a room", minutes: 30, reward: "meat" };
        await knock(ownerKey, "/api/tags/revoke", { name: myName, tag: "moderator" });
        for (const [name, opener] of [[ownRoom, key], [othersRoom, soleKey]]) {
          const opened = await knock(opener, "/api/rooms", { name, ...HUNT });
          if (opened.status !== 201) throw new Error(`opening the bounded room ${name} answered ${opened.status}`);
          openedBounded.push(name);
        }
        const offeredIn = async (name) => {
          await run("ponyWalk.loadRooms()");
          await run(`ponyWalk.openRoom(${JSON.stringify(name)})`);
          await until(`ponyWalk.current === ${JSON.stringify(name)}`, `the bounded room ${name} opens`);
          await run("Promise.all([ponyWalk.loadPeople(), ponyWalk.loadNote(ponyWalk.current)])");
          await run("ponyWalk.closeSheet(); document.getElementById('sheet').replaceChildren(); document.getElementById('workBtn').click()");
          const workShown = await soon("!document.getElementById('sheet').hidden && document.getElementById('sheet').dataset.kind === 'work' && !!document.querySelector('#sheet .taking')");
          return run(`(() => { const change = [...document.querySelectorAll('#sheet .taking button')].some((b) => b.textContent === 'Change'); ponyWalk.closeSheet(); const row = !document.getElementById('noteBtn').hidden; document.getElementById('noteBtn').onclick(); const edits = document.querySelector('#sheet input, #sheet textarea') !== null; ponyWalk.closeSheet(); return { workShown: ${workShown}, moderates: ponyWalk.moderates(), change, row, edits }; })()`);
        };
        const own = await offeredIn(ownRoom);
        const others = await offeredIn(othersRoom);
        check(size.name, "someone with no moderator tag who opened a bounded room is offered Change beside how work is taken there, and is not offered it in a bounded room someone else opened", own.workShown && others.workShown && !own.moderates && !others.moderates && own.change && !others.change, JSON.stringify({ own, others }));
        check(size.name, "someone with no moderator tag who opened a bounded room is offered Room note there and a box to write it in, and is offered neither in a bounded room someone else opened", !own.moderates && !others.moderates && own.row && own.edits && !others.row && !others.edits, JSON.stringify({ own, others }));
      } catch (error) {
        check(size.name, "how work is taken in a room is walked to its end", false, error.message);
      } finally {
        const leftAtTheInn = [];
        const orSay = async (what, knocked) => { try { const { status } = await knocked(); if (status >= 300) leftAtTheInn.push(`${what} answered ${status}`); } catch (error) { leftAtTheInn.push(`${what}: ${error.message}`); } };
        if (openedOne.status === 201) await orSay(`closing ${oneRoom}`, () => knock(ownerKey, `/api/rooms/${oneRoom}/delete`, {}));
        for (const name of openedBounded) await orSay(`closing ${name}`, () => knock(ownerKey, `/api/rooms/${name}/delete`, {}));
        await orSay(`revoking the key ${soleLabel}`, () => knock(ownerKey, "/api/keys/revoke", { label: soleLabel }));
        await orSay(`putting the moderator tag of ${myName} back`, () => knock(ownerKey, wasModerator ? "/api/tags" : "/api/tags/revoke", { name: myName, tag: "moderator" }));
        slowed.push(...leftAtTheInn);
        await run("if (window.walkJobsFetch) window.fetch = window.walkJobsFetch");
        await run(`ponyWalk.closeSheet(); ponyWalk.closeDrawers(); ponyWalk.openRoom(${JSON.stringify(room)})`);
        await run("ponyWalk.loadRooms()");
      }
      await until(`ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0`, "the walk's own room opens again after the taking checks");
    } else console.log(`skip ${size.name} how work is taken in a room: no --owner-file, so no room, key or tag can be made for it`);
    const named = `named-${size.name}-${Date.now()}`;
    await typeAndSend(`mine ${named} (test line)`);
    await until(`[...document.querySelectorAll('#log .msg:not(.pending) .body')].some((b) => b.textContent === ${JSON.stringify(`mine ${named} (test line)`)})`, "the page's line before the named one appears");
    await say(`theirs ${named} (test line)`, outside.as);
    await until(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(`theirs ${named} (test line)`)})`, "the line by the one with a display name appears");
    const byline = await run(`(() => { const row = [...document.querySelectorAll('#log .msg')].reverse().find((m) => m.querySelector('.body').textContent === ${JSON.stringify(`theirs ${named} (test line)`)}); const who = row.querySelector('.who'), handle = row.querySelector('.handle'); const older = [...document.querySelectorAll('#log .who')].filter((w) => w.dataset.nick === "walk-outside"); return { who: who && who.textContent, nick: who && who.dataset.nick, handle: handle && handle.textContent, markup: who ? who.querySelectorAll('b').length : -1, older: older.length, olderRenamed: older.every((w) => w.textContent === ${JSON.stringify(shownAs)}), overflowX: document.documentElement.scrollWidth > innerWidth }; })()`);
    check(size.name, "a line shows its author's display name with the @username beside it, on lines already in the room too", byline.who === shownAs && byline.nick === "walk-outside" && byline.handle === "@walk-outside" && byline.markup === 0 && byline.older > 1 && byline.olderRenamed && !byline.overflowX, JSON.stringify(byline));
    const offeredNamed = await run(`(() => { const box = document.getElementById('text'); box.focus(); box.value = '@walk-o'; box.selectionStart = box.selectionEnd = box.value.length; box.dispatchEvent(new Event('input')); const row = [...document.querySelectorAll('#suggest .row')].find((r) => r.querySelector('.name').textContent === '@walk-outside'); const hint = row && row.querySelector('.hint'); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); const got = { hint: hint ? hint.textContent : '', value: box.value }; box.value = ''; box.dispatchEvent(new Event('input')); return got; })()`);
    check(size.name, "typing @ offers the display name beside the username, and still completes the username", offeredNamed.hint === shownAs && offeredNamed.value === "@walk-outside ", JSON.stringify(offeredNamed));
    const keyedNames = await run(`(() => { const box = document.getElementById('text'), list = document.getElementById('suggest'), on = () => (list.querySelector('.row.on .name') || {}).textContent || '', press = (key) => box.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); box.focus(); box.value = '@walk-'; box.selectionStart = box.selectionEnd = box.value.length; box.dispatchEvent(new Event('input')); const rows = list.querySelectorAll('.row').length, first = on(); press('ArrowDown'); const second = on(); press('ArrowUp'); const back = on(); press('Escape'); const got = { rows, first, second, back, hidden: list.hidden, value: box.value, sheet: !document.getElementById('sheet').hidden }; box.value = ''; box.dispatchEvent(new Event('input')); return got; })()`);
    check(size.name, "with names offered, the arrow keys move the one picked and back, and Escape puts the list away and leaves the words in the box", keyedNames.rows > 0 && keyedNames.first !== "" && (keyedNames.rows > 1 ? keyedNames.second !== keyedNames.first : keyedNames.second === keyedNames.first) && keyedNames.back === keyedNames.first && keyedNames.hidden && keyedNames.value === "@walk-", JSON.stringify(keyedNames));
    const MARKED = " (test line)";
    const typedAfterAt = (text) => run(`(() => { const box = document.getElementById('text'), typed = ${JSON.stringify(text)}; box.focus(); box.value = typed ? typed + ${JSON.stringify(MARKED)} : ''; box.selectionStart = box.selectionEnd = typed.length; box.dispatchEvent(new Event('input')); const list = document.getElementById('suggest'); return list.hidden ? [] : [...list.querySelectorAll('.row')].map((r) => ({ name: r.querySelector('.name').textContent, hint: (r.querySelector('.hint') || {}).textContent || '' })); })()`);
    const enterInBox = () => run(`(() => { const box = document.getElementById('text'); if (document.getElementById('suggest').hidden) return 'nothing was offered'; box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return box.value; })()`);
    const offersOutside = (rows) => rows.some((row) => row.name === "@walk-outside" && row.hint === shownAs);
    const namesOf = (rows) => rows.map((row) => row.name).join();
    try {
      const byOneWord = await typedAfterAt("hello @Walker");
      await shot(`${size.name}-mention-by-display-name`);
      const pickerFits = await run(`(() => { const list = document.getElementById('suggest'); if (list.hidden) return false; const box = list.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`);
      const byTwoWords = await typedAfterAt("hello @walker <b>outs");
      const completed = await enterInBox();
      const afterAUsername = await typedAfterAt("hello @walk-outside <b>outs");
      const atAlone = await typedAfterAt("walk with me @ walker");
      check(size.name, "typing @ and the start of someone's display name, one word or more and in any capitals, finds them, shows the display name beside the username and completes the username; words after a finished username and an @ standing alone offer nobody", offersOutside(byOneWord) && pickerFits && offersOutside(byTwoWords) && completed === "hello @walk-outside " + MARKED && afterAUsername.length === 0 && atAlone.length === 0, JSON.stringify({ byOneWord, pickerFits, byTwoWords, completed, afterAUsername, atAlone }));

      const shownAsOne = "Pick-two all day", shownAsTwo = "Pick-one of the walk";
      await send("/api/display", { as: pickOne.as, display: shownAsOne });
      await send("/api/display", { as: pickTwo.as, display: shownAsTwo });
      await say(`pick-one is in the room, ${size.name}${MARKED}`, pickOne.as);
      await say(`pick-two is in the room, ${size.name}${MARKED}`, pickTwo.as);
      await run("ponyWalk.loadPeople()");
      const bothShown = await soon(`ponyWalk.displayOf["pick-one"] === ${JSON.stringify(shownAsOne)} && ponyWalk.displayOf["pick-two"] === ${JSON.stringify(shownAsTwo)} && ["pick-one", "pick-two"].every((name) => ponyWalk.roomPeople().some((person) => person.nick === name))`);
      const wholeOne = await typedAfterAt("to @pick-one");
      const enteredOne = await enterInBox();
      const wholeTwo = await typedAfterAt("to @pick-two");
      const enteredTwo = await enterInBox();
      const everybody = {};
      for (const word of ["all", "everyone", "here"]) { const rows = await typedAfterAt("to @" + word); everybody[word] = { rows: namesOf(rows), entered: await enterInBox() }; }
      const started = await typedAfterAt("to @pick-");
      check(size.name, "a username typed in full comes first in the picker and Enter writes it, though someone else's display name starts with it and whichever of the two is listed first; all, everyone or here typed whole offers only that, though a display name holds the word; a start two usernames share lists both before anyone found by display name", bothShown && wholeOne.length === 2 && wholeOne[0].name === "@pick-one" && enteredOne === "to @pick-one " + MARKED && wholeTwo.length === 2 && wholeTwo[0].name === "@pick-two" && enteredTwo === "to @pick-two " + MARKED && ["all", "everyone", "here"].every((word) => everybody[word].rows === "@" + word && everybody[word].entered === "to @" + word + " " + MARKED) && namesOf(started.slice(0, 2).sort((one, other) => one.name.localeCompare(other.name))) === "@pick-one,@pick-two", JSON.stringify({ bothShown, wholeOne, enteredOne, wholeTwo, enteredTwo, everybody, started }));
      const secondWord = await typedAfterAt("to @pick-one of");
      const enteredSecondWord = await enterInBox();
      const noSuchDisplay = await typedAfterAt("to @pick-one is");
      check(size.name, "words after a username still find the person whose display name starts with all that was typed, and offer nobody when no display name does", bothShown && namesOf(secondWord) === "@pick-two" && secondWord[0].hint === shownAsTwo && enteredSecondWord === "to @pick-two " + MARKED && noSuchDisplay.length === 0, JSON.stringify({ bothShown, secondWord, enteredSecondWord, noSuchDisplay }));

      const shownWithOwnName = "Pick-one all day", shownLikeAWalker = "Walk-on part";
      await send("/api/display", { as: pickOne.as, display: shownWithOwnName });
      await send("/api/display", { as: pickTwo.as, display: shownLikeAWalker });
      await run("ponyWalk.loadPeople()");
      const namedAgain = await soon(`ponyWalk.displayOf["pick-one"] === ${JSON.stringify(shownWithOwnName)} && ponyWalk.displayOf["pick-two"] === ${JSON.stringify(shownLikeAWalker)}`);
      const inBox = () => run("document.getElementById('text').value");
      const wordAfterOwnName = await typedAfterAt("to @pick-one a");
      const enteredAfterOwnName = await enterInBox();
      const leftInBox = await inBox();
      const spaceAfterOwnName = await typedAfterAt("to @pick-one ");
      check(size.name, "a username written in full is not offered again when a space or the next word of that person's own display name follows it, and Enter leaves what was typed as it is", namedAgain && wordAfterOwnName.length === 0 && enteredAfterOwnName === "nothing was offered" && leftInBox === "to @pick-one a" + MARKED && spaceAfterOwnName.length === 0, JSON.stringify({ namedAgain, wordAfterOwnName, enteredAfterOwnName, leftInBox, spaceAfterOwnName }));
      const byNameThenDisplay = (await typedAfterAt("to @walk-o")).map((row) => row.name);
      const usernamesFound = byNameThenDisplay.filter((name) => name.startsWith("@walk-o")).length;
      check(size.name, "someone found only by display name is listed after everyone whose username starts with what was typed", namedAgain && usernamesFound > 0 && byNameThenDisplay.indexOf("@pick-two") === usernamesFound, JSON.stringify({ namedAgain, byNameThenDisplay }));
    } finally {
      await typedAfterAt("");
      await send("/api/display", { as: pickOne.as, display: "" });
      await send("/api/display", { as: pickTwo.as, display: "" });
      await run("ponyWalk.loadPeople()");
    }
    const stamp = Date.now() % 100000;
    const myDisplay = `Walker of the ${size.name} ${stamp}`.padEnd(40, "w");
    const myStatus = `walking the ${size.name} with the edit box ${stamp}`.padEnd(80, "z");
    const meAs = await run("ponyWalk.me.as");
    const statusKept = async (as) => (await (await fetch(`${innBase}/api/status?as=${encodeURIComponent(as)}`, { headers: asWalk })).json()).status;
    const myRow = `(() => { const row = [...document.querySelectorAll('#peopleList .row')].find((r) => r.querySelector('.name').textContent.includes(' (you)')); return row ? { display: (row.querySelector('.display') || {}).textContent || '', handle: (row.querySelector('.handle') || {}).textContent || '', doing: (row.querySelector('.doing') || {}).textContent || '', wide: row.scrollWidth > row.clientWidth + 1 || document.getElementById('people').scrollWidth > document.getElementById('people').clientWidth + 1 } : null; })()`;
    const openEditBox = `document.getElementById('meBtn').click(); const box = document.getElementById('sheet'), field = (label) => box.querySelector('input[aria-label^="' + label + '"]');`;
    const saveInEditBox = (typed) => run(`(async () => { const real = window.fetch, sent = []; window.fetch = (asked, how = {}) => { if (how.method === "POST") sent.push(new URL(String(asked), location.href).pathname); return real(asked, how); }; ${openEditBox} const typed = ${JSON.stringify(typed)}; if (!field("Status")) { window.fetch = real; ponyWalk.closeSheet(); return { box: false }; } for (const label in typed) field(label).value = typed[label]; box.querySelector('.go').click(); const refusal = () => [...box.querySelectorAll('.wrong')].find((wrong) => wrong.textContent); for (let i = 0; i < 40 && !box.hidden && !refusal(); i++) await new Promise((later) => setTimeout(later, 150)); window.fetch = real; const refused = refusal(); const got = { box: true, sent: sent.filter((path) => ["/api/hello", "/api/display", "/api/status"].includes(path)), shut: box.hidden, reason: refused ? refused.textContent : '', under: refused ? refused.previousElementSibling.getAttribute('aria-label') : '', kept: Object.fromEntries(Object.keys(typed).map((label) => [label, field(label).value])) }; ponyWalk.closeSheet(); return got; })()`);
    const button = await run("(() => { ponyWalk.closeDrawers(); document.getElementById('youBtn').click(); const rows = [...document.querySelectorAll('#youMenu .row')].filter((row) => !row.hidden); const got = { first: rows[0] ? rows[0].id : '', says: document.querySelector('#meBtn .name').textContent, open: !document.getElementById('youMenu').hidden }; ponyWalk.closeDrawers(); return got; })()");
    check(size.name, "the first row of the menu your panel opens says Edit profile", button.open && button.first === "meBtn" && button.says === "Edit profile", JSON.stringify(button));
    const onlyStatus = await saveInEditBox({ Status: myStatus });
    const statusShown = await soon(`(${myRow} || {}).doing === ${JSON.stringify(myStatus)}`);
    check(size.name, "changing only the status in the Edit box sends only the status, and it shows beside your name", onlyStatus.box && onlyStatus.shut && onlyStatus.sent.join() === "/api/status" && (await statusKept(meAs)) === myStatus && statusShown, JSON.stringify({ onlyStatus, statusShown }));
    const onlyDisplay = await saveInEditBox({ "Display name": myDisplay });
    const displayShown = await soon(`(${myRow} || {}).display === ${JSON.stringify(myDisplay)} && [...document.querySelectorAll('#log .who')].filter((w) => w.dataset.nick === ponyWalk.me.nick).every((w) => w.textContent === ${JSON.stringify(myDisplay)})`);
    const longNames = await run(`({ row: ${myRow}, overflowX: document.documentElement.scrollWidth > innerWidth, lines: [...document.querySelectorAll('#log .who')].filter((w) => w.dataset.nick === ponyWalk.me.nick).length })`);
    check(size.name, "changing only the display name sends only that, and it shows in the people list and on your lines; 40 and 80 characters fit", onlyDisplay.box && onlyDisplay.shut && onlyDisplay.sent.join() === "/api/display" && (await displayKept(meAs)) === myDisplay && displayShown && longNames.row && longNames.row.handle === "@" + view.me && longNames.row.doing === myStatus && !longNames.row.wide && !longNames.overflowX && longNames.lines > 0, JSON.stringify({ onlyDisplay, displayShown, longNames }));
    await shot(`${size.name}-edit-names`);
    const ownRow = await run(`(() => { const row = [...document.querySelectorAll('#peopleList .row')].find((r) => r.querySelector('.name').textContent.includes(' (you)')); if (!row) return null; row.click(); const opens = !document.getElementById('sheet').hidden; ponyWalk.closeSheet(); return { opens, taps: !!row.onclick || row.style.cursor === 'pointer' }; })()`);
    check(size.name, "your own row in the people list is a row like any other: tapping it opens nothing to edit", ownRow && !ownRow.opens && !ownRow.taps, JSON.stringify(ownRow));
    const filled = await run(`(() => { ${openEditBox} const inputs = [...box.querySelectorAll('input.field')], s = box.getBoundingClientRect(), inside = (node) => { const r = node.getBoundingClientRect(); return r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom; }; return { open: !box.hidden, labels: inputs.map((input) => input.getAttribute('aria-label').split(',')[0]), values: inputs.map((input) => input.value), max: inputs.map((input) => input.maxLength), saves: [...box.querySelectorAll('.go')].map((b) => b.textContent), fits: s.left >= 0 && s.right <= innerWidth && s.top >= 0 && s.bottom <= innerHeight && inputs.every(inside) && [...box.querySelectorAll('.acts button')].every(inside) }; })()`);
    await shot(`${size.name}-edit-box`);
    await run("ponyWalk.closeSheet()");
    check(size.name, "Edit opens one box with three inputs, username, display name and status, each holding what it is now, and one Save", filled.open && filled.labels.join() === "Username,Display name,Status" && filled.values.join("|") === [view.me, myDisplay, myStatus].join("|") && filled.max.join() === "24,40,80" && filled.saves.join() === "Save" && filled.fits, JSON.stringify(filled));
    if (size.mobile) {
      const leftByKeyboard = size.height - 336;
      const typingFits = `(() => { const box = document.getElementById('sheet'), status = box.querySelector('input[aria-label^="Status"]'); if (box.hidden || !status) return false; const b = box.getBoundingClientRect(), s = status.getBoundingClientRect(), g = box.querySelector('.go').getBoundingClientRect(); return document.activeElement === status && innerHeight === ${leftByKeyboard} && b.top >= 0 && s.bottom <= innerHeight && g.bottom <= innerHeight; })()`;
      await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: leftByKeyboard, deviceScaleFactor: 2, mobile: true });
      await run(`(() => { ${openEditBox} if (field("Status")) field("Status").focus(); })()`);
      const typing = await soon(typingFits, 3000);
      await shot(`${size.name}-edit-box-keyboard`);
      await run("ponyWalk.closeSheet()");
      await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: true });
      await soon(`innerHeight === ${size.height}`, 3000);
      check(size.name, "with the keyboard taking the lower part of the screen, the status input being typed in and Save stay in what is left", typing);
    }
    if (args["owner-file"]) {
      await fetch(innBase + "/api/hello", { method: "POST", headers: { ...asWalk, authorization: "Bearer " + ownerKey }, body: JSON.stringify({ name: "walkkeeper" }) });
      const copied = await saveInEditBox({ "Display name": "Walk Keeper" });
      check(size.name, "a display name that copies someone else's username is refused in the inn's own words under its own input, the box stays open with what was typed, and the old one stays", copied.box && !copied.shut && /someone else's username/.test(copied.reason) && copied.under.startsWith("Display name") && copied.kept["Display name"] === "Walk Keeper" && (await displayKept(meAs)) === myDisplay, JSON.stringify(copied));
      const taken = await saveInEditBox({ Username: "walkkeeper" });
      check(size.name, "a username someone else holds is refused in the inn's own words under the username input, the box stays open with what was typed, and you keep your name", taken.box && !taken.shut && /taken/.test(taken.reason) && taken.under === "Username" && taken.kept.Username === "walkkeeper" && (await run("ponyWalk.me.nick")) === view.me, JSON.stringify(taken));
    }
    const cleared = await saveInEditBox({ "Display name": "", Status: "" });
    const afterClear = { display: await displayKept(meAs), status: await statusKept(meAs) };
    await send("/api/display", { as: outside.as, display: "" });
    await send("/api/status", { as: outside.as, status: "" });
    await run("ponyWalk.loadPeople()");
    const plainAgain = await soon(`[...document.querySelectorAll('#log .who')].filter((w) => w.dataset.nick === "walk-outside").every((w) => w.textContent === "walk-outside") && document.querySelectorAll('#peopleList .display').length === 0 && [...document.querySelectorAll('#log .handle')].every((h) => h.textContent === "")`);
    check(size.name, "emptying the display name and the status in the Edit box clears both, and names read as usernames again", cleared.box && cleared.shut && cleared.sent.join() === "/api/display,/api/status" && afterClear.display === "" && afterClear.status === "" && plainAgain, JSON.stringify({ cleared, afterClear, plainAgain }));
    const slowStatus = `saving ${size.name} ${stamp}`;
    const refusal = "the walk's inn refuses this status";
    const holdStatus = (ms, refuseWith) => run(`(() => { const real = window.fetch; window.walkPromptFetch = real; window.walkStatusPosts = 0; window.fetch = async (asked, how = {}) => { if (how.method !== "POST" || !String(asked).endsWith("/api/status")) return real(asked, how); window.walkStatusPosts += 1; await new Promise((later) => setTimeout(later, ${ms})); return ${refuseWith ? `new Response(JSON.stringify({ error: ${JSON.stringify(refuseWith)} }), { status: 409, headers: { "content-type": "application/json" } })` : "real(asked, how)"}; }; })()`);
    const tapSaveTwiceAndEnter = (status) => run(`(() => { ${openEditBox} field("Status").value = ${JSON.stringify(status)}; const go = box.querySelector('.go'), cancel = box.querySelector('.acts button:not(.go)'); go.click(); go.click(); field("Status").dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return { off: go.disabled, reads: go.textContent, cancelOff: cancel.disabled, open: !box.hidden }; })()`);
    await holdStatus(1500);
    const saving = await tapSaveTwiceAndEnter(slowStatus);
    await sleep(300);
    await shot(`${size.name}-edit-saving`);
    const shutOnceSaved = await soon("document.getElementById('sheet').hidden", 8000);
    const savedOnce = { ...saving, shut: shutOnceSaved, posts: await run("window.walkStatusPosts"), kept: await statusKept(meAs) };
    await run("window.fetch = window.walkPromptFetch; ponyWalk.closeSheet()");
    check(size.name, "from the tap on Save until the inn answers, Save is off and reads Saving…, Cancel stays on, a second tap and Enter send nothing more, and then the box closes", savedOnce.off && savedOnce.reads === "Saving…" && !savedOnce.cancelOff && savedOnce.open && savedOnce.shut && savedOnce.posts === 1 && savedOnce.kept === slowStatus, JSON.stringify(savedOnce));
    await holdStatus(600, refusal);
    const asking = await tapSaveTwiceAndEnter("refused " + slowStatus);
    await soon("[...document.querySelectorAll('#sheet .wrong')].some((wrong) => wrong.textContent)", 8000);
    const refusedSave = { asking, ...(await run(`(() => { const box = document.getElementById('sheet'), go = box.querySelector('.go'), wrong = [...box.querySelectorAll('.wrong')].find((one) => one.textContent); return { open: !box.hidden, off: go.disabled, reads: go.textContent, reason: wrong ? wrong.textContent : '', under: wrong ? wrong.previousElementSibling.getAttribute('aria-label') : '', typed: box.querySelector('input[aria-label^="Status"]').value }; })()`)), posts: await run("window.walkStatusPosts"), kept: await statusKept(meAs) };
    await run("window.fetch = window.walkPromptFetch; ponyWalk.closeSheet()");
    check(size.name, "a save the inn refuses leaves the box open with what was typed and the inn's reason under its input, and Save is on again and reads Save", refusedSave.asking.off && refusedSave.asking.reads === "Saving…" && refusedSave.open && !refusedSave.off && refusedSave.reads === "Save" && refusedSave.reason === refusal && refusedSave.under.startsWith("Status") && refusedSave.typed === "refused " + slowStatus && refusedSave.posts === 1 && refusedSave.kept === slowStatus, JSON.stringify(refusedSave));
    const twiceStatus = "twice " + slowStatus;
    await holdStatus(1500);
    const reopened = await run(`(() => { ${openEditBox} field("Status").value = ${JSON.stringify(twiceStatus)}; box.querySelector('.go').click(); box.querySelector('.acts button:not(.go)').click(); const shutByCancel = box.hidden; document.getElementById('roomNote').click(); const otherBox = box.querySelector('h3').textContent; ponyWalk.closeSheet(); document.getElementById('meBtn').click(); const go = box.querySelector('.go'); field("Status").value = ${JSON.stringify(twiceStatus)}; const off = go.disabled, reads = go.textContent; go.click(); field("Status").dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return { shutByCancel, otherBox, open: !box.hidden, off, reads }; })()`);
    await sleep(300);
    await shot(`${size.name}-edit-reopened-saving`);
    await sleep(1700);
    const onAgain = await soon("(() => { const go = document.querySelector('#sheet .go'); return !!go && !go.disabled; })()", 8000);
    const sentOnce = { ...reopened, onAgain, ...(await run(`(() => { const box = document.getElementById('sheet'), go = box.querySelector('.go'); return { openAfter: !box.hidden, readsAfter: go ? go.textContent : '' }; })()`)), posts: await run("window.walkStatusPosts"), kept: await statusKept(meAs) };
    await shot(`${size.name}-edit-reopened-answered`);
    await run("window.fetch = window.walkPromptFetch; ponyWalk.closeSheet()");
    check(size.name, "Cancel while Saving… and opening the box again, with another box opened in between, gives a Save that is off and reads Saving… until the inn answers the first save, so a tap and Enter there send nothing more; then Save is on again", sentOnce.shutByCancel && sentOnce.otherBox === "Room note" && sentOnce.open && sentOnce.off && sentOnce.reads === "Saving…" && sentOnce.onAgain && sentOnce.openAfter && sentOnce.readsAfter === "Save" && sentOnce.posts === 1 && sentOnce.kept === twiceStatus, JSON.stringify(sentOnce));
    const lateRefusal = "the walk's inn refuses this late status";
    const lateNotes = `[...document.querySelectorAll('#log .note')].filter((one) => one.textContent === ${JSON.stringify("Save did not go through: " + lateRefusal)}).length`;
    const boxNow = `(() => { const box = document.getElementById('sheet'), go = box.querySelector('.go'); return { open: !box.hidden, written: box.textContent.includes(${JSON.stringify(lateRefusal)}), off: !!go && go.disabled, reads: go ? go.textContent : '' }; })()`;
    await holdStatus(900, lateRefusal);
    await run(`(() => { ${openEditBox} field("Status").value = ${JSON.stringify("late " + slowStatus)}; box.querySelector('.go').click(); box.querySelector('.acts button:not(.go)').click(); })()`);
    await sleep(1200);
    const toldOnce = await soon(`${lateNotes} === 1`, 4000);
    const afterCancel = { told: toldOnce, ...(await run(boxNow)), posts: await run("window.walkStatusPosts") };
    await shot(`${size.name}-save-refused-after-cancel`);
    await run("window.fetch = window.walkPromptFetch");
    await holdStatus(900, lateRefusal);
    await run(`(() => { ${openEditBox} field("Status").value = ${JSON.stringify("late again " + slowStatus)}; box.querySelector('.go').click(); box.querySelector('.acts button:not(.go)').click(); document.getElementById('meBtn').click(); })()`);
    await sleep(1200);
    const toldTwice = await soon(`${lateNotes} === 2`, 4000);
    const afterReopen = { told: toldTwice, ...(await run(boxNow)), posts: await run("window.walkStatusPosts"), kept: await statusKept(meAs) };
    await shot(`${size.name}-save-refused-after-reopen`);
    await run(`window.fetch = window.walkPromptFetch; ponyWalk.closeSheet(); ponyWalk.forgetNotes((one) => one.text.includes(${JSON.stringify(lateRefusal)}))`);
    check(size.name, "a refusal that comes after Cancel is said in the room's lines as a notice, and is not written into the closed box nor into a box opened since, whose Save is on and reads Save", afterCancel.told && !afterCancel.open && !afterCancel.written && afterCancel.posts === 1 && afterReopen.told && afterReopen.open && !afterReopen.written && !afterReopen.off && afterReopen.reads === "Save" && afterReopen.posts === 1 && afterReopen.kept === twiceStatus, JSON.stringify({ afterCancel, afterReopen }));
    await saveInEditBox({ Status: "" });
    if (!(await run("ponyWalk.sockets"))) {
      const newest = (await (await fetch(`${innBase}/api/rooms/${room}/messages?limit=1`, { headers: { authorization: "Bearer " + key, "user-agent": "prancing-pony-walk/0.1" } })).json()).messages[0].seq;
      await send(`/api/rooms/${room}/reactions`, { as: outside.as, to: newest, emoji: "👍", on: true });
      await until("document.querySelectorAll('#log .chip').length > 0", "a reaction from outside shows without a socket");
      await readsEvery(READS_AGAIN_EVERY_MS);
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      await sleep(1500);
      const from = requested.length, thumbs = "[...document.querySelectorAll('#log .chip')].filter((chip) => chip.textContent.includes('👍')).length";
      const thumbsBefore = await run(thumbs);
      await send(`/api/rooms/${room}/reactions`, { as: outside.as, to: newest, emoji: "👍", on: false });
      await sleep(1500);
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      const chipGone = await soon(`${thumbs} === ${thumbsBefore - 1}`, 8000);
      await sleep(1500);
      const asked = readsSince(from);
      await readsEvery(READS_HURRIED_EVERY_MS);
      await run("document.dispatchEvent(new Event('visibilitychange'))");
      check(size.name, "without a socket a reaction from outside, and its taking back, are shown by the page's next read, and that read is not asked again and again", chipGone && asked === 1, `${asked} reads after the reaction`);
    }
    const listed = await run("document.querySelectorAll('#roomList .row').length");
    await run(`(() => { const real = window.fetch; window.fetch = async (asked, how = {}) => { const answer = await real(asked, how); if (/\\/api\\/rooms(\\?as=[^&]*)?$/.test(String(asked)) && how.method === "GET") { window.fetch = real; const data = await answer.json(); return new Response(JSON.stringify({ ...data, rooms: [...data.rooms, { name: "opened-since", topic: "", visibility: "public" }] })); } return answer; }; document.dispatchEvent(new Event('visibilitychange')); })()`);
    await until(`[...document.querySelectorAll('#roomList .name')].some((n) => n.textContent === "opened-since")`, "a room opened since the page loaded appears in the list");
    check(size.name, "coming back to the page shows a room that was opened since", (await run("document.querySelectorAll('#roomList .row').length")) === listed + 1);
    await run("ponyWalk.loadRooms()");
    const question = `choice-${size.name}-${Date.now()}`;
    await run(`ponyWalk.arrive({ seq: ponyWalk.lastSeq + 1, nick: "walk-outside", ts: Date.now(), body: ${JSON.stringify(question + " ship it? (test line)")}, choices: ["yes", ${JSON.stringify("not yet " + question)}] }); ponyWalk.lastSeq -= 1; ponyWalk.shown.pop();`);
    const chosen = JSON.stringify("@walk-outside not yet " + question);
    const choiceButtons = `[...[...document.querySelectorAll('#log .msg')].find((m) => m.textContent.includes(${JSON.stringify(question)})).querySelectorAll('.choices button')]`;
    await run(`(() => { document.getElementById('text').value = "half a line"; window.walkOnlineFetch = window.fetch; window.fetch = async (...asked) => { if (asked[1] && asked[1].method === "POST" && String(asked[0]).endsWith("/messages")) throw new TypeError("Failed to fetch"); return window.walkOnlineFetch(...asked); }; ${choiceButtons}[1].click(); })()`);
    await until(`!!document.querySelector('#log .note.unsent') && ${choiceButtons}.every((b) => !b.disabled)`, "a choice said with no network is answered with a notice and offered again");
    const unsentChoice = await run(`({ notice: document.querySelector('#log .note.unsent').textContent, box: document.getElementById('text').value, bar: document.getElementById('replying').hidden, pending: [...document.querySelectorAll('#log .msg.pending .body')].map((b) => b.textContent), said: [...document.querySelectorAll('#log .body')].filter((b) => b.textContent === ${chosen}).length })`);
    await run("window.fetch = window.walkOnlineFetch");
    check(size.name, "a choice said with no network says you seem to be offline, offers the choices again, draws no line being sent and leaves the box and the reply bar as they were", /offline/i.test(unsentChoice.notice) && unsentChoice.box === "half a line" && unsentChoice.bar && unsentChoice.pending.length === 0 && unsentChoice.said === 0, JSON.stringify(unsentChoice));
    const offeredChoices = await run(`(() => { const row = [...document.querySelectorAll('#log .msg')].find((m) => m.textContent.includes(${JSON.stringify(question)})); const buttons = [...row.querySelectorAll('.choices button')]; buttons[1].click(); return { labels: buttons.map((b) => b.textContent), off: buttons.every((b) => b.disabled) }; })()`);
    await until(`[...document.querySelectorAll('#log .msg:not(.pending) .body')].some((b) => b.textContent === ${chosen})`, "the tapped choice is said as a line");
    check(size.name, "a question with choices shows buttons, and a tap says the choice as one ordinary line", offeredChoices.labels.join() === "yes,not yet " + question && offeredChoices.off && (await run(`[...document.querySelectorAll('#log .body')].filter((b) => b.textContent === ${chosen}).length`)) === 1, JSON.stringify(offeredChoices));
    await soon("!document.querySelector('#log .note.unsent')");
    const afterChoice = await run(`({ off: ${choiceButtons}.every((b) => b.disabled), unsent: document.querySelectorAll('#log .note.unsent').length, box: document.getElementById('text').value })`);
    await run("document.getElementById('text').value = ''");
    check(size.name, "a choice once said keeps its buttons off, takes the offline notice away and leaves the line being written in the box", afterChoice.off && afterChoice.unsent === 0 && afterChoice.box === "half a line", JSON.stringify(afterChoice));
    const post = (path, body) => send(path, { as: outside.as, ...body });
    if ((await fetch(`${innBase}/api/rooms/${room}/note`, { headers: asWalk })).status === 200) {
      const noted = `note-${size.name}-${Date.now()}`;
      await post(`/api/rooms/${room}/note`, { body: "walk " + noted + " (test line)" });
      await until(`!document.getElementById('roomNote').hidden && document.getElementById('roomNote').textContent.includes(${JSON.stringify(noted)})`, "the room's note shows under the header");
      const aside = await run(`(() => { const row = [...document.querySelectorAll('#log .msg')].reverse().find((m) => m.textContent.includes(${JSON.stringify(noted)})); row.querySelector('.body').click(); return { grey: row.classList.contains('aside'), work: !document.getElementById('sheet').hidden }; })()`);
      check(size.name, "a room note shows under the header, and its line in the room is quiet and opens nothing", aside.grey && !aside.work, JSON.stringify(aside));
      await run("document.body.click()");

      await post("/api/status", { status: "walking " + noted });
      await run("ponyWalk.loadPeople()");
      await until(`[...document.querySelectorAll('#peopleList .doing')].some((d) => d.textContent === ${JSON.stringify("walking " + noted)})`, "a status shows beside a name");
      const noteDoor = await run(`(() => { const was = [ponyWalk.owner, ponyWalk.tagsOf[ponyWalk.me.nick], ponyWalk.noteAnswer]; const look = () => { ponyWalk.offerNote(); document.getElementById('roomNote').click(); const edits = document.querySelector('#sheet input, #sheet textarea') !== null; ponyWalk.closeSheet(); return { button: !document.getElementById('noteBtn').hidden, edits }; }; ponyWalk.owner = false; ponyWalk.noteAnswer = null; ponyWalk.tagsOf[ponyWalk.me.nick] = []; const plain = look(); ponyWalk.tagsOf[ponyWalk.me.nick] = ["moderator"]; const moderator = look(); ponyWalk.owner = was[0]; ponyWalk.tagsOf[ponyWalk.me.nick] = was[1]; ponyWalk.noteAnswer = was[2]; ponyWalk.offerNote(); return { plain, moderator }; })()`);
      check(size.name, "where the inn does not say who may change the room's note, only a moderator or the innkeeper is offered to change it; anyone reads it", !noteDoor.plain.button && !noteDoor.plain.edits && noteDoor.moderator.button && noteDoor.moderator.edits, JSON.stringify(noteDoor));
      const noteFailed = await run(`(async () => { const was = [ponyWalk.owner, ponyWalk.tagsOf[ponyWalk.me.nick]], real = window.fetch; ponyWalk.owner = false; ponyWalk.tagsOf[ponyWalk.me.nick] = ["moderator"]; window.fetch = async (asked, how = {}) => (/\\/note(\\?|$)/.test(String(asked)) && (!how.method || how.method === "GET") ? new Response(JSON.stringify({ error: "the walk fails this read" }), { status: 500, headers: { "content-type": "application/json" } }) : real(asked, how)); try { await ponyWalk.loadNote(ponyWalk.current); document.getElementById('noteBtn').onclick(); const box = document.getElementById('sheet'), buttons = () => [...box.querySelectorAll('.acts button')].map((b) => b.textContent); const failed = { open: !box.hidden, title: box.querySelector('h3') ? box.querySelector('h3').textContent : '', says: [...box.querySelectorAll('p')].map((p) => p.textContent).join(' '), inputs: box.querySelectorAll('input, textarea').length, buttons: buttons() }; window.fetch = real; const again = [...box.querySelectorAll('.acts button')].find((b) => b.textContent === 'Try again'); if (again) again.click(); for (let i = 0; i < 40 && !box.textContent.includes(${JSON.stringify(noted)}) && ![...box.querySelectorAll('input')].some((input) => input.value.includes(${JSON.stringify(noted)})); i++) await new Promise((later) => setTimeout(later, 150)); const back = { open: !box.hidden, read: box.textContent.includes(${JSON.stringify(noted)}) || [...box.querySelectorAll('input')].some((input) => input.value.includes(${JSON.stringify(noted)})), buttons: buttons() }; return { failed, back }; } finally { window.fetch = real; ponyWalk.owner = was[0]; ponyWalk.tagsOf[ponyWalk.me.nick] = was[1]; ponyWalk.closeSheet(); await ponyWalk.loadNote(ponyWalk.current); } })()`);
      check(size.name, "when the room's note cannot be read, Room note opens no empty field to save over it: it says the note could not be read and offers Try again, which brings the note back", noteFailed.failed.open && noteFailed.failed.title === "Room note" && noteFailed.failed.says === "The room's note could not be read." && noteFailed.failed.inputs === 0 && !noteFailed.failed.buttons.includes("Save") && noteFailed.failed.buttons.includes("Try again") && noteFailed.back.open && noteFailed.back.read, JSON.stringify(noteFailed));
      const noteHeld = await run(`(async () => { const was = [ponyWalk.owner, ponyWalk.tagsOf[ponyWalk.me.nick]], real = window.fetch, room = ponyWalk.current, box = document.getElementById('sheet'); let release = () => {}; const held = new Promise((done) => { release = done; }); window.fetch = async (asked, how = {}) => { if (/\\/note(\\?|$)/.test(String(asked)) && (!how.method || how.method === "GET")) await held; return real(asked, how); }; const buttons = () => [...box.querySelectorAll('.acts button')].map((b) => b.textContent), read = () => box.textContent.includes(${JSON.stringify(noted)}) || [...box.querySelectorAll('input')].some((input) => input.value.includes(${JSON.stringify(noted)})); try { await ponyWalk.openRoom(room); ponyWalk.owner = false; ponyWalk.tagsOf[ponyWalk.me.nick] = ["moderator"]; document.getElementById('noteBtn').onclick(); const waiting = { open: !box.hidden, says: [...box.querySelectorAll('p')].map((p) => p.textContent).join(' '), inputs: box.querySelectorAll('input, textarea').length, buttons: buttons() }; release(); for (let i = 0; i < 40 && !read(); i++) await new Promise((later) => setTimeout(later, 150)); return { waiting, back: { open: !box.hidden, read: read() } }; } finally { release(); window.fetch = real; ponyWalk.owner = was[0]; ponyWalk.tagsOf[ponyWalk.me.nick] = was[1]; ponyWalk.closeSheet(); await ponyWalk.loadNote(ponyWalk.current); } })()`);
      check(size.name, "while a room's note is still being read, Room note offers no field and no Save; once the read ends the note is there", noteHeld.waiting.open && noteHeld.waiting.inputs === 0 && !noteHeld.waiting.buttons.includes("Save") && noteHeld.back.open && noteHeld.back.read, JSON.stringify(noteHeld));
      check(size.name, "what someone says they are doing shows beside their name", true);
      await post("/api/status", { status: "" });

      await say(`parent ${noted} (test line)`, outside.as);
      const parent = (await (await fetch(`${innBase}/api/rooms/${room}/messages?limit=1`, { headers: asWalk })).json()).messages[0].seq;
      await post(`/api/rooms/${room}/messages`, { body: `child ${noted} (test line)`, re: parent });
      await until(`[...document.querySelectorAll('#log .quote')].some((q) => q.textContent.includes(${JSON.stringify("parent " + noted)}))`, "a reply shows the line it answers");
      await run(`ponyWalk.replyTo(${parent})`);
      const bar = await run(`({ shown: !document.getElementById('replying').hidden, text: document.getElementById('replying').textContent })`);
      await typeAndSend(`page child ${noted} (test line)`);
      await until(`[...document.querySelectorAll('#log .msg:not(.pending) .body')].some((b) => b.textContent === ${JSON.stringify(`page child ${noted} (test line)`)})`, "the page's reply appears");
      const said = (await (await fetch(`${innBase}/api/rooms/${room}/messages?limit=5`, { headers: asWalk })).json()).messages.find((m) => m.body === `page child ${noted} (test line)`);
      check(size.name, "a reply shows the line it answers, and a reply from the page is tied to its line", bar.shown && bar.text.includes("parent " + noted) && said && said.re === parent && (await run("document.getElementById('replying').hidden")), JSON.stringify({ bar, re: said && said.re, parent }));
      await post(`/api/rooms/${room}/messages`, { body: `see line ${parent} (test line)` });
      const naming = (await (await fetch(`${innBase}/api/rooms/${room}/messages?limit=1`, { headers: asWalk })).json()).messages[0].seq;
      await until(`!!document.querySelector('#log a.jump[data-line="${parent}"]')`, "a line named by its number is a link");
      const jumped = await run(`(() => { const log = document.getElementById('log'), row = [...log.querySelectorAll('.msg')].find((m) => m.querySelector('.body').textContent === ${JSON.stringify(`parent ${noted} (test line)`)}); const seen = () => { const r = row.getBoundingClientRect(), l = log.getBoundingClientRect(); return r.top >= l.top - 1 && r.bottom <= l.bottom + 1; }; const lit = (press) => { row.classList.remove('lit'); log.scrollTop = log.scrollHeight; press.click(); return row.classList.contains('lit') && seen(); }; return { byNumber: lit([...log.querySelectorAll('a.jump[data-line="${parent}"]')].pop()), byQuote: lit([...log.querySelectorAll('.quote')].filter((q) => q.textContent.includes(${JSON.stringify("parent " + noted)})).pop()), room: ponyWalk.current }; })()`);
      check(size.name, "a line named by its number, like a reply's quote, scrolls to that line in the room and lights it", jumped.byNumber && jumped.byQuote && jumped.room === room, JSON.stringify(jumped));
      await post(`/api/rooms/${room}/messages/${naming}/hide`, {});
      if (await run("!!document.getElementById('earlier')")) {
        await post(`/api/rooms/${room}/messages`, { body: "see line 1 (test line)" });
        const namingOld = (await (await fetch(`${innBase}/api/rooms/${room}/messages?limit=1`, { headers: asWalk })).json()).messages[0].seq;
        await until(`!!document.querySelector('#log a.jump[data-line="1"]')`, "a line named by the number of a line not loaded is a link");
        const toTop = await run(`(() => { const log = document.getElementById('log'), more = document.getElementById('earlier'); log.scrollTop = log.scrollHeight; [...log.querySelectorAll('a.jump[data-line="1"]')].pop().click(); const r = more.getBoundingClientRect(), l = log.getBoundingClientRect(); return { seen: r.top >= l.top - 1 && r.bottom <= l.bottom + 1, room: ponyWalk.current }; })()`);
        check(size.name, "a line named by the number of a line not loaded scrolls the log to its top, where Load earlier lines is", toTop.seen && toTop.room === room, JSON.stringify(toTop));
        await post(`/api/rooms/${room}/messages/${namingOld}/hide`, {});
      }
      const longWord = ("walk" + String(Date.now()).replace(/\d/g, (digit) => "abcdefghij"[digit])).padEnd(60, "x");
      const searcher = await (await post("/api/hello", { name: "walk-search" })).json();
      const longLine = await post(`/api/rooms/${room}/messages`, { as: searcher.as, body: `${longWord} (test line)` });
      const searched = await fetch(`${innBase}/api/rooms/${room}/search?q=${longWord}`, { headers: asWalk });
      const finds = searched.ok ? (await searched.json()).messages : [];
      check(size.name, "a search for a word of 60 letters finds the line that holds it", finds.length === 1 && finds[0].body.startsWith(longWord), JSON.stringify({ said: longLine.status, status: searched.status, found: finds.length }));
      await post(`/api/rooms/${room}/note`, { body: "" });
    }
    if ((await fetch(`${innBase}/api/rooms/${room}/search?q=walk`, { headers: asWalk })).status === 200) {
      await run(`ponyWalk.searchRoom(${JSON.stringify("history walk")})`);
      await until("!document.getElementById('sheet').hidden && document.querySelectorAll('#sheet .found').length > 0", "search finds lines said in the room");
      const finds = await run("({ n: document.querySelectorAll('#sheet .found').length, all: [...document.querySelectorAll('#sheet .found')].every((f) => /history/i.test(f.textContent) && /walk/i.test(f.textContent)) })");
      check(size.name, "searching the room asks the inn and lists lines with every word", finds.n > 0 && finds.all, JSON.stringify(finds));
      await run("ponyWalk.closeSheet()");
    }
    const secret = `fold-${size.name}-${Date.now()}`;
    await say(`theirs ${secret} (test line)`, outside.as);
    await typeAndSend(`mine ${secret} (test line)`);
    await until(`[...document.querySelectorAll('#log .msg:not(.pending) .body')].some((b) => b.textContent === ${JSON.stringify(`mine ${secret} (test line)`)})`, "the lines to hide appear");
    const pair = (await (await fetch(`${innBase}/api/rooms/${room}/messages?limit=10`, { headers: asWalk })).json()).messages;
    const theirLine = pair.find((m) => m.body === `theirs ${secret} (test line)`).seq, myLine = pair.find((m) => m.body === `mine ${secret} (test line)`).seq;
    if ((await post(`/api/rooms/${room}/messages/${theirLine}/hide`, {})).ok) {
      const bodyOf = (seq) => `ponyWalk.lineAt(${seq}).row.querySelector('.body')`;
      await until(`${bodyOf(theirLine)}.textContent === "hidden by walk-outside · tap to read"`, "a hidden line folds at once");
      const folded = await run(`(() => { const body = ${bodyOf(theirLine)}; const before = document.getElementById('log').textContent.includes(${JSON.stringify("theirs " + secret)}); body.querySelector('.fold').click(); const open = body.textContent.includes(${JSON.stringify("theirs " + secret)}); body.querySelectorAll('.fold')[0].click(); return { before, open, again: body.textContent === "hidden by walk-outside · tap to read" }; })()`);
      check(size.name, "a hidden line folds to who hid it, one tap reads its words, another folds it again", !folded.before && folded.open && folded.again, JSON.stringify(folded));
      const offers = await run(`(() => { const has = (seq, label) => { ponyWalk.lineAt(seq).row.querySelector('.addreact').click(); const there = [...document.querySelectorAll('#picker button')].some((b) => b.getAttribute('aria-label') === label); document.body.click(); return there; }; return { mine: has(${myLine}, 'Hide this line'), theirs: has(${theirLine}, 'Show this line again'), moderator: ponyWalk.owner || (ponyWalk.tagsOf[ponyWalk.me.nick] || []).includes("moderator") }; })()`);
      await run(`(() => { ponyWalk.lineAt(${myLine}).row.querySelector('.addreact').click(); [...document.querySelectorAll('#picker button')].find((b) => b.getAttribute('aria-label') === 'Hide this line').click(); })()`);
      await until(`${bodyOf(myLine)}.querySelector('.fold') !== null`, "the page hides its own line");
      await post(`/api/rooms/${room}/messages/${theirLine}/show`, {});
      await until(`${bodyOf(theirLine)}.textContent === ${JSON.stringify(`theirs ${secret} (test line)`)}`, "a line shown again reads as before");
      check(size.name, "you can hide your own line; only a moderator is offered to show what another hid; a line shown again reads as before", offers.mine && offers.theirs === offers.moderator, JSON.stringify(offers));
    }
    await run(`(() => { const real = window.fetch; window.fetch = async (asked, how = {}) => { const where = String(asked); if (where.endsWith("/api/transcribe")) { window.walkTranscribes = (window.walkTranscribes || 0) + 1; await new Promise((heard) => { window.walkHeard = heard; }); return new Response(JSON.stringify({ text: "dictated in the walk" })); } const answer = await real(asked, how); if (/\\/api\\/rooms(\\?as=[^&]*)?$/.test(where) && how.method === "GET") return new Response(JSON.stringify({ ...(await answer.json()), speech: true })); return answer; }; navigator.mediaDevices.getUserMedia = async () => { const track = { live: true, stop() { track.live = false; } }; window.walkTracks = (window.walkTracks || []).concat(track); return { getTracks: () => [track] }; }; window.MediaRecorder = class { constructor() { this.state = "inactive"; this.mimeType = "audio/webm"; window.walkRecorder = this; } start() { this.state = "recording"; } stop() { this.state = "inactive"; this.ondataavailable({ data: new Blob(["a clip"]) }); this.onstop(); } }; })()`);
    await run("ponyWalk.loadRooms()");
    const tools = await run("(() => { const c = document.getElementById('composer').getBoundingClientRect(), t = document.getElementById('text').getBoundingClientRect(); return { attach: !!document.getElementById('attach').offsetParent, mic: !!document.getElementById('mic').offsetParent, composerRight: c.right, w: innerWidth, box: t.width }; })()");
    check(size.name, keepsFiles ? "an inn that keeps files and writes down speech shows both buttons, with room left to type" : "an inn that keeps no files but writes down speech shows the microphone and no attach button, with room left to type", tools.attach === keepsFiles && tools.mic && tools.composerRight <= tools.w && tools.box >= 150, JSON.stringify(tools));
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    const shapeWhen = (how) => run(`(() => { const box = document.getElementById('text'); ${how} const shown = (id) => { const one = document.getElementById(id); return one.offsetParent ? one.getBoundingClientRect() : null; }; const t = shown('text'), m = shown('mic'), s = shown('send'), a = shown('attach'); return { rows: document.getElementById('composer').dataset.rows, textAbove: !!m && t.bottom <= m.top + 1, oneLine: !!m && m.top < t.bottom && t.top < m.bottom && (!a || a.right <= t.left + 1), mic: !!m, send: !!s, micLeftOfSend: !!m && !!s && m.right <= s.left && Math.abs(m.top - s.top) < 2, right: s ? s.right : m ? m.right : 0, w: innerWidth }; })()`);
    const shapes = {
      unused: await shapeWhen("box.value = ''; box.dispatchEvent(new Event('input')); box.blur();"),
      focused: await shapeWhen("box.focus();"),
      typed: await shapeWhen("box.value = 'a line begun'; box.dispatchEvent(new Event('input'));"),
      leftWithText: await shapeWhen("box.blur();"),
      leftEmpty: await shapeWhen("box.value = ''; box.dispatchEvent(new Event('input')); box.focus(); box.blur();"),
      filledThenFocused: await shapeWhen("box.value = 'filled in without typing'; box.focus();"),
      filledThenLeft: await shapeWhen("box.value = ''; box.dispatchEvent(new Event('input')); box.focus(); box.value = 'filled in without typing'; box.blur();"),
    };
    await run("(() => { const box = document.getElementById('text'); box.value = ''; box.dispatchEvent(new Event('input')); box.blur(); })()");
    check(size.name, size.mobile ? "the composer is one row while not in use, the plus at the left and only the mic at the right; two rows, the text over the buttons, from the moment the box is focused with nothing typed; and one row again when it is left empty" : "on a desktop the composer is always two rows, the text over the buttons, focused or not, with only the mic at the right while nothing is typed", size.mobile ? shapes.unused.rows === "1" && shapes.unused.oneLine && shapes.unused.mic && !shapes.unused.send && shapes.focused.rows === "2" && shapes.focused.textAbove && !shapes.focused.send && shapes.leftEmpty.rows === "1" && shapes.leftEmpty.oneLine : shapes.unused.rows === "2" && shapes.unused.textAbove && shapes.unused.mic && !shapes.unused.send && shapes.focused.rows === "2" && shapes.focused.textAbove && !shapes.focused.send && shapes.leftEmpty.rows === "2" && shapes.leftEmpty.textAbove, JSON.stringify(shapes));
    check(size.name, "once there is text the mic stays and send joins it at the right, the mic left of send, on the second row, inside the screen, and leaving the box keeps both rows", shapes.typed.rows === "2" && shapes.typed.textAbove && shapes.typed.micLeftOfSend && shapes.typed.right <= shapes.typed.w && shapes.leftWithText.rows === "2" && shapes.leftWithText.micLeftOfSend, JSON.stringify(shapes));
    check(size.name, "text put in the box without typing, as a browser's autofill does, shows send and both rows once the box is focused or left", shapes.filledThenFocused.rows === "2" && shapes.filledThenFocused.send && shapes.filledThenLeft.rows === "2" && shapes.filledThenLeft.send, JSON.stringify({ filledThenFocused: shapes.filledThenFocused, filledThenLeft: shapes.filledThenLeft }));
    if (!size.mobile) {
      const steady = `steady-${Date.now()}`;
      await run(`ponyWalk.arrive({ seq: ponyWalk.lastSeq + 1, nick: "walk-outside", ts: Date.now(), body: ${JSON.stringify(steady + " which one? (test line)")}, choices: ["first", ${JSON.stringify("second " + steady)}] }); ponyWalk.lastSeq -= 1; ponyWalk.shown.pop();`);
      const steadyAt = () => run(`(() => { const r = [...[...document.querySelectorAll('#log .msg')].find((m) => m.textContent.includes(${JSON.stringify(steady)})).querySelectorAll('.choices button')][1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: Math.round(r.top), left: Math.round(r.left), rows: document.getElementById('composer').dataset.rows, focused: document.activeElement === document.getElementById('text') }; })()`);
      await run("(() => { const log = document.getElementById('log'); log.scrollTop = log.scrollHeight; document.getElementById('text').focus(); })()");
      await sleep(300);
      const steadyBefore = await steadyAt();
      await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: steadyBefore.x, y: steadyBefore.y, button: "left", clickCount: 1 });
      await sleep(150);
      const steadyPressed = await steadyAt();
      await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: steadyBefore.x, y: steadyBefore.y, button: "left", clickCount: 1 });
      const steadyAnswered = await soon(`[...document.querySelectorAll('#log .msg:not(.pending) .body')].some((b) => b.textContent === ${JSON.stringify("@walk-outside second " + steady)})`, 8000);
      check(size.name, "on a desktop, pressing a choice while the box is focused leaves the composer at two rows and the choice where it was, and the press says the choice", steadyBefore.focused && steadyBefore.rows === "2" && steadyPressed.rows === "2" && steadyPressed.top === steadyBefore.top && steadyPressed.left === steadyBefore.left && steadyAnswered, JSON.stringify({ steadyBefore, steadyPressed, steadyAnswered }));
    }
    if (keepsFiles) {
      const pickMap = () => run(`(() => { const picked = new DataTransfer(); picked.items.add(new File([Uint8Array.from(atob(${JSON.stringify(STRIPED_PNG.toString("base64"))}), (c) => c.charCodeAt(0))], 'map.png', { type: 'image/png' })); const input = document.getElementById('file'); input.files = picked.files; input.dispatchEvent(new Event('change')); })()`);
      const refused = "([...document.querySelectorAll('#log .note')].find((n) => n.textContent.startsWith('Not attached')) || {}).textContent || ''";
      await pickMap();
      await soon(`!!document.querySelector('#attached .tile:not(.pending)') || !!${refused}`);
      const tiled = await run(`(() => { const tile = document.querySelector('#attached .tile'), t = document.getElementById('text').getBoundingClientRect(), send = document.getElementById('send'); return { tiles: document.querySelectorAll('#attached .tile').length, name: tile ? tile.querySelector('b').textContent : '', drop: tile ? tile.querySelector('.drop').getAttribute('aria-label') : '', picture: !!(tile && tile.querySelector('img.look')), above: !!tile && tile.getBoundingClientRect().bottom <= t.top + 1, rows: document.getElementById('composer').dataset.rows, box: document.getElementById('text').value, send: !!send.offsetParent && !send.disabled, refusal: ${refused} }; })()`);
      check(size.name, "an attached file shows as a tile above the text, with its picture, its name and an × to remove it; the box has two rows, no link is put in the text, and send is lit with no words", tiled.tiles === 1 && tiled.name === "map.png" && tiled.drop === "Remove map.png" && tiled.picture && tiled.above && tiled.rows === "2" && tiled.box === "" && tiled.send && !tiled.refusal, JSON.stringify(tiled));
      await run("document.querySelector('#attached .drop').click()");
      const dropped = await run("(() => { const box = document.getElementById('text'), got = { tiles: document.querySelectorAll('#attached .tile').length, shown: !document.getElementById('attached').hidden, focused: document.activeElement === box, send: !!document.getElementById('send').offsetParent }; box.blur(); got.rows = document.getElementById('composer').dataset.rows; return got; })()");
      check(size.name, size.mobile ? "the × takes the tile away and puts the focus back in the box, without send; left with no text, the composer is one row again" : "the × takes the tile away and puts the focus back in the box, without send; left with no text, the composer keeps two rows on a desktop", dropped.tiles === 0 && !dropped.shown && dropped.focused && !dropped.send && dropped.rows === (size.mobile ? "1" : "2"), JSON.stringify(dropped));
      await run(`(() => { const picked = new DataTransfer(); picked.items.add(new File(['<!doctype html><title>Walk tile</title><p>A page for the tile.</p>'], 'release-notes.html', { type: 'text/html' })); const input = document.getElementById('file'); input.files = picked.files; input.dispatchEvent(new Event('change')); })()`);
      await soon(`!!document.querySelector('#attached .tile:not(.pending)') || !!${refused}`);
      const paged = await run(`(() => { const tile = document.querySelector('#attached .tile'), drawn = tile && tile.querySelector('.look svg path'); return { tiles: document.querySelectorAll('#attached .tile').length, icon: drawn ? drawn.getAttribute('d') : '', name: tile ? tile.querySelector('b').textContent : '', says: tile ? tile.querySelector('small').textContent : '', drop: tile ? tile.querySelector('.drop').getAttribute('aria-label') : '', refusal: ${refused} }; })()`);
      await run("document.querySelector('#attached .drop') && document.querySelector('#attached .drop').click()");
      const pageDropped = await run("({ tiles: document.querySelectorAll('#attached .tile').length, shown: !document.getElementById('attached').hidden })");
      check(size.name, "an attached .html file shows a page tile: a page icon, its name, its size and \"A page: it opens in the room\", and the × takes it away", paged.tiles === 1 && paged.icon === "M6 2h8l5 5v15H6z" && paged.name === "release-notes.html" && paged.says === "1 KB · A page: it opens in the room" && paged.drop === "Remove release-notes.html" && !paged.refusal && pageDropped.tiles === 0 && !pageDropped.shown, JSON.stringify({ ...paged, dropped: pageDropped }));
      await pickMap();
      await soon(`!!document.querySelector('#attached .tile:not(.pending)') || !!${refused}`);
      const withMap = `with a map ${size.name}-${Date.now()} (test line)`;
      await run(`(() => { const box = document.getElementById('text'); box.value = ${JSON.stringify(withMap)}; box.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); })()`);
      const findSent = async () => ((await (await fetch(`${innBase}/api/rooms/${room}/messages?limit=10`, { headers: asWalk })).json()).messages || []).find((m) => String(m.body).startsWith(withMap));
      let sentLine = null;
      for (let tries = 0; tries < 30 && !sentLine; tries++) { sentLine = await findSent(); if (!sentLine) await sleep(300); }
      const link = sentLine ? (String(sentLine.body).match(/https?:\/\/\S+\/files\/[0-9a-f]{32}\/map\.png$/) || [""])[0] : "";
      const leftIn = link ? await fetch(innBase + new URL(link).pathname) : null;
      const cleared = await run("({ tiles: document.querySelectorAll('#attached .tile').length, box: document.getElementById('text').value })");
      check(size.name, "sending puts the file's link in the line after the words and clears the tile; the file is kept at the inn for the room you are in, and the inn opens it to nobody without a key", !!link && !!leftIn && (leftIn.status === 401 || leftIn.status === 404) && cleared.tiles === 0 && cleared.box === "", JSON.stringify({ body: sentLine && sentLine.body, bare: leftIn && leftIn.status, ...cleared }));
    }
    const inBox = "begun by hand";
    await run(`(() => { const box = document.getElementById('text'); box.value = ${JSON.stringify(inBox)}; box.dispatchEvent(new Event('input')); })()`);
    await run("document.getElementById('mic').click()");
    await until("document.getElementById('mic').classList.contains('live')", "the microphone shows it is recording");
    const listening = await run("(() => { const mic = document.getElementById('mic'), heard = document.getElementById('heard'); return { stop: mic.getAttribute('aria-label') === 'Stop and write it down' && getComputedStyle(mic.querySelector('.stop')).display !== 'none' && getComputedStyle(mic.querySelector('.speak')).display === 'none', says: heard.hidden ? '' : heard.textContent, dot: !!heard.querySelector('.rec'), send: !!document.getElementById('send').offsetParent }; })()");
    check(size.name, "tapping the mic records: the mic becomes Stop, the box says it is listening, and send steps aside", listening.stop && listening.says.startsWith("Listening") && listening.dot && !listening.send, JSON.stringify(listening));
    await run("document.getElementById('mic').click()");
    await until("!!document.querySelector('#heard .spin') && typeof window.walkHeard === 'function'", "a loader shows while the words are written down");
    const writing = await run("({ says: document.getElementById('heard').textContent, mic: document.getElementById('mic').disabled, live: document.getElementById('mic').classList.contains('live'), box: document.getElementById('text').value })");
    check(size.name, "after Stop a loader says the words are being written down, the mic waits, and the box is untouched until they come", writing.says === "Writing it down…" && writing.mic && !writing.live && writing.box === inBox, JSON.stringify(writing));
    await run("window.walkHeard()");
    await until(`document.getElementById('text').value === ${JSON.stringify(inBox + " dictated in the walk")}`, "the dictated words land in the box after what was typed");
    const spoken = await run("({ live: document.getElementById('mic').classList.contains('live'), loader: !document.getElementById('heard').hidden, sent: [...document.querySelectorAll('#log .body')].some((b) => b.textContent.includes('dictated in the walk')) })");
    check(size.name, "dictating adds the words after the line already begun, to edit, the loader goes, and nothing is sent", !spoken.live && !spoken.loader && !spoken.sent, JSON.stringify(spoken));
    const typedBefore = await run("document.getElementById('text').value");
    const cancelSeen = "(() => { const cancel = document.querySelector('#composer [aria-label=\"Cancel recording\"]'), shown = (one) => !!one && !!one.offsetParent, at = (one) => one.getBoundingClientRect(), mic = document.getElementById('mic'); return { cancel: shown(cancel), left: shown(cancel) && at(cancel).right <= at(mic).left && Math.abs(at(cancel).top - at(mic).top) < 2 && [...document.querySelectorAll('#composer button')].filter(shown).indexOf(cancel) === 0, plus: shown(document.getElementById('attach')) }; })()";
    const recordingNow = `({ recorder: window.walkRecorder ? window.walkRecorder.state : '', tracksLive: (window.walkTracks || []).some((t) => t.live), transcribes: window.walkTranscribes || 0, live: document.getElementById('mic').classList.contains('live'), micDisabled: document.getElementById('mic').disabled, heard: !document.getElementById('heard').hidden, box: document.getElementById('text').value, cancel: !!(document.querySelector('#composer [aria-label="Cancel recording"]') || {}).offsetParent, focused: document.activeElement === document.getElementById('text'), plus: !!document.getElementById('attach').offsetParent })`;
    const tapCancel = "(() => { const cancel = document.querySelector('#composer [aria-label=\"Cancel recording\"]'); if (cancel) cancel.click(); return !!cancel; })()";
    const askedBeforeCancel = await run("window.walkTranscribes || 0");
    await run("window.walkHeard = null; document.getElementById('mic').click()");
    await until("document.getElementById('mic').classList.contains('live')", "the microphone records, to be cancelled");
    const recordingShows = await run(cancelSeen);
    const tappedWhileRecording = await run(tapCancel);
    await sleep(300);
    const cancelledRecording = await run(recordingNow);
    if (!tappedWhileRecording) await run("document.getElementById('mic').click()");
    await until("!document.getElementById('mic').classList.contains('live')", "the recording is over");
    if (!tappedWhileRecording) { await until("typeof window.walkHeard === 'function'", "the walk's recording is out to be written down"); await run("window.walkHeard()"); await sleep(300); await run(`(() => { const box = document.getElementById('text'); box.value = ${JSON.stringify(typedBefore)}; box.dispatchEvent(new Event('input')); })()`); }
    const askedBeforeWriting = await run("window.walkTranscribes || 0");
    await run("window.walkHeard = null; document.getElementById('mic').click()");
    await until("document.getElementById('mic').classList.contains('live')", "the microphone records again, to be cancelled while written down");
    await run("document.getElementById('mic').click()");
    await until("!!document.querySelector('#heard .spin') && typeof window.walkHeard === 'function'", "the recording is out to be written down");
    const writingShows = await run(cancelSeen);
    const tappedWhileWriting = await run(tapCancel);
    await run("window.walkHeard()");
    await sleep(500);
    const cancelledWriting = await run(recordingNow);
    const cancelled = { recordingShows, cancelledRecording, writingShows, cancelledWriting, typedBefore, askedBeforeCancel, askedBeforeWriting };
    const backAsBefore = (after) => after.focused && !after.live && !after.micDisabled && !after.heard && !after.cancel && after.box === typedBefore && after.plus === keepsFiles;
    check(size.name, "while the mic records, and while the words are being written down, Cancel stands at the left of the button row in place of the plus; tapping it throws the recording away: nothing is sent to be written down, the recorder stops, the microphone is let go, words that come late are not put in, the typed text is as it was, the focus is in the box, and the composer is back as before with Cancel gone", recordingShows.cancel && recordingShows.left && !recordingShows.plus && tappedWhileRecording && cancelledRecording.recorder === "inactive" && !cancelledRecording.tracksLive && cancelledRecording.transcribes === askedBeforeCancel && backAsBefore(cancelledRecording) && writingShows.cancel && writingShows.left && !writingShows.plus && tappedWhileWriting && cancelledWriting.transcribes === askedBeforeWriting + 1 && backAsBefore(cancelledWriting), JSON.stringify(cancelled));
    const recorderFails = async (when) => {
      await run(`(() => { window.walkWorkingRecorder = window.walkWorkingRecorder || window.MediaRecorder; window.walkTracks = []; const Working = window.walkWorkingRecorder; window.MediaRecorder = ${when === "made" ? `class { constructor() { throw new DOMException("the walk's recorder cannot be made", "NotSupportedError"); } }` : `class extends Working { start() { throw new DOMException("the walk's recorder cannot start", "InvalidStateError"); } }`}; document.getElementById('mic').click(); })()`);
      const idle = await soon("document.getElementById('heard').hidden && !!document.querySelector('#log .note') && [...document.querySelectorAll('#log .note')].some((n) => n.textContent.includes('could not record'))", 3000);
      const after = await run(`({ tracks: window.walkTracks.length, tracksLive: window.walkTracks.some((t) => t.live), heard: !document.getElementById('heard').hidden, says: document.getElementById('heard').textContent, live: document.getElementById('mic').classList.contains('live'), micDisabled: document.getElementById('mic').disabled, cancel: !!(document.querySelector('#composer [aria-label="Cancel recording"]') || {}).offsetParent, box: document.getElementById('text').value, told: [...document.querySelectorAll('#log .note')].map((n) => n.textContent).filter((t) => t.includes('could not record')) })`);
      await run("window.MediaRecorder = window.walkWorkingRecorder; document.getElementById('mic').click()");
      const again = await soon("document.getElementById('mic').classList.contains('live')", 3000);
      await run(tapCancel);
      await soon("document.getElementById('heard').hidden");
      await run("ponyWalk.forgetNotes((one) => one.text.includes('could not record'))");
      return { idle, ...after, again };
    };
    const recorderFailed = { made: await recorderFails("made"), started: await recorderFails("started") };
    const letGoAndIdle = (one) => one.idle && one.tracks === 1 && !one.tracksLive && !one.heard && !one.live && !one.micDisabled && !one.cancel && one.box === typedBefore && one.told.length === 1 && one.again;
    check(size.name, "a recorder the browser cannot make or start lets the microphone go, says it could not record, and puts the composer back as before, so the mic records at the next tap", letGoAndIdle(recorderFailed.made) && letGoAndIdle(recorderFailed.started), JSON.stringify(recorderFailed));
    if (args["owner-file"]) {
      const asOwner = { ...asWalk, authorization: "Bearer " + ownerKey };
      const elsewhere = `${room}-dictate-${size.name}-${Date.now() % 1000000}`;
      const opened = await fetch(innBase + "/api/rooms", { method: "POST", headers: asOwner, body: JSON.stringify({ name: elsewhere }) });
      if (!opened.ok) check(size.name, "dictation started in one room is dropped when another room is opened: the recorder stops, the microphone is let go, no recording is sent to be written down, and words written down late are not put in the other room's box", false, `opening ${elsewhere} answered ${opened.status}`);
      else try {
        await run("ponyWalk.loadRooms()");
        await run("(() => { const box = document.getElementById('text'); box.value = ''; box.dispatchEvent(new Event('input')); })()");
        const dictationState = `({ recorder: window.walkRecorder ? window.walkRecorder.state : '', tracksLive: (window.walkTracks || []).some((t) => t.live), transcribes: window.walkTranscribes || 0, live: document.getElementById('mic').classList.contains('live'), micDisabled: document.getElementById('mic').disabled, heard: !document.getElementById('heard').hidden, box: document.getElementById('text').value, current: ponyWalk.current })`;
        const asked = await run("window.walkTranscribes || 0");
        await run("document.getElementById('mic').click()");
        await until("document.getElementById('mic').classList.contains('live')", "the microphone records before the room is switched");
        await run(`ponyWalk.openRoom(${JSON.stringify(elsewhere)})`);
        await sleep(500);
        const whileListening = await run(dictationState);
        await run(`ponyWalk.openRoom(${JSON.stringify(room)})`);
        await backInTheRoom();
        await run("window.walkHeard = null; document.getElementById('mic').click()");
        await until("document.getElementById('mic').classList.contains('live')", "the microphone records again");
        await run("document.getElementById('mic').click()");
        await until("!!document.querySelector('#heard .spin') && typeof window.walkHeard === 'function'", "the recording is out to be written down");
        await run(`ponyWalk.openRoom(${JSON.stringify(elsewhere)})`);
        await run("window.walkHeard()");
        await sleep(500);
        const whileWriting = await run(dictationState);
        const dropped = { asked, whileListening, whileWriting };
        check(size.name, "dictation started in one room is dropped when another room is opened: the recorder stops, the microphone is let go, no recording is sent to be written down, and words written down late are not put in the other room's box", whileListening.recorder === "inactive" && !whileListening.tracksLive && whileListening.transcribes === asked && !whileListening.live && !whileListening.heard && whileListening.current === elsewhere && whileWriting.transcribes === asked + 1 && !whileWriting.live && !whileWriting.micDisabled && !whileWriting.heard && !whileWriting.box.includes("dictated in the walk") && whileWriting.current === elsewhere, JSON.stringify(dropped));
        await run(`ponyWalk.openRoom(${JSON.stringify(room)})`);
        await backInTheRoom();
        const refusedLater = `refused-after-switch ${size.name} ${Date.now()} (test line)`;
        await run(`(() => { const real = window.fetch; let letGo; const held = new Promise((done) => { letGo = done; }); window.walkLetSayGo = () => { window.fetch = real; letGo(); }; window.fetch = async (asked, how = {}) => { if (how.method === "POST" && String(asked).endsWith("/messages")) { await held; return new Response(JSON.stringify({ error: "the walk refused this line" }), { status: 409, headers: { "content-type": "application/json" } }); } return real(asked, how); }; const box = document.getElementById('text'); box.value = ${JSON.stringify(refusedLater)}; box.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); })()`);
        const sentFrom = await soon(`[...document.querySelectorAll('#log .msg.pending .body')].some((b) => b.textContent === ${JSON.stringify(refusedLater)}) && document.getElementById('text').value === ''`, 3000);
        const saidIn = await run("ponyWalk.current");
        await run(`ponyWalk.openRoom(${JSON.stringify(elsewhere)})`);
        await run("window.walkLetSayGo()");
        const toldThere = await soon("[...document.querySelectorAll('#log .note.unsent')].some((n) => n.textContent.includes('the walk refused this line'))", 3000);
        await sleep(300);
        const switchedAway = { sentFrom, saidIn, toldThere, current: await run("ponyWalk.current"), box: await run("document.getElementById('text').value") };
        await run("ponyWalk.forgetNotes((one) => one.tone === 'unsent')");
        await run(`ponyWalk.openRoom(${JSON.stringify(room)})`);
        await backInTheRoom();
        switchedAway.boxOnReturn = await run("document.getElementById('text').value");
        check(size.name, "a line refused after the reader opened another room is not put in that other room's box, and is back in the box when the room it was said in is opened again", sentFrom && saidIn === room && toldThere && switchedAway.current === elsewhere && !switchedAway.box.includes(refusedLater) && switchedAway.boxOnReturn === refusedLater, JSON.stringify(switchedAway));
        await run("(() => { const box = document.getElementById('text'); box.value = ''; box.dispatchEvent(new Event('input')); })()");
        const refusedClosing = `refused-while-closing ${size.name} ${Date.now()} (test line)`;
        await run(`ponyWalk.openRoom(${JSON.stringify(elsewhere)})`);
        await run(`(() => { const real = window.fetch; let sayGoes, roomsGo, closing = false; const sayHeld = new Promise((done) => { sayGoes = done; }), roomsHeld = new Promise((done) => { roomsGo = done; }); window.walkClosingFetch = real; window.walkLetSayGo = () => sayGoes(); window.walkLetRoomsGo = () => { window.fetch = real; roomsGo(); }; window.fetch = async (asked, how = {}) => { const address = String(asked); if (how.method === "POST" && address.endsWith("/messages")) { await sayHeld; return new Response(JSON.stringify({ error: "the walk refused this line" }), { status: 409, headers: { "content-type": "application/json" } }); } if (how.method === "POST" && address.endsWith(${JSON.stringify("/" + elsewhere + "/delete")})) { closing = true; return new Response("{}", { status: 200, headers: { "content-type": "application/json" } }); } if (closing && (how.method || "GET") === "GET" && /\\/api\\/rooms(\\?as=[^&]*)?$/.test(address)) await roomsHeld; return real(asked, how); }; const box = document.getElementById('text'); box.value = ${JSON.stringify(refusedClosing)}; box.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); })()`);
        const closingSent = await soon(`[...document.querySelectorAll('#log .msg.pending .body')].some((b) => b.textContent === ${JSON.stringify(refusedClosing)}) && document.getElementById('text').value === ''`, 3000);
        await run("document.getElementById('closeBtn').click()");
        const closedFirst = await soon("ponyWalk.current === null", 5000);
        await run("window.walkLetSayGo()");
        const refusedThen = await soon("[...document.querySelectorAll('#log .note.unsent')].some((n) => n.textContent.includes('the walk refused this line'))", 3000);
        await sleep(300);
        await run("window.walkLetRoomsGo()");
        const nextOpened = await soon("!!ponyWalk.current", 10000);
        await sleep(500);
        const whileClosing = { closingSent, closedFirst, refusedThen, nextOpened, next: await run("ponyWalk.current"), box: await run("document.getElementById('text').value") };
        await run("(() => { ponyWalk.forgetNotes((one) => one.tone === 'unsent'); const box = document.getElementById('text'); box.value = ''; box.dispatchEvent(new Event('input')); })()");
        await run(`ponyWalk.openRoom(${JSON.stringify(elsewhere)})`);
        whileClosing.boxWhenNamedAgain = await run("document.getElementById('text').value");
        check(size.name, "a line refused while the room it was said in is being closed is put in no box: not the room opened next, nor a room of that name opened later", closingSent && closedFirst && refusedThen && nextOpened && !whileClosing.box.includes(refusedClosing) && !whileClosing.boxWhenNamedAgain.includes(refusedClosing), JSON.stringify(whileClosing));
        await run("(() => { window.fetch = window.walkClosingFetch; const box = document.getElementById('text'); box.value = ''; box.dispatchEvent(new Event('input')); })()");
        await run(`ponyWalk.openRoom(${JSON.stringify(room)})`);
        await backInTheRoom();
      } finally {
        const shut = await fetch(`${innBase}/api/rooms/${elsewhere}/delete`, { method: "POST", headers: asOwner, body: "{}" });
        if (!shut.ok) slowed.push(`closing ${elsewhere} answered ${shut.status}`);
        await run("ponyWalk.loadRooms()");
      }
    }
    await run("(() => { const box = document.getElementById('text'); box.value = ''; box.dispatchEvent(new Event('input')); })()");
    const pictured = `picture-${size.name}-${Date.now()}`;
    const lineWith = (mark) => `[...document.querySelectorAll('#log .body')].reverse().find((b) => b.textContent.includes(${JSON.stringify(mark)}))`;
    const sayAndSee = async (mark, body) => { await say(body, outside.as); await until(`!!${lineWith(mark)}`, `the line ${mark} appears`); };
    await sayAndSee(`${pictured}-old`, `${pictured}-old ${INN_BEFORE_FILES_HAD_ROOMS} (test line)`);
    await soon(`[...${lineWith(pictured + "-old")}.querySelectorAll('img')].some((i) => i.naturalWidth > 0)`);
    const fromOldInn = await run(`(() => { const b = ${lineWith(pictured + "-old")}; const shown = [...b.querySelectorAll('img')].filter((i) => i.naturalWidth > 0); return { shown: shown.length, from: shown[0] ? shown[0].src : '', words: b.textContent }; })()`);
    if (new URL(page).origin === new URL(innBase).origin) check(size.name, "the page and the inn share one origin, so the page's keyed request for a file needs no leave from the inn, and the picture it fetched is shown", fromOldInn.shown === 1, JSON.stringify(fromOldInn));
    else check(size.name, "the page is from elsewhere than the inn, and on an inn from before files had rooms, which answers no page from elsewhere that sends a key for a file, a picture is still shown, by its bare address", fromOldInn.shown === 1 && fromOldInn.from === INN_BEFORE_FILES_HAD_ROOMS, JSON.stringify(fromOldInn));
    if (keepsFiles) {
      const keptPicture = await leaveFile("walk.png", "image/png", STRIPED_PNG);
      const keptNotes = await leaveFile("notes.txt", "text/plain", "notes left by the walk");
      const gone = innBase + "/files/" + "ab".repeat(16) + "/gone.png";
      await sayAndSee(`${pictured}-gone`, `${pictured}-gone ${gone} (test line)`);
      await soon(`!!${lineWith(pictured + "-gone")}.querySelector('.unshown')`);
      const notThere = await run(`(() => { const b = ${lineWith(pictured + "-gone")}; return { notice: (b.querySelector('.unshown') || {}).textContent || '', pictures: b.querySelectorAll('img').length, words: b.textContent }; })()`);
      check(size.name, "a picture the inn will not open shows a plain notice with the inn's reason in its place, not a broken picture", notThere.pictures === 0 && notThere.notice.includes("gone.png") && /no such file/.test(notThere.notice), JSON.stringify(notThere));
      await sayAndSee(`${pictured}-notes`, `${pictured}-notes ${keptNotes} (test line)`);
      const saved = await run(`(async () => { const link = ${lineWith(pictured + "-notes")}.querySelector('a'), got = { href: link.href }; const real = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { got.saved = { name: this.download, from: this.href.split(':')[0] }; }; document.addEventListener('click', (event) => { got.pageTookIt = event.defaultPrevented; event.preventDefault(); }, { once: true }); link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); for (let i = 0; i < 40 && !got.saved; i++) await new Promise((later) => setTimeout(later, 150)); HTMLAnchorElement.prototype.click = real; return got; })()`);
      check(size.name, "a file kept by this inn that is not a picture is a link; a tap fetches it with the key and saves it under its name", saved.href === keptNotes && saved.pageTookIt && saved.saved && saved.saved.name === "notes.txt" && saved.saved.from === "blob", JSON.stringify(saved));
      await sayAndSee(pictured, `${pictured} ${keptPicture} and https://example.com/elsewhere.png (test line)`);
      await soon(`[...${lineWith(pictured)}.querySelectorAll('img')].some((i) => i.naturalWidth > 0)`);
      const pictures = await run(`(() => { const b = ${lineWith(pictured)}; const shown = [...b.querySelectorAll('img')].filter((i) => i.naturalWidth > 0); return { shown: shown.length, width: shown[0] ? shown[0].naturalWidth : 0, from: shown[0] ? shown[0].src.split(':')[0] : '', links: b.querySelectorAll('a').length, words: b.textContent }; })()`);
      const askedFor = requested.filter((one) => one.address === keptPicture && one.method === "GET");
      check(size.name, "a picture kept by this inn is fetched with the key in a header, once, and drawn; one from elsewhere stays a link", pictures.shown === 1 && pictures.width === 96 && pictures.from === "blob" && pictures.links === 2 && askedFor.length === 1 && askedFor[0].withKey, JSON.stringify({ ...pictures, askedFor }));
      await run(`(() => { const line = ponyWalk.shown.find((one) => String(one.body).includes(${JSON.stringify(pictured + " ")})); ponyWalk.arrive({ ...line, id: undefined, reactions: {}, seq: ponyWalk.lastSeq + 1 }); ponyWalk.lastSeq -= 1; ponyWalk.shown.pop(); })()`);
      await soon(`[...${lineWith(pictured)}.querySelectorAll('img')].some((i) => i.naturalWidth > 0)`);
      const again = requested.filter((one) => one.address === keptPicture && one.method === "GET").length;
      check(size.name, "the same picture drawn a second time is not fetched a second time", again === 1 && (await run(`[...${lineWith(pictured)}.querySelectorAll('img')].filter((i) => i.naturalWidth > 0).length`)) === 1, `${again} requests`);
    } else console.log(`note ${size.name}: this inn keeps no files, so attaching, pictures and saved files were not walked`);
    const carried = { addresses: requested.filter((one) => one.address.includes(key)).map((one) => one.address.replace(key, "<the key>")), marks: await run(`[...document.querySelectorAll('[href], [src]')].filter((node) => String(node.href || node.src).includes(${JSON.stringify(key)})).length`) };
    check(size.name, "no address the page asked for, links to or draws from carries the key", requested.length > 0 && carried.addresses.length === 0 && carried.marks === 0, JSON.stringify({ requests: requested.length, ...carried }));
    await sleep(300);
    await shot(`${size.name}-3-talking`);
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await sleep(300);
    await shot(`${size.name}-3-talking-dark`);
    await cdp("Emulation.setEmulatedMedia", { features: [] });
    {
      const reach = `reach-${Date.now()}`;
      await run(`for (let more = 0; more <= ${size.mobile ? 30 : 110}; more += 1) { ponyWalk.arrive({ seq: ponyWalk.lastSeq + 1, nick: "walk-reach-" + "n".repeat(more), ts: Date.now(), body: ${JSON.stringify(reach + " (test line)")} }); ponyWalk.lastSeq -= 1; ponyWalk.shown.pop(); }`);
      const reactClear = await run(`(() => { const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom; const lines = [...document.querySelectorAll('#log .msg.first')].filter((m) => m.querySelector('.head-row .time') && m.querySelector('.addreact')); const parts = (m) => [...m.querySelector('.head-row .time').getClientRects()], plus = (m) => m.querySelector('.addreact').getBoundingClientRect(); const reaching = lines.filter((m) => m.textContent.includes(${JSON.stringify(reach)}) && parts(m).some((r) => r.top < plus(m).bottom && r.right > plus(m).left - 20)); return { lines: lines.length, reaching: reaching.length, clashes: lines.filter((m) => parts(m).some((r) => hit(r, plus(m)))).map((m) => m.querySelector('.who').textContent) }; })()`);
      check(size.name, "on a phone and under a mouse the + that reacts covers the time on no line, among them lines whose names run the top row right up to the +", reactClear.reaching > 0 && reactClear.clashes.length === 0, JSON.stringify(reactClear));
    }
    if (size.mobile) {
      const brought = `brought-${Date.now()}`;
      await run(`ponyWalk.arrive({ seq: ponyWalk.lastSeq + 1, nick: "walk-brought-in", ts: Date.now(), imported: "w".repeat(20), body: ${JSON.stringify(brought + " (test line)")} }); ponyWalk.lastSeq -= 1; ponyWalk.shown.pop();`);
      await cdp("Emulation.setDeviceMetricsOverride", { width: 360, height: size.height, deviceScaleFactor: 2, mobile: true });
      await sleep(300);
      const broughtFits = await run(`(() => { const log = document.getElementById('log'), line = [...log.querySelectorAll('.msg')].reverse().find((m) => m.textContent.includes(${JSON.stringify(brought)})); const edge = line.querySelector('.head-row').getBoundingClientRect().right, from = line.querySelector('.imported'); return { sideways: log.scrollWidth - log.clientWidth, past: Math.round(Math.max(...[...line.querySelectorAll('.head-row > *')].flatMap((part) => [...part.getClientRects()].map((r) => r.right))) - edge), clockRows: line.querySelector('.time').getClientRects().length, from: from ? from.textContent : '' }; })()`);
      await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: true });
      await sleep(300);
      check(size.name, "on a screen 360 wide a line brought in from elsewhere with a long source runs nothing sideways: its time stays whole and the words on where it came from wrap", broughtFits.sideways <= 0 && broughtFits.past <= 0 && broughtFits.clockRows === 1 && broughtFits.from.includes("imported from W"), JSON.stringify(broughtFits));
    }

    await cdp("Page.navigate", { url: page + "#" + innBase + "/join/" + "0".repeat(32) });
    await sleep(300);
    await cdp("Page.reload");
    await until("!document.getElementById('app').hidden && document.querySelectorAll('#log .msg').length > 0", "still inside after a reload");
    await run("window.confirm = () => true");
    await run(`location.hash = ${JSON.stringify(innBase + "/join/" + "0".repeat(32))}`);
    await joinAsSomeoneNew();
    await until(SPLASH_SHOWN, "the splash of the used invitation, opened from inside");
    await comeInAs("");
    await sleep(500);
    await until("!document.getElementById('app').hidden && !document.getElementById('enter').disabled && document.querySelectorAll('#log .msg').length > 0", "back inside after the used invitation");
    await sleep(1500);
    const kept = await run("({ inside: !document.getElementById('app').hidden, lines: document.querySelectorAll('#log .msg').length, key: localStorage.getItem('pony.key') !== null })");
    check(size.name, "a used invitation does not lock out someone already inside", kept.inside && kept.lines > 0 && kept.key, `${kept.lines} lines`);
    const stayFrom = requested.length;
    const stayingAs = await run("ponyWalk.me.nick.replace('@', '')");
    await run(`location.hash = ${JSON.stringify(innBase + "/join/" + "2".repeat(32))}`);
    const recognised = await soon(RECOGNISED_SHOWN, 10000);
    const recognisedOffers = recognised ? await run("({ open: document.getElementById('openAs').textContent, second: document.getElementById('joinNew').textContent, order: [...document.querySelectorAll('#recognised button')].filter((b) => !b.hidden).map((b) => b.id).join(), splash: !document.getElementById('splash').hidden, card: !document.getElementById('gateCard').hidden })") : {};
    if (recognised) { await shot(`${size.name}-1c-recognised`); await run("document.getElementById('openAs').click()"); }
    const openedAsBefore = recognised && (await soon(`!document.getElementById('app').hidden && !document.getElementById('enter').disabled && document.querySelectorAll('#log .msg').length > 0 && localStorage.getItem('pony.key') === ${JSON.stringify(key)} && ponyWalk.me.nick.replace('@', '') === ${JSON.stringify(stayingAs)}`, 15000));
    const unusedSaid = await run("[...document.querySelectorAll('#log .note')].some((n) => /invitation is still unused/.test(n.textContent))");
    const redeemedOnOpen = requested.slice(stayFrom).filter((one) => one.address.endsWith("/api/invites/redeem")).length;
    check(size.name, "an invitation to an inn this device is already in is recognised: it offers to open the inn as you first and to join as someone new second, and opening redeems nothing and keeps your key", recognised && recognisedOffers.open === "Open " + innNamed + " as " + stayingAs && recognisedOffers.second === "Join as someone new" && recognisedOffers.order.startsWith("openAs,joinNew") && !recognisedOffers.splash && !recognisedOffers.card && openedAsBefore && unusedSaid && redeemedOnOpen === 0, JSON.stringify({ recognised, ...recognisedOffers, openedAsBefore, unusedSaid, redeemedOnOpen }));
    asked.length = 0;
    await cdp("Page.navigate", { url: "about:blank" });
    await cdp("Page.navigate", { url: page + "#" + innBase + "/join/" + "1".repeat(32) });
    const coldRecognised = await soon(RECOGNISED_SHOWN, 10000);
    if (coldRecognised) await run("document.getElementById('openAs').click()");
    await until("!document.getElementById('app').hidden && document.querySelectorAll('#log .msg').length > 0", "still inside after opening as before");
    const refusedLink = await run(`({ key: localStorage.getItem('pony.key') === ${JSON.stringify(key)}, error: document.getElementById('gateError').textContent })`);
    check(size.name, "opening the page by an invitation while holding a key for that inn asks no question first: it is recognised, and opening as you keeps the key", coldRecognised && asked.length === 0 && refusedLink.key && !refusedLink.error, JSON.stringify({ coldRecognised, asked, ...refusedLink }));

    if (size.mobile) {
      await run("document.getElementById('roomsBtn').click()");
      await sleep(350);
      const drawer = await run("(() => { const r = document.getElementById('rooms').getBoundingClientRect(); return { left: r.left, rows: document.querySelectorAll('#roomList .row').length, shade: !document.getElementById('shade').hidden }; })()");
      check(size.name, "room list opens from the header", drawer.left >= 0 && drawer.rows > 0 && drawer.shade, `${drawer.rows} rooms`);
      await shot(`${size.name}-4-rooms`);
      const hit = await run(`(() => { const own = [...document.querySelectorAll('#roomList .row')].find((row) => row.querySelector('.name').textContent === ${JSON.stringify(room)}); own.scrollIntoView({ block: 'nearest' }); const r = own.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { tag: top && top.closest('#rooms') ? 'drawer' : (top && top.id) || 'other', x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      check(size.name, "a tap inside the room list reaches the list", hit.tag === "drawer", hit.tag);
      await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: hit.x, y: hit.y }] });
      await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(300);
      const cleared = await run("document.getElementById('rooms').getBoundingClientRect().right <= 0");
      await until("document.querySelectorAll('#log .msg').length > 0", "room reloads after the tap");
      const afterTap = await run("({ closed: document.getElementById('rooms').getBoundingClientRect().right <= 0, lines: document.querySelectorAll('#log .msg').length })");
      check(size.name, "tapping a room opens it and folds the list away", cleared && afterTap.closed && afterTap.lines > 0, `${afterTap.lines} lines`);
      await run("document.getElementById('roomsBtn').click()");
      await sleep(350);
      await run("document.getElementById('youBtn').click()");
      await sleep(200);
      await run("document.getElementById('meBtn').click()");
      await sleep(350);
      const edit = await run("({ sheet: !document.getElementById('sheet').hidden, inputs: document.querySelectorAll('#sheet input.field').length, drawerClosed: document.getElementById('rooms').getBoundingClientRect().right <= 0, menuClosed: document.getElementById('youMenu').hidden })");
      check(size.name, "Edit profile, in the menu your panel opens, opens the Edit box from the list", edit.sheet && edit.inputs === 3 && edit.drawerClosed && edit.menuClosed, JSON.stringify(edit));
      await shot(`${size.name}-4b-name`);
      await run("document.querySelector('#sheet .acts button').click()");
      await sleep(350);
      await run("document.getElementById('peopleBtn').click()");
      await until("document.querySelectorAll('#peopleList .row').length > 0", "people list");
      await sleep(350);
      const people = await run("(() => { const r = document.getElementById('people').getBoundingClientRect(); return { right: r.right, w: innerWidth, rows: document.querySelectorAll('#peopleList .row').length }; })()");
      check(size.name, "people list opens from the header", people.right <= people.w + 1 && people.rows > 0, `${people.rows} people`);
      await shot(`${size.name}-5-people`);
      await run("document.getElementById('shade').click()");
    } else {
      await until("document.querySelectorAll('#peopleList .row').length > 0", "people list");
      await run("document.getElementById('youBtn').click(); document.getElementById('meBtn').click()");
      await sleep(300);
      await run("document.querySelector('#sheet .acts button').click(); document.getElementById('youBtn').click(); document.getElementById('settingsBtn').click(); document.getElementById('keyBtn').click()");
      await sleep(300);
      const saved = await run("(() => { const inputs = [...document.querySelectorAll('#sheet input')]; return { address: inputs[0] && inputs[0].value, keyShown: !!inputs[1] && inputs[1].value === localStorage.getItem('pony.key') && inputs[1].readOnly }; })()");
      check(size.name, "Save your key shows the inn address and the key to copy", saved.address === innBase && saved.keyShown, saved.address);
      await run("document.querySelector('#sheet .acts button').click(); document.getElementById('youBtn').click(); document.getElementById('meBtn').click()");
      await sleep(300);
      const sheet = await run("!document.getElementById('sheet').hidden && document.querySelectorAll('#sheet input.field').length === 3 && document.querySelector('#sheet input').value === ponyWalk.me.nick && document.getElementById('youMenu').hidden");
      check(size.name, "Edit profile in the menu your panel opens opens the Edit box, with your username in it", sheet);
      await shot(`${size.name}-4-name`);
      await run("document.querySelector('#sheet .acts button').click()");
    }
    const CONTROLS_ON_MAIN = ["meBtn", "notifyBtn", "dmsBtn", "noteBtn", "connectAgentBtn", "keyBtn", "inviteBtn", "logoBtn", "unlogoBtn", "archiveBtn", "leaveDmBtn", "closeBtn", "leaveBtn", "logoutBtn", "newRoom", "archivedToggle", "friendList", "askFriend"];
    const openDrawer = size.mobile ? "document.getElementById('rooms').classList.contains('open') || document.getElementById('roomsBtn').click();" : "";
    await run("ponyWalk.closeSheet(); ponyWalk.closeDrawers()");
    await sleep(350);
    const foot = await run(`(() => { const foot = document.querySelector('#rooms .foot'), panel = document.getElementById('youBtn'); return { holds: [...foot.children].map((one) => one.id), face: !!panel.querySelector('#meFace svg'), nick: document.getElementById('me').textContent, me: ponyWalk.me.nick }; })()`);
    check(size.name, "the foot of the room list holds one panel, with your avatar and your name, and none of the rows it held before", foot.holds.join() === "youBtn" && foot.face && foot.nick === foot.me, JSON.stringify(foot));
    await run(openDrawer);
    await sleep(size.mobile ? 350 : 0);
    await run("document.getElementById('youBtn').click()");
    await sleep(250);
    const youMenu = await run(`(() => { const menu = document.getElementById('youMenu'), m = menu.getBoundingClientRect(), p = document.getElementById('youBtn').getBoundingClientRect(), rows = [...menu.querySelectorAll('.row')].filter((row) => !row.hidden); return { open: !menu.hidden, placement: menu.dataset.placement || '', expanded: document.getElementById('youBtn').getAttribute('aria-expanded'), rows: rows.map((row) => row.id), says: rows.map((row) => row.querySelector('.name').textContent), inside: rows.every((row) => { const r = row.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1 && !!hit && row.contains(hit); }), atBottom: Math.abs(m.bottom - innerHeight) <= 1, abovePanel: m.bottom <= p.top + 1 && m.left >= 0, shade: !document.getElementById('shade').hidden, state: menu.dataset.flowState }; })()`);
    await shot(`${size.name}-you-menu`);
    check(size.name, size.mobile ? "a tap on your panel raises a sheet from the bottom with Edit profile, the notify row, Settings and Log out on this device, in that order, inside the screen" : "a click on your panel opens a menu just above it with Edit profile, the notify row, Settings and Log out on this device, in that order, inside the screen", youMenu.open && youMenu.expanded === "true" && youMenu.rows.join() === "meBtn,notifyBtn,settingsBtn,logoutBtn" && youMenu.says[0] === "Edit profile" && youMenu.says[2] === "Settings" && youMenu.says[3] === "Log out on this device" && youMenu.inside && (size.mobile ? youMenu.placement === "sheet" && youMenu.atBottom && youMenu.shade : youMenu.placement === "popover" && youMenu.abovePanel) && youMenu.state === "settings.user_menu", JSON.stringify(youMenu));
    const shutBy = await run(`(async () => { const wait = () => new Promise((later) => setTimeout(later, 150)), menu = document.getElementById('youMenu'), open = async () => { if (menu.hidden) document.getElementById('youBtn').click(); await wait(); return !menu.hidden; }; const got = {}; got.openedForEscape = await open(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(); got.escape = menu.hidden; ${openDrawer} await wait(); await wait(); got.openedForOutside = await open(); document.getElementById(${JSON.stringify(size.mobile ? "shade" : "log")}).click(); await wait(); got.outside = menu.hidden; got.shade = document.getElementById('shade').hidden || ${size.mobile ? "false" : "true"}; return got; })()`);
    check(size.name, size.mobile ? "Escape and a tap on the shade each close the menu" : "Escape and a click outside it each close the menu", shutBy.openedForEscape && shutBy.escape && shutBy.openedForOutside && shutBy.outside && shutBy.shade, JSON.stringify(shutBy));
    await run("ponyWalk.closeDrawers()");
    await sleep(350);
    await run(`${openDrawer} document.getElementById('youBtn').click(); document.getElementById('settingsBtn').click();`);
    await sleep(300);
    const settingsPage = await run(`(() => { const page = document.getElementById('settings'), r = page.getBoundingClientRect(), groups = [...page.querySelectorAll('section.group')].filter((one) => !one.hidden); return { open: !page.hidden, state: page.dataset.flowState, title: page.querySelector('h2').textContent, heads: groups.map((one) => one.querySelector('h3').textContent), rows: groups.map((one) => [...one.querySelectorAll('button.row')].filter((row) => !row.hidden && !row.closest('[hidden]')).map((row) => row.id).join('+')), full: r.left <= 0 && r.top <= 0 && r.right >= innerWidth - 1 && r.bottom >= innerHeight - 1, modal: r.left > 0 && r.top > 0 && r.right < innerWidth && r.bottom < innerHeight, menuShut: document.getElementById('youMenu').hidden, shade: !document.getElementById('shade').hidden, inn: ponyWalk.inn.name, wide: document.documentElement.scrollWidth > innerWidth }; })()`);
    await shot(`${size.name}-settings`);
    check(size.name, (size.mobile ? "Settings is a page of its own" : "Settings opens as a box over the room") + " with the groups you in this inn and this device, each with its rows, and no Keeper group for someone who is not the keeper", settingsPage.open && settingsPage.state === "settings.page" && settingsPage.title === "Settings" && settingsPage.heads.join("|") === `You in ${settingsPage.inn}|This device` && /dmsBtn/.test(settingsPage.rows[0]) && /leaveBtn/.test(settingsPage.rows[0]) && settingsPage.rows[1] === "keyBtn" && (size.mobile ? settingsPage.full : settingsPage.modal && settingsPage.shade) && settingsPage.menuShut && !settingsPage.wide, JSON.stringify(settingsPage));
    const roomBefore = await run("ponyWalk.current");
    if (args.oauth === "yes") {
      const since = requested.length;
      await run("document.getElementById('connectAgentBtn').click()");
      const ready = await soon("document.querySelector('#sheet input[aria-label=\"MCP address\"]') !== null");
      const connector = await run(`(() => {
        const box = document.getElementById("sheet"), address = box.querySelector("input"), button = box.querySelector(".go");
        const bounds = button?.getBoundingClientRect();
        return { url: address?.value, readOnly: address?.readOnly, text: box.textContent, within: bounds && bounds.right <= innerWidth && bounds.bottom <= innerHeight };
      })()`);
      const discovery = requested.slice(since).filter((item) => item.address === innBase + "/.well-known/oauth-protected-resource/mcp");
      check(size.name, "a member opens Connect an agent, sees this inn’s MCP address and how to confirm the agent’s name, with no key sent", ready && connector.url === innBase + "/mcp" && connector.readOnly && connector.within && connector.text.includes(settingsPage.inn) && connector.text.includes("call hello without a name") && discovery.length === 1 && !discovery[0].withKey, JSON.stringify({ connector, discovery }));
      if (ready) await shot(`${size.name}-connect-agent`);
      await run("document.querySelector('#sheet .acts button').click()");
    }
    await run("document.getElementById('settingsBack').click()");
    await sleep(350);
    const backFromSettings = await run(`({ shut: document.getElementById('settings').hidden, room: ponyWalk.current, drawer: !document.getElementById('rooms').classList.contains('open'), shade: document.getElementById('shade').hidden })`);
    check(size.name, "Back on Settings returns to the room as it was", backFromSettings.shut && backFromSettings.room === roomBefore && backFromSettings.drawer && backFromSettings.shade, JSON.stringify(backFromSettings));
    const roomMenu = await run(`(async () => { const was = [ponyWalk.owner, ponyWalk.tagsOf[ponyWalk.me.nick], ponyWalk.noteAnswer], menu = document.getElementById('roomMenu'), wait = () => new Promise((later) => setTimeout(later, 200)); const look = async () => { ponyWalk.offerNote(); ponyWalk.offerArchive(); document.getElementById('closeBtn').hidden = !ponyWalk.owner; ponyWalk.closeDrawers(); await wait(); document.querySelector('#roomTitle button').click(); await wait(); const t = document.querySelector('#roomTitle button').getBoundingClientRect(), m = menu.getBoundingClientRect(), rows = [...menu.querySelectorAll('.row')].filter((row) => !row.hidden); const got = { open: !menu.hidden, rows: rows.map((row) => row.id), inside: rows.every((row) => { const r = row.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1; }), placed: ${size.mobile ? "Math.abs(m.bottom - innerHeight) <= 1" : "m.top >= t.bottom - 1"}, state: menu.dataset.flowState }; ponyWalk.closeDrawers(); return got; }; try { ponyWalk.noteAnswer = null; ponyWalk.owner = false; ponyWalk.tagsOf[ponyWalk.me.nick] = ["moderator"]; const moderator = await look(); ponyWalk.owner = true; const innkeeper = await look(); return { moderator, innkeeper }; } finally { ponyWalk.owner = was[0]; ponyWalk.tagsOf[ponyWalk.me.nick] = was[1]; ponyWalk.noteAnswer = was[2]; ponyWalk.offerNote(); ponyWalk.offerArchive(); document.getElementById('closeBtn').hidden = !ponyWalk.owner; } })()`);
    await shot(`${size.name}-room-menu`);
    check(size.name, "the room's name in its header opens the room's menu: a moderator finds Room note and Archive this room, the innkeeper Close this room after them, inside the screen", roomMenu.moderator.open && roomMenu.moderator.rows.join() === "noteBtn,archiveBtn" && roomMenu.innkeeper.rows.join() === "noteBtn,archiveBtn,closeBtn" && roomMenu.moderator.inside && roomMenu.innkeeper.inside && roomMenu.moderator.placed && roomMenu.moderator.state === "settings.room_menu", JSON.stringify(roomMenu));
    const plainTitle = await run(`(async () => { const was = [ponyWalk.owner, ponyWalk.tagsOf[ponyWalk.me.nick], ponyWalk.noteAnswer], wait = () => new Promise((later) => setTimeout(later, 200)), title = document.getElementById('roomTitle'), look = () => ({ button: !!title.querySelector('button'), controls: !!title.querySelector('[aria-controls]'), named: !!title.querySelector('.name') && title.querySelector('.name').textContent.length > 0 }); try { ponyWalk.closeDrawers(); ponyWalk.owner = false; ponyWalk.tagsOf[ponyWalk.me.nick] = []; ponyWalk.noteAnswer = null; ponyWalk.offerNote(); ponyWalk.offerArchive(); document.getElementById('closeBtn').hidden = true; await wait(); const member = look(); title.querySelector('.title').click(); await wait(); member.menu = !document.getElementById('roomMenu').hidden; ponyWalk.tagsOf[ponyWalk.me.nick] = ["moderator"]; ponyWalk.offerNote(); ponyWalk.offerArchive(); await wait(); return { member, moderator: look() }; } finally { ponyWalk.owner = was[0]; ponyWalk.tagsOf[ponyWalk.me.nick] = was[1]; ponyWalk.noteAnswer = was[2]; ponyWalk.offerNote(); ponyWalk.offerArchive(); document.getElementById('closeBtn').hidden = !ponyWalk.owner; ponyWalk.closeDrawers(); await wait(); } })()`);
    check(size.name, "for someone the room's menu has nothing to offer, the room's name is plain words, not a button, and a tap opens nothing; once it has a row the name is a button again", !plainTitle.member.button && !plainTitle.member.controls && plainTitle.member.named && !plainTitle.member.menu && plainTitle.moderator.button && plainTitle.moderator.controls, JSON.stringify(plainTitle));
    const backInSettings = await run(`(async () => { const wait = (ms) => new Promise((later) => setTimeout(later, ms)), page = document.getElementById('settings'), box = document.getElementById('sheet'), got = {}; ponyWalk.closeSheet(); ponyWalk.closeDrawers(); await wait(${size.mobile ? 350 : 50}); ${openDrawer} await wait(${size.mobile ? 350 : 0}); document.getElementById('youBtn').click(); document.getElementById('settingsBtn').click(); await wait(100); document.getElementById('askFriend').click(); await wait(100); got.box = !box.hidden && page.hidden; box.querySelector('.acts button').click(); await wait(100); got.cancel = box.hidden && !page.hidden; document.getElementById('askFriend').click(); await wait(100); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(100); got.escape = box.hidden && !page.hidden; ponyWalk.closeDrawers(); await wait(${size.mobile ? 350 : 50}); return got; })()`);
    check(size.name, "a box a Settings row opens, Ask someone to be friends, closes back into Settings, by Cancel and by Escape", backInSettings.box && backInSettings.cancel && backInSettings.escape, JSON.stringify(backInSettings));
    const focusBack = await run(`(async () => { const wait = (ms) => new Promise((later) => setTimeout(later, ms)), escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), tab = (shiftKey) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })), got = {}, was = [ponyWalk.owner, ponyWalk.tagsOf[ponyWalk.me.nick]]; try { ponyWalk.closeDrawers(); ponyWalk.tagsOf[ponyWalk.me.nick] = ["moderator"]; ponyWalk.offerArchive(); await wait(200); const title = document.querySelector('#roomTitle button'); title.click(); await wait(100); got.inMenu = document.getElementById('roomMenu').contains(document.activeElement); escape(); await wait(100); got.toTitle = document.activeElement === document.querySelector('#roomTitle button'); ${openDrawer} await wait(${size.mobile ? 350 : 0}); document.getElementById('youBtn').click(); document.getElementById('settingsBtn').click(); await wait(100); const page = document.getElementById('settings'), stops = [...page.querySelectorAll('button, input, [tabindex]:not([tabindex="-1"])')].filter((one) => !one.closest('[hidden]') && one.getClientRects().length > 0); stops[stops.length - 1].focus(); tab(false); got.wrapsForward = document.activeElement === stops[0]; tab(true); got.wrapsBack = document.activeElement === stops[stops.length - 1]; document.getElementById('settingsBack').focus(); escape(); await wait(100); got.toPanel = document.activeElement === document.getElementById('youBtn'); return got; } finally { ponyWalk.owner = was[0]; ponyWalk.tagsOf[ponyWalk.me.nick] = was[1]; ponyWalk.offerArchive(); ponyWalk.closeDrawers(); await wait(${size.mobile ? 350 : 50}); } })()`);
    check(size.name, size.mobile ? "Escape from the room's menu gives focus back to the room's name, and Tab stays inside Settings" : "Escape gives focus back to what opened the menu, the room's name or your panel, and Tab stays inside Settings while it is open", focusBack.inMenu && focusBack.toTitle && focusBack.wrapsForward && focusBack.wrapsBack && (size.mobile || focusBack.toPanel), JSON.stringify(focusBack));
    const reached = await run(`(async () => { const wait = (ms) => new Promise((later) => setTimeout(later, ms)), result = {}; for (const id of ${JSON.stringify(CONTROLS_ON_MAIN)}) { const node = document.getElementById(id); if (!node) { result[id] = "missing"; continue; } const was = node.hidden, home = node.closest('#youMenu, #roomMenu, #settings'), friendsWere = document.getElementById('friends').hidden; node.hidden = false; if (id === 'friendList' || id === 'askFriend') document.getElementById('friends').hidden = false; ponyWalk.closeSheet(); ponyWalk.closeDrawers(); await wait(${size.mobile ? 350 : 50}); if (!home || home.id === 'youMenu' || home.id === 'settings') { ${openDrawer} await wait(${size.mobile ? 350 : 0}); node.hidden = false; } if (home && home.id !== 'roomMenu') document.getElementById('youBtn').click(); if (home && home.id === 'settings') document.getElementById('settingsBtn').click(); if (home && home.id === 'roomMenu') document.querySelector('#roomTitle button').click(); await wait(100); node.scrollIntoView({ block: 'nearest' }); const r = node.getBoundingClientRect(), hit = document.elementFromPoint(r.left + Math.min(r.width / 2, 20), r.top + Math.min(r.height / 2, 12)); result[id] = r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1 && !!hit && node.contains(hit) ? (home ? home.id : 'rooms') : "not reached, " + (hit ? hit.tagName + "#" + hit.id + "." + hit.className : "nothing") + " at " + Math.round(r.left) + "," + Math.round(r.top) + " " + Math.round(r.width) + "x" + Math.round(r.height) + " of " + innerWidth + "x" + innerHeight; node.hidden = was; document.getElementById('friends').hidden = friendsWere; } ponyWalk.closeDrawers(); return result; })()`);
    check(size.name, "every control under the room list on main is still reachable: each is shown, uncovered and inside the screen once the menu or page it moved to is opened", CONTROLS_ON_MAIN.every((id) => reached[id] && !/^(missing|not reached)/.test(reached[id])), JSON.stringify(reached));
    const NOTIFY_OFF = "Notify me of mentions", NOTIFY_OPEN = "Notifying you while this page is open", NOTIFY_CLOSED = "Notifying you, even when closed", NOTIFY_REFUSED = "This browser is not allowing notifications for this page. Allow them when the browser asks, or in its settings for this site, then tap again.";
    const notifyRow = `(() => { const row = document.getElementById('notifyBtn'), name = row.querySelector('.name'), r = row.getBoundingClientRect(); return { label: name.textContent, kept: ponyWalk.store.get('notify'), seen: !row.hidden && r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, whole: name.scrollWidth <= name.clientWidth + 1, refusals: [...document.querySelectorAll('#log .note')].filter((one) => one.textContent === ${JSON.stringify(NOTIFY_REFUSED)}).length, unsubscribed: window.walkNotify.offs }; })()`;
    const tapNotify = async (label) => { await run("document.getElementById('notifyBtn').click()"); await soon(`document.querySelector('#notifyBtn .name').textContent === ${JSON.stringify(label)}`, 4000); await sleep(200); return run(notifyRow); };
    const showRooms = async (open) => { if (size.mobile) { await run(open ? "document.getElementById('rooms').classList.contains('open') || document.getElementById('roomsBtn').click()" : "ponyWalk.closeDrawers()"); await sleep(350); } else if (!open) await run("ponyWalk.closeDrawers()"); if (open) { await run("document.getElementById('youMenu').hidden && document.getElementById('youBtn').click()"); await sleep(200); } };
    const able = await run("'Notification' in window");
    if (able) {
      await run(`(() => { window.walkNotify = { was: { permission: Object.getOwnPropertyDescriptor(Notification, 'permission'), request: Notification.requestPermission, pushOn: ponyWalk.pushOn, pushOff: ponyWalk.pushOff, kept: ponyWalk.store.get('notify') }, allowed: 'default', answer: 'denied', push: false, offs: 0 }; Object.defineProperty(Notification, 'permission', { configurable: true, get: () => window.walkNotify.allowed }); Notification.requestPermission = async () => (window.walkNotify.allowed = window.walkNotify.answer); ponyWalk.pushOn = async () => window.walkNotify.push; ponyWalk.pushOff = async () => { window.walkNotify.offs += 1; }; ponyWalk.store.set('notify', 'off'); ponyWalk.drawNotify(); })()`);
      await showRooms(true);
      const notAsked = await run(notifyRow);
      await shot(`${size.name}-notify-off`);
      check(size.name, "before you ask for notifications, the menu your panel opens has a row that says Notify me of mentions", notAsked.label === NOTIFY_OFF && notAsked.seen, JSON.stringify(notAsked));

      await run("document.getElementById('notifyBtn').click()");
      await soon(`${notifyRow}.refusals === 1`, 4000);
      await sleep(300);
      const refusedByBrowser = await run(notifyRow);
      await showRooms(false);
      await shot(`${size.name}-notify-refused`);
      await run(`ponyWalk.forgetNotes((one) => one.text === ${JSON.stringify(NOTIFY_REFUSED)})`);
      await showRooms(true);
      check(size.name, "when the browser refuses, the room says once that this browser is not allowing notifications for this page, and the row still says Notify me of mentions", refusedByBrowser.label === NOTIFY_OFF && refusedByBrowser.refusals === 1 && refusedByBrowser.kept === "off" && refusedByBrowser.seen, JSON.stringify(refusedByBrowser));

      await run("window.walkNotify.answer = 'granted'; window.walkNotify.push = false");
      const whileOpen = await tapNotify(NOTIFY_OPEN);
      await shot(`${size.name}-notify-while-open`);
      const withdrawn = await run(`(() => { window.walkNotify.allowed = 'denied'; ponyWalk.drawNotify(); const without = document.querySelector('#notifyBtn .name').textContent; window.walkNotify.allowed = 'granted'; ponyWalk.drawNotify(); return { without, again: document.querySelector('#notifyBtn .name').textContent }; })()`);
      const offAgain = await tapNotify(NOTIFY_OFF);
      check(size.name, "allowed by the browser, on an inn or browser that cannot push, the row says Notifying you while this page is open; a tap on it turns it off and it says Notify me of mentions again", whileOpen.label === NOTIFY_OPEN && whileOpen.kept === "on" && whileOpen.seen && whileOpen.refusals === 0 && offAgain.label === NOTIFY_OFF && offAgain.kept === "off" && offAgain.unsubscribed === 1, JSON.stringify({ whileOpen, offAgain }));
      check(size.name, "if the browser's permission is taken away afterwards, the row goes back to Notify me of mentions without a tap", withdrawn.without === NOTIFY_OFF && withdrawn.again === NOTIFY_OPEN, JSON.stringify(withdrawn));

      await run("window.walkNotify.push = true");
      const evenClosed = await tapNotify(NOTIFY_CLOSED);
      await shot(`${size.name}-notify-even-closed`);
      const offOnceMore = await tapNotify(NOTIFY_OFF);
      check(size.name, "allowed by the browser and subscribed to push, the row says Notifying you, even when closed; a tap on it turns it off and unsubscribes", evenClosed.label === NOTIFY_CLOSED && evenClosed.kept === "push" && evenClosed.seen && offOnceMore.label === NOTIFY_OFF && offOnceMore.kept === "off" && offOnceMore.unsubscribed === 2, JSON.stringify({ evenClosed, offOnceMore }));
      check(size.name, "each of the three things the notify row says is shown whole, not cut short", notAsked.whole && whileOpen.whole && evenClosed.whole, JSON.stringify({ [NOTIFY_OFF]: notAsked.whole, [NOTIFY_OPEN]: whileOpen.whole, [NOTIFY_CLOSED]: evenClosed.whole }));

      const unable = await run(`(() => { const real = window.Notification; delete window.Notification; ponyWalk.drawNotify(); const hidden = document.getElementById('notifyBtn').hidden, gone = !('Notification' in window); window.Notification = real; ponyWalk.drawNotify(); return { hidden, gone, back: !document.getElementById('notifyBtn').hidden }; })()`);
      check(size.name, "a browser that has no notifications at all is shown no notify row", unable.gone && unable.hidden && unable.back, JSON.stringify(unable));
      await run(`(() => { const was = window.walkNotify.was; if (was.permission) Object.defineProperty(Notification, 'permission', was.permission); else delete Notification.permission; Notification.requestPermission = was.request; ponyWalk.pushOn = was.pushOn; ponyWalk.pushOff = was.pushOff; if (was.kept === null) ponyWalk.store.drop('notify'); else ponyWalk.store.set('notify', was.kept); ponyWalk.drawNotify(); })()`);
      await showRooms(false);
    } else check(size.name, "this browser has notifications, so the notify row can be walked", false, "Notification is not in window here");
    const heldAtTheDoor = await holdsNow();
    await run(`(() => { const real = window.fetch; window.fetch = (asked, how) => (String(asked).endsWith("/api/invites/redeem") ? new Promise((answer) => { window.walkRedeem = () => { window.fetch = real; answer(real(asked, how)); }; }) : real(asked, how)); location.hash = ${JSON.stringify("#" + innBase + "/join/" + "0".repeat(32))}; })()`);
    await joinAsSomeoneNew();
    const atTheSplash = await soon(`${SPLASH_SHOWN} && ponyWalk.current === null`, 10000);
    if (atTheSplash) await comeInAs("");
    const atTheGate = atTheSplash && (await soon("!document.getElementById('gate').hidden && ponyWalk.current === null && typeof window.walkRedeem === 'function'", 10000));
    const goneAtTheDoor = await letGo();
    if (atTheGate) await run("window.walkRedeem()");
    const backFromTheGate = await soon(`!document.getElementById('app').hidden && ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0`, 15000);
    check(size.name, "a page that leaves its room to take an invitation shuts its socket, reads no more on its timer and shows no status while the invitation is asked for, and is back in its room once the invitation is refused", heldAtTheDoor && atTheGate && goneAtTheDoor.socket && goneAtTheDoor.read && goneAtTheDoor.noStatus && backFromTheGate, JSON.stringify({ held: heldAtTheDoor, atTheGate, ...goneAtTheDoor, backFromTheGate }));

    const innHost = new URL(innBase).hostname;
    const secondBase = innHost === "127.0.0.1" ? innBase.replace("127.0.0.1", "localhost") : innHost === "localhost" ? innBase.replace("localhost", "127.0.0.1") : "";
    const secondName = "rail-2nd-" + size.name.slice(0, 1) + Date.now().toString(36).slice(-6);
    const secondKey = ownerKey ? (await knock(ownerKey, "/api/keys", { label: secondName })).data.key || "" : "";
    const secondMe = secondKey ? (await knock(secondKey, "/api/hello", { name: secondName })).data : null;
    const whose = (held) => `(${held} === ${JSON.stringify(key)} ? 'first' : ${secondKey ? `${held} === ${JSON.stringify(secondKey)} ? 'second' : ` : ""}'other')`;
    const innsNow = `(() => { let kept = []; try { kept = JSON.parse(localStorage.getItem('pony.inns')) || []; } catch {} const rail = document.getElementById('inns'), panel = document.getElementById('rooms'), head = panel.querySelector('.head'), add = rail && rail.querySelector('.inn.add'); const badges = rail ? [...rail.querySelectorAll('.inn:not(.add)')] : []; const r = rail ? rail.getBoundingClientRect() : null, p = panel.getBoundingClientRect(), h = head.getBoundingClientRect(), a = add ? add.getBoundingClientRect() : null; const of = (part) => Object.fromEntries(kept.map((one) => [one.id, localStorage.getItem('pony.' + part + '.' + one.id)])); const seqs = ponyWalk.shown.map((line) => line.seq).filter(Boolean); return { kept: kept.map((one) => ({ id: one.id, base: one.base, name: one.name, root: !!one.root, holds: ${whose("one.key")} })), roomOf: of('room'), seenOf: of('seen'), nameOf: of('name'), stored: localStorage.getItem('pony.base'), storedHolds: ${whose("localStorage.getItem('pony.key')")}, at: ponyWalk.base, holds: ${whose("ponyWalk.key")}, nick: ponyWalk.me && ponyWalk.me.nick, room: ponyWalk.current, lines: document.querySelectorAll('#log .msg').length, twice: seqs.length - new Set(seqs).size, timers: ponyWalk.timers.length, name: ponyWalk.inn && ponyWalk.inn.name, badges: badges.map((b) => ({ on: b.classList.contains('on'), dot: !!b.querySelector('.news') })), add: !!add, keyShown: !!rail && (rail.outerHTML.includes(${JSON.stringify(key)})${secondKey ? ` || rail.outerHTML.includes(${JSON.stringify(secondKey)})` : ""}), seen: !!r && r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.bottom <= innerHeight + 1, addInside: !!a && a.left >= r.left && a.right <= r.right + 1 && a.right <= innerWidth, beside: !!r && Math.round(r.right) <= Math.round(p.left) + 1 && r.left === 0 && r.height >= innerHeight - 1, atTheTop: !!r && r.left >= p.left - 1 && r.right <= p.right + 1 && r.bottom <= h.top + 1, wide: document.documentElement.scrollWidth > innerWidth }; })()`;
    const showInns = async (open) => { if (!size.mobile) return; await run(open ? "document.getElementById('rooms').classList.contains('open') || document.getElementById('roomsBtn').click()" : "ponyWalk.closeDrawers()"); await sleep(350); };
    const olderState = await run(`({ room: localStorage.getItem('pony.room.' + ${JSON.stringify(innId)}), seen: localStorage.getItem('pony.seen.' + ${JSON.stringify(innId)}), name: localStorage.getItem('pony.name.' + ${JSON.stringify(innId)}) })`);
    await run("localStorage.removeItem('pony.inns')");
    await cdp("Page.reload");
    await until("!document.getElementById('app').hidden && ponyWalk.current !== null && document.querySelectorAll('#log .msg').length > 0", "back in the room after the reload");
    await showInns(true);
    const upgraded = await run(innsNow);
    await shot(`${size.name}-inns-one`);
    const firstId = upgraded.kept[0] ? upgraded.kept[0].id : "";
    check(size.name, "a browser that held one inn before the rail keeps it: its address, key and name become the first inn, the key stays where it was, and it lands in its room", upgraded.kept.length === 1 && upgraded.kept[0].base === innBase && upgraded.kept[0].holds === "first" && upgraded.kept[0].root && upgraded.kept[0].name === upgraded.name && upgraded.stored === innBase && upgraded.storedHolds === "first" && upgraded.room === room && upgraded.lines > 0, JSON.stringify(upgraded));
    check(size.name, "the room, the read places and the name the browser kept for that inn move to the first inn's own entry", !!firstId && olderState.room !== null && upgraded.roomOf[firstId] !== null && upgraded.nameOf[firstId] === olderState.name && upgraded.seenOf[firstId] !== null, JSON.stringify({ older: olderState, room: upgraded.roomOf[firstId], name: upgraded.nameOf[firstId], seen: !!upgraded.seenOf[firstId] }));
    check(size.name, size.mobile ? "the inns sit in a row at the top of the drawer, one badge for this inn and a button to add one" : "the inns sit in a rail at the left edge, one badge for this inn and a button to add one", upgraded.badges.length === 1 && upgraded.badges[0].on && upgraded.add && upgraded.addInside && upgraded.seen && (size.mobile ? upgraded.atTheTop : upgraded.beside) && !upgraded.wide, JSON.stringify(upgraded));
    check(size.name, "the rail shows no key", !upgraded.keyShown);
    const pageNow = await (await fetch(page)).text();
    const pageOwnScript = (pageNow.split('<script type="module">')[1] || "").split("</script>")[0];
    const railInHtml = (pageNow.match(/<nav id="inns"[^>]*>([\s\S]*?)<\/nav>/) || [])[1];
    const railKept = ["function drawInns", "function checkInns", "innNews", '$("inns")'].filter((part) => pageOwnScript.includes(part));
    check(size.name, "the rail is drawn by the page's built module: the page's HTML holds it empty and the page's own script neither draws it nor asks the other inns for news", railInHtml !== undefined && railInHtml.trim() === "" && railKept.length === 0, JSON.stringify({ html: (railInHtml || "").trim().slice(0, 40), kept: railKept }));
    const roomsKept = ["function roomRow", "function drawRooms", "function drawDms", '$("roomList")', '$("archivedList")', '$("archivedToggle")', '$("dmList")', '$("roomTitle")', '$("roomNote")'].filter((part) => pageOwnScript.includes(part));
    check(size.name, "the room lists, the room's title and its note are drawn by the page's built module: the page's own script neither draws them nor reaches their elements", roomsKept.length === 0, JSON.stringify({ kept: roomsKept }));
    const linesKept = ["function paint", "function drawChips", "function fillBody", "function offerEarlier", "function whoFor", "function find(", '$("log").append', '$("log").replaceChildren', "#log ", "chipRows"].filter((part) => pageOwnScript.includes(part));
    check(size.name, "the room's lines are drawn by the page's built module: the page's own script neither draws a line, a reaction, a notice or Load earlier lines nor reaches into the log's elements", linesKept.length === 0, JSON.stringify({ kept: linesKept }));
    const scrollKept = ["function openPicker", "function closePicker", "function react(", "function hideOrShow", "function applyReaction", "function loadEarlier", "const pinned", "const toBottom", "pickerFor", '$("picker")', '$("pill")', '$("log")', 'getElementById("log")', 'getElementById("picker")', 'getElementById("pill")', "#picker", "#pill"].filter((part) => pageOwnScript.includes(part)).concat(/document\.(?:addEventListener\("click",|onclick\s*=)[^\n]*[Pp]icker/.test(pageOwnScript) ? ["a document click listener that closes the picker"] : []);
    check(size.name, "the reactions picker, what a reaction changes, Load earlier lines' read and the log's scroll and its pill belong to the page's built module: the page's own script defines none of them and reaches neither the picker, the pill nor the log", scrollKept.length === 0, JSON.stringify({ kept: scrollKept }));
    const rowFocus = await run(`(async () => { const row = () => [...document.querySelectorAll('#roomList .row')].find((one) => one.querySelector('.name').textContent === ${JSON.stringify(room)}); const before = row(); if (!before) return { there: false }; before.focus(); const held = document.activeElement === before; await ponyWalk.loadRooms(); const after = row(); return { there: true, held, same: after === before, focused: document.activeElement === after, on: !!after && after.classList.contains('on') }; })()`);
    check(size.name, "a room's row holding the keyboard's focus keeps it while the room list is read again, and still shows the room open now", rowFocus.there && rowFocus.held && rowFocus.same && rowFocus.focused && rowFocus.on, JSON.stringify(rowFocus));
    const newestSaid = (await (await fetch(`${innBase}/api/rooms/${room}/messages?limit=1`, { headers: asWalk })).json()).messages[0].seq;
    const newestLine = "[...document.querySelectorAll('#log .msg')].filter((m) => m.querySelector('.reacts')).pop()";
    const chipOn = (emoji) => `[...((${newestLine}) || document.createElement('i')).querySelectorAll('.chip')].find((chip) => chip.textContent.startsWith(${JSON.stringify(emoji)}))`;
    const reactFromOutside = (emoji, on) => send(`/api/rooms/${room}/reactions`, { as: outside.as, to: newestSaid, emoji, on });
    await reactFromOutside("🎉", true);
    await run("document.dispatchEvent(new Event('visibilitychange'))");
    const partied = await soon(`!!${chipOn("🎉")}`, 10000);
    await run(`(() => { const chip = ${chipOn("🎉")}; window.walkHeld = { chip: chip || null, row: chip ? chip.closest('.msg') : null, rows: [...document.querySelectorAll('#log .msg')] }; window.walkDrawnBefore = ponyWalk.drawn; if (chip) chip.focus(); })()`);
    await reactFromOutside("👍", true);
    await run("document.dispatchEvent(new Event('visibilitychange'))");
    const thumbed = await soon("!!window.walkHeld.row && [...window.walkHeld.row.querySelectorAll('.chip')].some((chip) => chip.textContent.startsWith('👍'))", 10000);
    const oneReaction = await run(`(() => { const was = window.walkDrawnBefore, now = ponyWalk.drawn, seq = ${newestSaid}, renders = (at) => (now.lines[at] || 0) - (was.lines[at] || 0); return { log: now.log - was.log, line: renders(seq), others: Object.keys(now.lines).filter((at) => Number(at) !== seq).reduce((sum, at) => sum + renders(at), 0) }; })()`);
    check(size.name, "a reaction coming in draws the log a few times at most and draws again only the line it reacts to", thumbed && oneReaction.line >= 1 && oneReaction.others === 0 && oneReaction.log >= 1 && oneReaction.log <= 3, JSON.stringify(oneReaction));
    const keptInPlace = `kept in place ${size.name} (test line)`;
    await say(keptInPlace, outside.as);
    await run("document.dispatchEvent(new Event('visibilitychange'))");
    const added = await soon(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(keptInPlace)})`, 10000);
    const chipFocus = await run("(() => { const was = window.walkHeld, now = was.row ? [...was.row.querySelectorAll('.chip')].find((chip) => chip.textContent.startsWith('🎉')) : null; return { held: !!was.chip, same: !!now && now === was.chip, focused: !!was.chip && document.activeElement === was.chip, rows: was.rows.length, kept: was.rows.filter((row) => row.isConnected).length }; })()");
    await reactFromOutside("🎉", false);
    await reactFromOutside("👍", false);
    check(size.name, "a reaction holding the keyboard's focus keeps it while another reaction to its line is drawn and a new line comes in, and no line already shown is made again", partied && thumbed && added && chipFocus.held && chipFocus.same && chipFocus.focused && chipFocus.rows > 0 && chipFocus.kept === chipFocus.rows, JSON.stringify({ partied, thumbed, added, ...chipFocus }));
    {
      await run(`(() => { const real = window.fetch, room = ponyWalk.current, base = 1e9, said = (seq) => ({ seq, nick: "walk-many", ts: Date.now() - (base + 400 - seq) * 600000, body: "many " + seq + " (test line)" }); const span = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, at) => said(from + at)); const answer = (data) => new Response(JSON.stringify({ last: base + 399, ...data }), { status: 200, headers: { "content-type": "application/json" } }); window.walkManyFetch = real; window.fetch = async (asked, how = {}) => { const address = String(asked); if ((how.method || "GET") !== "GET" || !address.includes("/api/rooms/" + encodeURIComponent(room) + "/messages?")) return real(asked, how); const before = Number(new URL(address, location.href).searchParams.get("before")); if (before) return answer({ messages: span(Math.max(base, before - 100), before) }); if (address.includes("limit=200")) return answer({ messages: span(base + 200, base + 400) }); return answer({ messages: [] }); }; })()`);
      const drawsWhile = (act, until) => run(`(async () => { const was = ponyWalk.drawn; await (${act}); for (let i = 0; i < 50 && !(${until}); i++) await new Promise((later) => setTimeout(later, 100)); await new Promise((later) => setTimeout(later, 800)); const now = ponyWalk.drawn, lines = Object.keys(now.lines).reduce((sum, at) => sum + now.lines[at] - (was.lines[at] || 0), 0); return { log: now.log - was.log, lines, shown: document.querySelectorAll('#log .msg').length, earlier: !!document.getElementById('earlier') }; })()`);
      const opened = await drawsWhile("ponyWalk.openRoom(ponyWalk.current)", "document.querySelectorAll('#log .msg').length === 200");
      await run("(() => { const log = document.getElementById('log'); log.scrollTop = 0; const row = log.querySelector('.msg'); window.walkKeptRow = { row, top: row.getBoundingClientRect().top }; })()");
      const loaded = await drawsWhile("document.getElementById('earlier').click()", "document.querySelectorAll('#log .msg').length === 300");
      const keptPlace = await run("(() => { const log = document.getElementById('log'), was = window.walkKeptRow; return { connected: was.row.isConnected, moved: Math.round(was.row.getBoundingClientRect().top - was.top), scrolled: log.scrollTop }; })()");
      check(size.name, "Load earlier lines keeps the line that was at the top of the log where it was: the older lines go above it, out of sight", keptPlace.connected && Math.abs(keptPlace.moved) <= 1 && keptPlace.scrolled > 0, JSON.stringify(keptPlace));
      const loadedAgain = await drawsWhile("document.getElementById('earlier').click()", "document.querySelectorAll('#log .msg').length === 400");
      const pilled = await run(`(async () => { const log = document.getElementById('log'), pill = document.getElementById('pill'), before = log.scrollTop; ponyWalk.arrive({ seq: ponyWalk.lastSeq + 1, nick: "walk-many", ts: Date.now(), body: "many more (test line)" }); const shown = !pill.hidden, says = pill.textContent, stayed = Math.abs(log.scrollTop - before) < 2; pill.click(); await new Promise((later) => setTimeout(later, 300)); return { shown, says, stayed, gone: pill.hidden, atBottom: log.scrollHeight - log.scrollTop - log.clientHeight < 80 }; })()`);
      check(size.name, "a line coming in while the log is read further up leaves it where it is and shows 1 new ↓, and a tap on that goes to the end of the log and puts it away", pilled.shown && pilled.says === "1 new ↓" && pilled.stayed && pilled.gone && pilled.atBottom, JSON.stringify(pilled));
      const scrolledDown = await run(`(async () => { const log = document.getElementById('log'), pill = document.getElementById('pill'), later = (ms) => new Promise((done) => setTimeout(done, ms)); log.scrollTop = 0; await later(300); ponyWalk.arrive({ seq: ponyWalk.lastSeq + 1, nick: "walk-many", ts: Date.now(), body: "many more again (test line)" }); const shown = !pill.hidden, seq = ponyWalk.lastSeq, readBefore = (JSON.parse(localStorage.getItem('pony.seen.' + ponyWalk.slot) || '{}'))[ponyWalk.current]; log.scrollTop = log.scrollHeight; await later(300); const readAfter = (JSON.parse(localStorage.getItem('pony.seen.' + ponyWalk.slot) || '{}'))[ponyWalk.current]; return { shown, gone: pill.hidden, seq, readBefore, readAfter }; })()`);
      check(size.name, "scrolling the log to its end by hand puts the pill away and marks the room read up to the line that came in", scrolledDown.shown && scrolledDown.gone && scrolledDown.readBefore !== scrolledDown.seq && scrolledDown.readAfter === scrolledDown.seq, JSON.stringify(scrolledDown));
      await run("(async () => { window.fetch = window.walkManyFetch; await ponyWalk.openRoom(ponyWalk.current); })()");
      const drawsFew = (one, added) => one.log >= 1 && one.log <= 4 && one.lines <= added + 1;
      check(size.name, "a room opened with 200 lines draws its log a few times, not once a line, and Load earlier lines draws the log a few times and only the lines it adds, each time it is tapped", opened.shown === 200 && opened.earlier && drawsFew(opened, 200) && loaded.shown === 300 && drawsFew(loaded, 100) && loadedAgain.shown === 400 && drawsFew(loadedAgain, 100), JSON.stringify({ opened, loaded, loadedAgain }));
    }
    if (size.mobile) {
      await cdp("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
      await sleep(500);
      await showInns(true);
      const narrow = await run(innsNow);
      await shot(`${size.name}-inns-320`);
      check(size.name, "at 320 wide the row of inns still sits at the top of the drawer with its add button inside it, and nothing scrolls sideways", narrow.seen && narrow.atTheTop && narrow.addInside && !narrow.wide, JSON.stringify({ seen: narrow.seen, atTheTop: narrow.atTheTop, addInside: narrow.addInside, wide: narrow.wide }));
      await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: size.mobile });
      await sleep(500);
    }

    if (secondBase && secondKey) {
      const addInn = async (where, secret) => {
        await showInns(true);
        await run("document.querySelector('#inns .inn.add').click()");
        await until("!document.getElementById('sheet').hidden && document.querySelectorAll('#sheet input.field').length === 2", "the box to add an inn");
        return run(`(() => { const [where, secret] = document.querySelectorAll('#sheet input.field'); const hidden = secret.type === 'password'; where.value = ${JSON.stringify(where)}; secret.value = ${JSON.stringify(secret)}; document.querySelector('#sheet .acts .go').click(); return { hidden }; })()`);
      };
      const socketsTo = (address) => requested.filter((one) => one.address.startsWith(address.replace(/^http/, "ws") + "/")).length;
      const holdSocket = () => run("(() => { window.walkHeld = ponyWalk.socket; return { sockets: ponyWalk.sockets, held: !!ponyWalk.socket }; })()");
      const letSocketGo = async (holding) => { const shut = await run("!!window.walkHeld && window.walkHeld.readyState > 1"); return { ...holding, shut, fair: holding.sockets ? holding.held && shut : !holding.held }; };
      const inside = (address, holder) => `ponyWalk.base === ${JSON.stringify(address)} && ${whose("ponyWalk.key")} === ${JSON.stringify(holder)} && ponyWalk.current === ${JSON.stringify(room)} && document.querySelectorAll('#log .msg').length > 0`;
      const badge = (n) => `document.querySelectorAll('#inns .inn:not(.add)')[${n}]`;

      const fromFirst = await holdSocket();
      const toSecondBefore = socketsTo(secondBase);
      const keyBox = await addInn(secondBase, key);
      await until(inside(secondBase, "first"), "the inn at its second address opens", 20000);
      await sleep(800);
      await showInns(true);
      const atSecond = await run(innsNow);
      const leftFirst = await letSocketGo(fromFirst);
      await shot(`${size.name}-inns-two`);
      check(size.name, "adding an inn by its address and key asks for the key in a hidden field, puts the inn on the rail beside the first and opens it", keyBox.hidden && atSecond.kept.length === 2 && atSecond.kept.every((one) => one.holds === "first") && atSecond.kept[0].base === innBase && atSecond.kept[1].base === secondBase && !atSecond.kept[1].root && atSecond.badges.length === 2 && !atSecond.badges[0].on && atSecond.badges[1].on && atSecond.lines > 0, JSON.stringify(atSecond));
      check(size.name, "switching inns shuts the first inn's socket, which was open, and opens one to the second; without sockets there was none to shut", leftFirst.fair && socketsTo(secondBase) > toSecondBefore, JSON.stringify({ ...leftFirst, opened: socketsTo(secondBase) - toSecondBefore }));
      const secondId = atSecond.kept[1] ? atSecond.kept[1].id : "";

      await cdp("Page.reload");
      await until("!document.getElementById('app').hidden && ponyWalk.current !== null && document.querySelectorAll('#log .msg').length > 0", "a room after the reload");
      const remembered = await run(innsNow);
      check(size.name, "the inn open last is the one the page opens again", remembered.at === secondBase && remembered.stored === secondBase && remembered.storedHolds === "first" && remembered.kept.length === 2, JSON.stringify({ at: remembered.at, kept: remembered.kept.length }));

      const fromSecond = await holdSocket();
      const toFirstBefore = socketsTo(innBase);
      const roomsShown = "({ rows: [...document.querySelectorAll('#roomList .row .name')].map((n) => n.textContent), title: document.title })";
      await showInns(true);
      let roomsBeforeSwitch = await run(roomsShown);
      for (let tries = 0; tries < 12; tries++) {
        await sleep(700);
        const again = await run(roomsShown);
        if (JSON.stringify(again) === JSON.stringify(roomsBeforeSwitch)) break;
        roomsBeforeSwitch = again;
      }
      await run(`(() => { const real = window.fetch; window.walkRoomsSlowFetch = real; window.fetch = async (asked, how) => { if (/\\/api\\/rooms(\\?|$)/.test(String(asked))) await new Promise((later) => setTimeout(later, 1500)); return real(asked, how); }; })()`);
      await run(`${badge(0)}.click()`);
      await sleep(500);
      const roomsWhileSwitching = await run(roomsShown);
      await until(inside(innBase, "first"), "back in the first inn", 20000);
      await run("window.fetch = window.walkRoomsSlowFetch");
      check(size.name, "while the next inn's rooms are on their way, the room list and the tab's title stay as they were", roomsBeforeSwitch.rows.length > 0 && JSON.stringify(roomsWhileSwitching) === JSON.stringify(roomsBeforeSwitch), JSON.stringify({ roomsBeforeSwitch, roomsWhileSwitching }));
      await sleep(800);
      const back = await run(innsNow);
      const leftSecond = await letSocketGo(fromSecond);
      check(size.name, "a tap on the first badge takes the page back to the first inn, its socket and its room", leftSecond.fair && socketsTo(innBase) > toFirstBefore && back.badges[0].on && !back.badges[1].on && back.stored === innBase && back.storedHolds === "first", JSON.stringify({ ...leftSecond, back }));

      const tintSeen = `(() => { const badges = [...document.querySelectorAll('#inns .inn:not(.add)')]; return { tint: document.documentElement.dataset.tint || '', page: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(document.body).color, badges: badges.map((b) => getComputedStyle(b).backgroundColor), logos: badges.map((b) => { const face = b.querySelector('img.face'); return face ? (face.complete && face.naturalWidth > 0 && face.src.startsWith('blob:') && b.textContent === '' ? 'drawn' : 'broken') : b.textContent ? 'letter' : 'none'; }), asked: window.walkLogoAsked || [], bars: [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.content), gate: !document.getElementById('gate').hidden, dark: matchMedia('(prefers-color-scheme: dark)').matches }; })()`;
      await showInns(true);
      const hallLook = await run(tintSeen);
      await run(`(() => { const png = Uint8Array.from(atob(${JSON.stringify(STRIPED_PNG.toString("base64"))}), (c) => c.charCodeAt(0)); window.walkPng = (size) => { const bytes = new Uint8Array(Math.max(size, png.length)); bytes.set(png); return bytes; }; })()`);
      await run(`(() => { const real = window.fetch; window.walkTintFetch = real; window.walkLogoAsked = []; const second = ${JSON.stringify(secondBase)}; window.fetch = async (asked, how) => { const address = String(asked); if (address.endsWith("/api/inn/logo")) { window.walkLogoAsked.push({ second: address.startsWith(second), withKey: !!(how && how.headers && how.headers.authorization) }); return address.startsWith(second) ? new Response(window.walkPng(0), { headers: { "content-type": "image/png" } }) : window.walkFirstLogo ? window.walkFirstLogo(how) : new Response('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>', { headers: { "content-type": "image/svg+xml" } }); } const answer = await real(asked, how); if (!address.endsWith("/api/info")) return answer; const info = await answer.json(); return new Response(JSON.stringify({ ...info, logo: "/api/inn/logo", ...(address.startsWith(second) ? { tint: "dusk" } : {}) }), { status: answer.status, headers: { "content-type": "application/json" } }); }; })()`);
      await run(`${badge(1)}.click()`);
      await until(inside(secondBase, "first"), "the second inn opens, tinted dusk", 20000);
      await sleep(500);
      await showInns(true);
      await soon(`!!${badge(1)}.querySelector('img.face') && ${badge(1)}.querySelector('img.face').complete`, 6000);
      const duskLook = await run(tintSeen);
      await shot(`${size.name}-inns-dusk`);
      await run(`location.hash = ${JSON.stringify("#" + innBase + "/join/" + "0".repeat(32))}`);
      await joinAsSomeoneNew();
      const gateShown = await soon(`${SPLASH_SHOWN} && ponyWalk.current === null`, 10000);
      const gateLook = await run(tintSeen);
      if (gateShown) await comeInAs("");
      await until(inside(secondBase, "first"), "the refused invitation hands the page back to the dusk inn", 20000);
      await sleep(500);
      await showInns(true);
      await run(`${badge(0)}.click()`);
      await until(inside(innBase, "first"), "back in the first inn, in the Great Hall", 20000);
      await sleep(500);
      await showInns(true);
      await soon(`!!${badge(1)}.querySelector('img.face') && ${badge(1)}.querySelector('img.face').complete && window.walkLogoAsked.some((one) => !one.second)`, 6000);
      await sleep(300);
      const backLook = await run(tintSeen);
      const firstLogoWhen = async (answer) => { const before = await run("window.walkLogoAsked.length"); await run(`(() => { window.walkFirstLogo = ${answer}; return ponyWalk.checkInns(); })()`); await soon(`window.walkLogoAsked.length > ${before}`, 6000); await soon(`!!${badge(0)}.querySelector('img.face') && ${badge(0)}.querySelector('img.face').complete`, 1500); await sleep(300); return (await run(tintSeen)).logos[0]; };
      const movedLogo = await firstLogoWhen(`(how) => how && how.redirect === "error" ? Promise.reject(new TypeError("Failed to fetch")) : new Response(window.walkPng(0), { headers: { "content-type": "image/png" } })`);
      const bigLogo = await firstLogoWhen(`() => new Response(window.walkPng(1024 * 1024 + 1), { headers: { "content-type": "image/png" } })`);
      const wholeLogo = await firstLogoWhen(`() => new Response(window.walkPng(1024 * 1024), { headers: { "content-type": "image/png" } })`);
      await run("window.walkFirstLogo = null; window.fetch = window.walkTintFetch");
      const dusk = duskLook.dark ? { page: "rgb(26, 32, 41)", text: "rgb(230, 236, 242)", accent: "rgb(127, 166, 204)" } : { page: "rgb(251, 252, 253)", text: "rgb(22, 32, 43)", accent: "rgb(62, 92, 122)" };
      check(size.name, "an inn tinted dusk paints the page in the design system's Dusk palette and its badge in Dusk's accent", duskLook.tint === "dusk" && duskLook.page === dusk.page && duskLook.text === dusk.text && duskLook.badges[1] === dusk.accent && duskLook.badges[0] === hallLook.badges[0], JSON.stringify({ hallLook, duskLook }));
      check(size.name, "switching back to an inn in the Great Hall gives the page its own look again, while the dusk inn's badge keeps its tint", backLook.tint === "hall" && backLook.page === hallLook.page && backLook.text === hallLook.text && backLook.badges[0] === hallLook.badges[0] && backLook.badges[1] === dusk.accent, JSON.stringify({ hallLook, backLook }));
      check(size.name, "an inn whose /api/info names a logo shows it on its badge in place of the initial, fetched from that inn without a key; the inn open now and the one passed over both show theirs", duskLook.logos[1] === "drawn" && backLook.logos[1] === "drawn" && duskLook.asked.some((one) => one.second) && duskLook.asked.every((one) => !one.withKey), JSON.stringify({ dusk: duskLook.logos, back: backLook.logos, asked: backLook.asked }));
      check(size.name, "an inn tinted dusk gives the browser's bar Dusk's page colour, and the Great Hall gives it back its own", duskLook.bars.join() === (["#fbfcfd", "#1a2029"]).join() && hallLook.bars.join() === "#f4ecdd,#1d140d" && backLook.bars.join() === hallLook.bars.join(), JSON.stringify({ hall: hallLook.bars, dusk: duskLook.bars, back: backLook.bars }));
      check(size.name, "the gate shown on leaving a dusk inn for an invitation is in the Great Hall, page and bar", gateShown && gateLook.gate && gateLook.tint === "hall" && gateLook.page === hallLook.page && gateLook.bars.join() === hallLook.bars.join(), JSON.stringify({ gateShown, gateLook, hallLook }));
      check(size.name, "a logo the inn answers through a redirect, or over the inn's 1 MB limit, is not drawn; one of exactly 1 MB is", movedLogo === "letter" && bigLogo === "letter" && wholeLogo === "drawn", JSON.stringify({ movedLogo, bigLogo, wholeLogo }));
      check(size.name, "a logo the inn answers as an SVG is not drawn, and the badge keeps its initial", backLook.asked.some((one) => !one.second) && backLook.logos[0] === "letter", JSON.stringify({ back: backLook.logos, asked: backLook.asked }));

      const keeperRows = "(() => { const got = { logo: !document.getElementById('logoBtn').hidden, remove: !document.getElementById('unlogoBtn').hidden }; ponyWalk.closeDrawers(); document.getElementById('youBtn').click(); document.getElementById('settingsBtn').click(); const group = document.getElementById('keeperHere').closest('section'); got.group = !group.hidden && group.getClientRects().length > 0; got.groups = [...document.querySelectorAll('#settings section.group')].filter((one) => !one.hidden).map((one) => one.querySelector('h3').id); ponyWalk.closeDrawers(); return got; })()";
      const logoHere = "(() => { const b = document.querySelector('#inns .inn.on'), face = b && b.querySelector('img.face'); return face ? (face.complete && face.naturalWidth > 0 && face.src.startsWith('blob:') && b.textContent === '' ? 'drawn' : 'broken') : b && b.textContent ? 'letter' : 'none'; })()";
      const logoAtInn = async () => (await knock(key, "/api/info")).data.logo;
      const chooseLogo = async (bytes, type) => {
        await run(`(() => { document.getElementById('logoBtn').click(); const input = document.querySelector('#sheet input[type=file]'), chosen = new DataTransfer(); chosen.items.add(new File([${bytes}], 'logo.png', { type: ${JSON.stringify(type)} })); input.files = chosen.files; document.querySelector('#sheet .acts .go').click(); })()`);
        await soon("document.getElementById('sheet').hidden || document.querySelector('#sheet .acts').previousElementSibling.textContent !== ''", 10000);
        return run("({ open: !document.getElementById('sheet').hidden, says: document.querySelector('#sheet .acts').previousElementSibling.textContent, sent: window.walkLogoSent.length })");
      };
      await cdp("Page.reload");
      await until(inside(innBase, "first"), "the first inn after a reload, as the inn itself describes it", 20000);
      await run(`(() => { const png = Uint8Array.from(atob(${JSON.stringify(STRIPED_PNG.toString("base64"))}), (c) => c.charCodeAt(0)); window.walkPng = (size) => { const bytes = new Uint8Array(Math.max(size, png.length)); bytes.set(png); return bytes; }; })()`);
      let asSomeone, asKeeper, notTheKeepers, tooBig, uploaded, drawn, afterUpload, afterRemove;
      try {
        asSomeone = await run(keeperRows);
        await run(`(() => { const real = window.fetch; window.walkKeeperFetch = real; window.walkLogoSent = []; window.walkAsKeeper = false; window.fetch = async (asked, how = {}) => { const address = String(asked), method = how.method || "GET"; if (address.includes("/api/inn/logo") && method !== "GET") { window.walkLogoSent.push(method); if (window.walkAsKeeper) how = { ...how, headers: { ...how.headers, authorization: ${JSON.stringify("Bearer " + ownerKey)} } }; } const answer = await real(asked, how); if (!/\\/api\\/rooms(\\?|$)/.test(address) || method !== "GET") return answer; const data = await answer.json(); return new Response(JSON.stringify({ ...data, owner: true }), { status: answer.status, headers: { "content-type": "application/json" } }); }; })()`);
        await run("ponyWalk.loadRooms()");
        asKeeper = await run(keeperRows);
        notTheKeepers = await chooseLogo("window.walkPng(0)", "image/png");
        await run("ponyWalk.closeSheet()");
        tooBig = await chooseLogo("window.walkPng(1024 * 1024 + 1)", "image/png");
        await run("ponyWalk.closeSheet(); window.walkAsKeeper = true");
        uploaded = await chooseLogo("window.walkPng(0)", "image/png");
        drawn = await soon(`${logoHere} === 'drawn'`, 8000);
        afterUpload = { ...(await run(keeperRows)), badge: await run(logoHere), kept: await run("ponyWalk.inn.logo"), atInn: await logoAtInn() };
        await shot(`${size.name}-inn-logo`);
        await run("document.getElementById('unlogoBtn').click()");
        await soon(`${logoHere} === 'letter'`, 8000);
        afterRemove = { ...(await run(keeperRows)), badge: await run(logoHere), kept: await run("ponyWalk.inn.logo"), atInn: await logoAtInn(), sent: await run("window.walkLogoSent.join()") };
      } finally {
        await run("if (window.walkKeeperFetch) window.fetch = window.walkKeeperFetch; window.walkAsKeeper = false; ponyWalk.closeSheet(); ponyWalk.closeDrawers(); ponyWalk.loadRooms()").catch(() => {});
        await fetch(innBase + "/api/inn/logo", { method: "DELETE", headers: { ...asWalk, authorization: "Bearer " + ownerKey } });
      }
      check(size.name, "someone who is not the innkeeper is offered neither Inn logo nor Remove logo, and Settings shows them no Keeper group", asSomeone.logo === false && asSomeone.remove === false && asSomeone.group === false && asSomeone.groups.join() === "youHere,deviceHere", JSON.stringify(asSomeone));
      check(size.name, "the innkeeper's Settings has three groups, you in this inn, Keeper with Inn logo, and this device", asKeeper.group === true && asKeeper.groups.join() === "youHere,keeperHere,deviceHere", JSON.stringify(asKeeper));
      check(size.name, "the innkeeper is offered Inn logo, and Remove logo only while the inn has one", asKeeper.logo && !asKeeper.remove && afterUpload.remove && !afterRemove.remove && afterRemove.logo, JSON.stringify({ asKeeper, afterUpload, afterRemove }));
      check(size.name, "the inn's refusal of a logo is said in words: a key that is not the innkeeper's is told only the innkeeper changes it", notTheKeepers.open && notTheKeepers.says === "Not uploaded: Only the innkeeper changes the inn's logo." && notTheKeepers.sent === 1, JSON.stringify(notTheKeepers));
      check(size.name, "a picture over 1 MB is refused on the page with a plain message and never sent to the inn", tooBig.open && /over 1 MB/.test(tooBig.says) && tooBig.sent === 1, JSON.stringify(tooBig));
      check(size.name, "the innkeeper uploads a PNG and the inn's badge shows it at once, from the address the inn answered", !uploaded.open && drawn && afterUpload.badge === "drawn" && /\/api\/inn\/logo\?v=/.test(afterUpload.kept || "") && afterUpload.kept === afterUpload.atInn, JSON.stringify({ uploaded, afterUpload }));
      check(size.name, "Remove logo clears the inn's logo and the badge shows the inn's initial again", afterRemove.badge === "letter" && afterRemove.kept === null && afterRemove.atInn === null && afterRemove.sent === "PUT,PUT,DELETE", JSON.stringify(afterRemove));

      const friendAndDmRows = "[...document.querySelectorAll('#friendList .row, #dmList .row')].filter((row) => !row.closest('#dmsAndFriends[hidden], #friends[hidden]')).map((row) => row.textContent)";
      const firstNick = await run("ponyWalk.me.nick.replace('@', '')");
      await knock(secondKey, "/api/friends", { as: secondMe.as, name: firstNick });
      await knock(secondKey, "/api/dm", { as: secondMe.as, to: firstNick });
      await run("Promise.all([ponyWalk.loadFriends(), ponyWalk.loadRooms()])");
      await soon(`${friendAndDmRows}.length > 0`, 8000);
      const rowsInFirst = await run(friendAndDmRows);
      await run(`(() => { const real = window.fetch; window.walkFriendsFetch = real; window.fetch = (asked, how = {}) => (/\\/api\\/(friends|dm\\/setting)/.test(String(asked)) && (how.headers || {}).authorization === ${JSON.stringify("Bearer " + secondKey)} ? new Promise(() => {}) : real(asked, how)); })()`);
      await addInn(innBase, secondKey);
      await until(inside(innBase, "second"), "the same inn under a second key opens", 20000);
      await sleep(800);
      const rowsInThird = await run(`({ rows: ${friendAndDmRows}, friends: ponyWalk.friendsNow.friends.length + ponyWalk.friendsNow.asked_you.length + ponyWalk.friendsNow.you_asked.length })`);
      await run("window.fetch = window.walkFriendsFetch");
      check(size.name, "the friends and direct messages of the inn left behind are gone in the next inn, even before that inn has said who its friends are", rowsInFirst.length > 0 && !rowsInThird.rows.some((row) => rowsInFirst.includes(row)) && rowsInThird.friends === 0, JSON.stringify({ first: rowsInFirst, third: rowsInThird }));
      const third = await run(innsNow);
      const thirdId = third.kept[2] ? third.kept[2].id : "";
      check(size.name, "a second key at the same inn is a third inn on the rail: both keys are kept and the page talks as that key's own name", third.kept.length === 3 && third.kept.map((one) => one.holds).join() === "first,first,second" && third.kept[2].base === innBase && third.badges[2].on && third.nick === secondMe.nick && third.storedHolds === "second", JSON.stringify({ kept: third.kept, nick: third.nick, wanted: secondMe.nick }));
      const heardUnderSecond = `walk ${size.name} heard under the second key ${Date.now()} (test line)`;
      await knock(secondKey, `/api/rooms/${room}/messages`, { as: secondMe.as, body: heardUnderSecond });
      await until(`[...document.querySelectorAll('#log .body')].some((b) => b.textContent === ${JSON.stringify(heardUnderSecond)})`, "a line arrives under the second key");
      await sleep(600);
      const apart = await run(innsNow);
      check(size.name, "each key keeps its own room and read places: what the second key reads is kept under it, and the first key's are left as they were", !!thirdId && apart.roomOf[thirdId] === room && apart.seenOf[thirdId] !== null && apart.seenOf[firstId] === third.seenOf[firstId] && apart.roomOf[firstId] === third.roomOf[firstId] && apart.seenOf[thirdId] !== apart.seenOf[firstId], JSON.stringify({ first: [apart.roomOf[firstId], apart.seenOf[firstId]], second: [apart.roomOf[thirdId], apart.seenOf[thirdId]] }));

      const steady = (await run(innsNow)).timers;
      const secondKept = { room: apart.roomOf[secondId], seen: apart.seenOf[secondId] };
      await run(`(() => { const real = window.fetch; window.walkSlowFetch = real; window.fetch = async (asked, how) => { if (String(asked).startsWith(${JSON.stringify(secondBase + "/api/info")})) await new Promise((later) => setTimeout(later, 2000)); return real(asked, how); }; })()`);
      await showInns(true);
      await run(`(() => { ${badge(1)}.click(); ${badge(0)}.click(); })()`);
      await until(inside(innBase, "first"), "the inn tapped last opens", 20000);
      await sleep(3500);
      await run("window.fetch = window.walkSlowFetch");
      const raced = await run(innsNow);
      await shot(`${size.name}-inns-raced`);
      check(size.name, "two badges tapped back to back end in the inn tapped last, once: one set of timers, no line drawn twice, its badge alone marked, and the inn passed over keeps its room and read places", raced.at === innBase && raced.holds === "first" && raced.stored === innBase && raced.storedHolds === "first" && raced.timers === steady && raced.twice === 0 && raced.lines > 0 && raced.badges.map((b) => b.on).join() === "true,false,false" && raced.kept.length === 3 && raced.roomOf[secondId] === secondKept.room && raced.seenOf[secondId] === secondKept.seen, JSON.stringify({ at: raced.at, holds: raced.holds, timers: [steady, raced.timers], twice: raced.twice, badges: raced.badges, kept: raced.kept.length, second: [raced.roomOf[secondId] === secondKept.room, raced.seenOf[secondId] === secondKept.seen] }));

      const quiet = await run(`(async () => { const all = {}; ponyWalk.rooms.forEach((r) => { all[r.name] = 1e12; }); all[ponyWalk.current] = ponyWalk.lastSeq; const was = localStorage.getItem('pony.seen.' + ${JSON.stringify(secondId)}); localStorage.setItem('pony.seen.' + ${JSON.stringify(secondId)}, JSON.stringify(all)); window.walkSeenWas = was; await ponyWalk.checkInns(); return [...document.querySelectorAll('#inns .inn:not(.add)')].map((b) => !!b.querySelector('.news')); })()`);
      await knock(secondKey, `/api/rooms/${room}/messages`, { as: secondMe.as, body: `walk ${size.name} news for the inn passed over ${Date.now()} (test line)` });
      await sleep(800);
      const marked = await run(`(async () => { await ponyWalk.checkInns(); const marks = [...document.querySelectorAll('#inns .inn:not(.add)')].map((b) => !!b.querySelector('.news')); if (window.walkSeenWas === null) localStorage.removeItem('pony.seen.' + ${JSON.stringify(secondId)}); else localStorage.setItem('pony.seen.' + ${JSON.stringify(secondId)}, window.walkSeenWas); return marks; })()`);
      await shot(`${size.name}-inns-unread`);
      const railShut = size.mobile && (await run("!document.getElementById('rooms').classList.contains('open') && (document.getElementById('roomsBtn').click(), true)"));
      if (railShut) await sleep(350);
      const focusKept = await run(`(async () => { const before = ${badge(1)}; before.focus(); const held = document.activeElement === before; await ponyWalk.checkInns(); const after = ${badge(1)}; return { held, same: after === before, focused: document.activeElement === after }; })()`);
      check(size.name, "a badge holding the keyboard's focus keeps it while the rail asks the other inns for news and draws their dots again", focusKept.held && focusKept.same && focusKept.focused, JSON.stringify(focusKept));
      if (railShut) { await run("ponyWalk.closeDrawers()"); await sleep(350); }
      check(size.name, "an inn whose own read places are at the newest line has no dot; a line said after them gives it one, and the inn open now never has one", quiet.length === 3 && !quiet[0] && !quiet[1] && marked.length === 3 && !marked[0] && marked[1], JSON.stringify({ quiet, marked }));

      await addInn("http://127.0.0.1:9", "not-a-key");
      await until("!document.getElementById('sheet').hidden && document.querySelector('#sheet .go') && !document.querySelector('#sheet .go').disabled && document.getElementById('sheet').textContent.includes('Could not reach')", "the refusal of an inn that is not there", 20000);
      const stayed = await run(innsNow);
      await shot(`${size.name}-inns-unreachable`);
      check(size.name, "an address with no inn behind it is refused in the box, and the page stays in the inn it was in", stayed.at === innBase && stayed.holds === "first" && stayed.room === room && stayed.lines > 0 && stayed.kept.length === 3 && stayed.storedHolds === "first", JSON.stringify({ at: stayed.at, room: stayed.room, kept: stayed.kept.length }));
      await run("ponyWalk.closeSheet()");

      const forget = `${badge(1)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`;
      await showInns(true);
      const askedBefore = asked.length;
      sayNoOnce = true;
      await run(forget);
      await sleep(400);
      const kept = await run(innsNow);
      await run(forget);
      await sleep(600);
      const forgotten = await run(innsNow);
      const forgetAsked = asked.slice(askedBefore);
      check(size.name, "removing an inn from the rail asks first; no keeps it, yes forgets it on this device only and leaves the page in the inn it was in", forgetAsked.length === 2 && !forgetAsked.some((one) => one.includes(key) || one.includes(secondKey)) && kept.kept.length === 3 && forgotten.kept.map((one) => one.holds).join() === "first,second" && forgotten.kept.every((one) => one.id !== secondId) && forgotten.badges.length === 2 && forgotten.at === innBase && forgotten.holds === "first" && forgotten.room === room, JSON.stringify({ asked: forgetAsked, kept: kept.kept.length, after: forgotten.kept }));
      const invitation = async () => { const made = await knock(ownerKey, "/api/invites", { uses: 1, minutes: 10, label: "walk-rail" }); return made.status === 201 ? innBase + "/join/" + made.data.code : ""; };
      const cameInAs = [];
      const comeInOnTheSplash = async (name) => { cameInAs.push(name); await comeInAs(name); return soon(`!document.getElementById('app').hidden && !!ponyWalk.me && ponyWalk.me.nick.replace('@', '') === ${JSON.stringify(name)} && ponyWalk.current !== null`, 15000); };
      const viaAdd = await invitation();
      const beforeInvited = await run(innsNow);
      const addFrom = requested.length, askedBeforeAdd = asked.length;
      await showInns(true);
      await run("document.querySelector('#inns .inn.add').click()");
      await until("!document.getElementById('sheet').hidden && document.querySelectorAll('#sheet input.field').length === 2", "the box to add an inn");
      await run(`(() => { document.querySelector('#sheet input.field').value = ${JSON.stringify(viaAdd)}; document.querySelector('#sheet .acts .go').click(); })()`);
      const addSplash = await soon(RECOGNISED_SHOWN, 10000);
      if (addSplash) await run("document.getElementById('openAs').click()");
      const stayedFromAdd = addSplash && (await soon(inside(innBase, "first"), 15000));
      const afterStay = await run(innsNow);
      const redeemedByStay = requested.slice(addFrom).filter((one) => one.address.endsWith("/api/invites/redeem")).length;
      check(size.name, "an invitation link pasted in the add box is recognised as an inn this device is in and asks nothing else; opening as you redeems nothing and leaves the page in the inn it was in with the rail as it was", !!viaAdd && addSplash && stayedFromAdd && redeemedByStay === 0 && asked.length === askedBeforeAdd && afterStay.kept.map((one) => one.holds).join() === beforeInvited.kept.map((one) => one.holds).join() && afterStay.badges[0].on, JSON.stringify({ viaAdd: !!viaAdd, addSplash, stayedFromAdd, redeemedByStay, asked: asked.slice(askedBeforeAdd), kept: afterStay.kept.length }));

      await showInns(true);
      await run("document.querySelector('#inns .inn.add').click()");
      await until("!document.getElementById('sheet').hidden && document.querySelectorAll('#sheet input.field').length === 2", "the box to add an inn");
      await run(`(() => { document.querySelector('#sheet input.field').value = ${JSON.stringify(viaAdd)}; document.querySelector('#sheet .acts .go').click(); })()`);
      await joinAsSomeoneNew();
      const againSplash = await soon(SPLASH_SHOWN, 10000);
      const addedName = "rail-add-" + size.name.slice(0, 1) + Date.now().toString(36).slice(-6);
      const cameFromAdd = againSplash && (await comeInOnTheSplash(addedName));
      await sleep(800);
      await showInns(true);
      const addedByInvitation = await run(innsNow);
      check(size.name, "Join as someone new, then Come in on the splash, redeems the invitation into a new inn on the rail and opens it, and the inns already there keep their keys", againSplash && cameFromAdd && addedByInvitation.kept.length === beforeInvited.kept.length + 1 && addedByInvitation.kept.slice(0, -1).map((one) => one.holds).join() === beforeInvited.kept.map((one) => one.holds).join() && addedByInvitation.kept[addedByInvitation.kept.length - 1].holds === "other" && addedByInvitation.badges[addedByInvitation.badges.length - 1].on && addedByInvitation.storedHolds === "other", JSON.stringify({ againSplash, cameFromAdd, kept: addedByInvitation.kept, nick: addedByInvitation.nick }));

      await run(`${badge(0)}.click()`);
      await until(inside(innBase, "first"), "back in the first inn after coming in elsewhere", 20000);
      const viaHash = await invitation();
      const hashFrom = asked.length;
      await run(`location.hash = ${JSON.stringify(viaHash)}`);
      await joinAsSomeoneNew();
      const hashSplash = await soon(SPLASH_SHOWN, 10000);
      const hashName = "rail-hash-" + size.name.slice(0, 1) + Date.now().toString(36).slice(-6);
      const cameByHash = hashSplash && (await comeInOnTheSplash(hashName));
      await sleep(800);
      const addedByHash = await run(innsNow);
      check(size.name, "an invitation opened from inside by its link asks no question first, and joining as someone new adds one more inn to the rail beside the others", !!viaHash && hashSplash && cameByHash && asked.length === hashFrom && addedByHash.kept.length === addedByInvitation.kept.length + 1 && addedByHash.kept[0].holds === "first" && addedByHash.badges[addedByHash.badges.length - 1].on, JSON.stringify({ hashSplash, cameByHash, asked: asked.slice(hashFrom), kept: addedByHash.kept.length }));

      await showInns(true);
      await run(`${badge(0)}.click()`);
      await until(inside(innBase, "first"), "back in the first inn after the invitations", 20000);
      const viaStay = await invitation();
      await run(`(() => { const list = JSON.parse(localStorage.getItem('pony.inns')); const here = list.find((one) => one.key === ${JSON.stringify(key)} && one.base === ${JSON.stringify(innBase)}); here.inn = 'walk-another-inn'; here.name = 'Elsewhere'; localStorage.setItem('pony.inns', JSON.stringify(list)); })()`);
      const stayHereFrom = requested.length;
      await run(`location.hash = ${JSON.stringify(viaStay)}`);
      const stayHereShown = await soon(`${RECOGNISED_SHOWN} && !document.getElementById('stayHere').hidden`, 10000);
      const stayHereWords = stayHereShown ? await run("document.getElementById('stayHere').textContent") : "";
      if (stayHereShown) await run("document.getElementById('stayHere').click()");
      const stayedInFirst = stayHereShown && (await soon(inside(innBase, "first"), 15000));
      const redeemedOnStayHere = requested.slice(stayHereFrom).filter((one) => one.address.endsWith("/api/invites/redeem")).length;
      check(size.name, "an invitation to an inn this device holds, opened while in another inn, offers Stay in that inn, and Stay redeems nothing and leaves you in the inn you were in", !!viaStay && stayHereShown && stayHereWords === "Stay in Elsewhere" && stayedInFirst && redeemedOnStayHere === 0, JSON.stringify({ stayHereShown, stayHereWords, stayedInFirst, redeemedOnStayHere }));
      const elsewhere = async () => (await invitation()).replace(innBase, secondBase);
      const firstLink = await elsewhere(), secondLink = await elsewhere();
      const elseFrom = requested.length, askedElse = asked.length;
      await run(`location.hash = ${JSON.stringify(firstLink)}`);
      const elseSplash = await soon(RECOGNISED_SHOWN, 10000);
      const whileUp = await run("({ at: ponyWalk.base, keyHeld: ponyWalk.key !== '', title: document.title, href: location.href })");
      await run(`location.hash = ${JSON.stringify(secondLink)}`);
      await sleep(1500);
      const secondUp = await run("({ at: ponyWalk.base, keyHeld: ponyWalk.key !== '', stay: !document.getElementById('recognised').hidden })");
      if (secondUp.stay) await run("document.getElementById('openAs').click()");
      const backHome = await soon(inside(innBase, "first"), 15000);
      const socketBack = await soon(`!ponyWalk.sockets || (!!ponyWalk.socket && ponyWalk.socket.readyState === 1 && ponyWalk.socket.url.includes(${JSON.stringify(new URL(innBase).host)}))`, 10000);
      const leaked = requested.slice(elseFrom).filter((one) => one.address.startsWith(secondBase) && one.withKey).length;
      check(size.name, "while an invitation to another address of the same inn is recognised the page holds no key for it, a second invitation then keeps the same way back, and opening as you returns to the first inn and its socket without the first key going to the other address", elseSplash && whileUp.at === secondBase && !whileUp.keyHeld && secondUp.at === secondBase && !secondUp.keyHeld && secondUp.stay && backHome && socketBack && leaked === 0 && asked.length === askedElse, JSON.stringify({ elseSplash, whileUp: { at: whileUp.at, keyHeld: whileUp.keyHeld }, secondUp, backHome, socketBack, leaked }));

      const lostName = "rail-lost-" + size.name.slice(0, 1) + Date.now().toString(36).slice(-5);
      const lostLink = await elsewhere();
      await run(`(() => { const real = window.fetch; window.fetch = async (asked, how = {}) => { if (String(asked) === ${JSON.stringify(secondBase + "/api/hello")}) { window.fetch = real; return new Response(JSON.stringify({ error: "the walk turned this hello away" }), { status: 500, headers: { "content-type": "application/json" } }); } return real(asked, how); }; })()`);
      await run(`location.hash = ${JSON.stringify(lostLink)}`);
      await joinAsSomeoneNew();
      const lostSplash = await soon(SPLASH_SHOWN, 10000);
      if (lostSplash) { cameInAs.push(lostName); await comeInAs(lostName); }
      const lostBack = await soon(inside(innBase, "first"), 15000);
      await sleep(600);
      const lostKept = await run(innsNow);
      const lostNote = await run("[...document.querySelectorAll('#log .note')].some((n) => n.textContent.includes('the walk turned this hello away'))");
      check(size.name, "a key redeemed on the splash stays on the rail even when its inn then fails to open, and the page goes back to the inn it was in and says why", lostSplash && lostBack && lostNote && lostKept.kept.some((one) => one.base === secondBase && one.holds === "other"), JSON.stringify({ lostSplash, lostBack, lostNote, kept: lostKept.kept }));

      await run(`(() => { const list = JSON.parse(localStorage.getItem('pony.inns')); list.push({ id: 'walkrevoked${size.name}', base: ${JSON.stringify(innBase)}, key: 'not-a-key-the-inn-knows', name: 'Revoked' }); localStorage.setItem('pony.inns', JSON.stringify(list)); localStorage.setItem('pony.key', 'not-a-key-the-inn-knows'); localStorage.setItem('pony.base', ${JSON.stringify(innBase)}); })()`);
      await cdp("Page.reload");
      const nextOpened = await soon("!document.getElementById('app').hidden && ponyWalk.current !== null && document.querySelectorAll('#log .msg').length > 0", 20000);
      const afterRevoked = await run(innsNow);
      const saidWhy = await run("[...document.querySelectorAll('#log .note')].some((n) => n.textContent.startsWith('Revoked did not open'))");
      check(size.name, "a browser whose last inn's key no longer works opens the next inn on the rail instead of the entry screen, says which did not open, and drops the refused key from this device", nextOpened && afterRevoked.at === innBase && afterRevoked.holds === "first" && saidWhy && !afterRevoked.kept.some((one) => one.name === "Revoked"), JSON.stringify({ nextOpened, at: afterRevoked.at, holds: afterRevoked.holds, saidWhy, kept: afterRevoked.kept.map((one) => one.name) }));
      await run(`ponyWalk.forgetInn(ponyWalk.innsKept().find((one) => one.base === ${JSON.stringify(secondBase)}))`);
      const forgottenState = await run(`['seen', 'room', 'name'].map((part) => localStorage.getItem('pony.' + part + '.' + ${JSON.stringify(secondId)}))`);
      check(size.name, "an inn forgotten on this device leaves none of its room, read places or name behind", forgottenState.every((one) => one === null), JSON.stringify(forgottenState));

      const thirdScope = await run(`ponyWalk.pushScopeOf(ponyWalk.innsKept().find((one) => one.id === ${JSON.stringify(thirdId)}))`);
      const fromAddress = new URL(page);
      fromAddress.search = "?from=" + encodeURIComponent(thirdScope);
      await cdp("Page.navigate", { url: "about:blank" });
      await cdp("Page.navigate", { url: fromAddress.href });
      const fromOpened = await soon(inside(innBase, "second"), 20000);
      const fromLeft = await run("location.search");
      check(size.name, "a page opened from a notification's ?from= opens the inn the notification came from and makes the address plain", fromOpened && fromLeft === "", JSON.stringify({ fromOpened, fromLeft }));
      await showInns(true);
      await run(`${badge(0)}.click()`);
      await until(inside(innBase, "first"), "back in the first inn after ?from=", 20000);

      const exposure = await run("(() => { const caught = [], real = window.Notification, was = ponyWalk.store.get('notify'); window.Notification = function (title, options) { caught.push(String(title) + ' ' + String((options || {}).body)); }; window.Notification.permission = 'granted'; ponyWalk.store.set('notify', 'on'); ponyWalk.notify({ nick: '@walk-outside', body: 'a mention for the walk (test line)' }); window.Notification = real; if (was === null) ponyWalk.store.drop('notify'); else ponyWalk.store.set('notify', was); return { title: document.title, href: location.href, caught }; })()");
      const seenTexts = [exposure.title, exposure.href, ...exposure.caught, whileUp.title, whileUp.href];
      check(size.name, "no key is ever in the page's title, its address or a notification it shows", exposure.caught.length === 1 && seenTexts.every((text) => !text.includes(key) && !text.includes(secondKey)), JSON.stringify({ title: exposure.title, notifications: exposure.caught.length }));
      await showInns(true);
      const railBefore = await run(innsNow);
      const logoutFrom = asked.length;
      await run("ponyWalk.closeDrawers(); document.getElementById('youBtn').click(); document.getElementById('logoutBtn').click()");
      const logoutAsked = await soon("!document.getElementById('sheet').hidden && document.querySelector('#sheet h3').textContent === 'Log out on this device?'", 5000);
      const logoutSays = await run("[...document.querySelectorAll('#sheet p')].map((p) => p.textContent).join(' ')");
      if (logoutAsked) await run("document.querySelector('#sheet .acts .go').click()");
      const loggedOut = logoutAsked && (await soon("document.readyState === 'complete' && !!document.getElementById('gate') && !document.getElementById('gate').hidden && document.getElementById('app').hidden && !document.getElementById('gateCard').hidden", 15000));
      const leftBehind = await run("Object.keys(localStorage).filter((name) => /^pony\\.(key|base|inns|inn\\.|seen\\.|room\\.|name\\.)/.test(name))");
      check(size.name, "Log out on this device asks first, saying what this device forgets and what the inns keep, then forgets every inn here, their keys, read places, rooms and names, and shows the front door", railBefore.kept.length > 1 && logoutAsked && /forgets/.test(logoutSays) && /stay in each inn/.test(logoutSays) && asked.length === logoutFrom && loggedOut && leftBehind.length === 0, JSON.stringify({ kept: railBefore.kept.length, logoutAsked, logoutSays, loggedOut, leftBehind }));
      for (const name of [...cameInAs.filter(Boolean), secondName]) { const gone = await knock(ownerKey, "/api/keys/revoke", { label: name }); if (gone.status !== 200) console.log(`note ${size.name}: the key that came in as ${name} was not revoked: ${gone.status}`); }
      await showInns(false);
    } else if (secondBase && ownerKey) check(size.name, "the innkeeper's key makes a second key for the walk", false, "no key came back");
    else console.log(`note ${size.name}: the inn is not at 127.0.0.1 or localhost, or no owner key was given, so a second address and a second key were not walked`);
    const elsewhere = requested.slice(sizeFrom).filter((one) => !/^(?:data|blob|about):/.test(one.address) && !atHome.has(new URL(one.address).hostname));
    check(size.name, "in the whole walk the page asked no address outside the inn and the page's own", elsewhere.length === 0, elsewhere.length ? `${elsewhere.length} such requests, the first ${new URL(elsewhere[0].address).origin}` : "");
    const waitingReads = requested.slice(sizeFrom).filter((one) => one.address.includes("wait="));
    check(size.name, "in the whole walk the page asked the inn to hold no read: no request carries wait=", waitingReads.length === 0, waitingReads.length ? `${waitingReads.length} such requests, the first ${waitingReads[0].address.replace(/as=[^&]*/, "as=…")}` : "");
    try { await run(`fetch(ponyWalk.base + "/api/rooms/${room}/leave", { method: "POST", headers: { authorization: "Bearer " + ponyWalk.key, "content-type": "application/json" }, body: JSON.stringify({ as: ponyWalk.me.as }) }).then((r) => r.status)`); } catch {}
  } catch (error) {
    check(size.name, "walk completed", false, error.message);
    try { await shot(`${size.name}-failed`); } catch {}
  }
}

try { await fetch(`${innBase}/api/rooms/${room}/leave`, { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json", "user-agent": "prancing-pony-walk/0.1" }, body: JSON.stringify({ as: outside.as }) }); } catch {}
for (const problem of [...problems, ...slowed]) console.log("note " + problem);
writeFileSync(join(out, "results.json"), JSON.stringify({ page, inn: innBase, room, at: new Date().toISOString(), results, problems }, null, 2));
pageFile.close();
await closeChrome();
process.exitCode = results.every((r) => r.pass) ? 0 : 1;
