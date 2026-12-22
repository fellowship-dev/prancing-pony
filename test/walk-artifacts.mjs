#!/usr/bin/env node
import { createSocket } from "node:dgram";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join, resolve } from "node:path";
import { BrowserCommandTimeout, LOCAL_NAMES, openChrome, pageAt, withBrowserCommandDeadline } from "./browser.mjs";

const args = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map((pair) => { const [name, ...rest] = pair.trim().split(" "); return [name, rest.join(" ")]; }));
if (!args.page || !args.inn || !args.room || !args["key-file"]) {
  console.error("usage: node test/walk-artifacts.mjs --page <address or file> --inn <inn address> --room <room> --key-file <path> [--out <dir>]");
  process.exit(2);
}
const innBase = args.inn.replace(/\/+$/, "");
const room = args.room;
const key = readFileSync(args["key-file"], "utf8").trim();
const out = resolve(args.out || "walk-artifacts-out");
mkdirSync(out, { recursive: true });
const AGENT = { "user-agent": "prancing-pony-walk/0.1" };
const asWalk = { ...AGENT, authorization: "Bearer " + key, "content-type": "application/json" };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const skipped = [];
const skip = (size, name, why) => { skipped.push({ size, name, why }); console.log(`skip ${size} ${name}: ${why}`); };
let activeCheck = "browser setup";
const check = (size, name, pass, detail = "") => {
  results.push({ size, name, pass: !!pass, detail });
  console.log(`${pass ? "ok  " : "FAIL"} ${size} ${name}${detail ? " — " + detail : ""}`);
  activeCheck = `${size}: after “${name}”`;
};

const info = await (await fetch(innBase + "/api/info", { headers: AGENT })).json();
const innId = JSON.parse(info.manifest).inn;
const artifactAt = typeof info.artifact_address === "string" ? info.artifact_address : "";
if (!artifactAt) {
  console.log("FAIL the inn names no artifact address in GET /api/info: set ARTIFACT_ADDRESS on the walk's inn");
  process.exit(1);
}

const reached = [];
const outside = createServer((asked, answer) => { reached.push(asked.url); answer.writeHead(200, { "content-type": "text/plain" }); answer.end("outside"); });
let connections = 0;
outside.on("connection", () => { connections += 1; });
await new Promise((done) => outside.listen(0, "127.0.0.1", done));
const OUTSIDE = `http://127.0.0.1:${outside.address().port}`;
const datagrams = [];
const udp = createSocket("udp4");
udp.on("message", (bytes) => datagrams.push(bytes.length));
await new Promise((done) => udp.bind(0, "127.0.0.1", done));
const UDP_PORT = udp.address().port;

const RUN = Date.now().toString(36);
const named = (name) => name.replace(/\.html$/, `-${RUN}.html`);
const leave = async (name, body, type = "text/html", as = "") => {
  const answer = await fetch(`${innBase}/api/files?name=${encodeURIComponent(named(name))}&room=${room}${as ? "&as=" + encodeURIComponent(as) : ""}`, { method: "POST", headers: { ...asWalk, "content-type": type }, body });
  if (!answer.ok) throw new Error(`leaving ${name} answered ${answer.status}`);
  return innBase + new URL((await answer.json()).url).pathname;
};
const viewOf = async (url, origin) => {
  const answer = await fetch(innBase + "/api/files/view", { method: "POST", headers: { ...asWalk, ...(origin ? { origin } : {}) }, body: JSON.stringify({ url }) });
  return answer.ok ? (await answer.json()).view : "";
};
const speaker = await (await fetch(innBase + "/api/hello", { method: "POST", headers: asWalk, body: JSON.stringify({ name: "walk-artifact-left" }) })).json();
const say = (body) => fetch(`${innBase}/api/rooms/${room}/messages`, { method: "POST", headers: asWalk, body: JSON.stringify({ as: speaker.as, body }) });
const atTheWorker = (host, path) => new Promise((done) => {
  const base = new URL(innBase);
  const asked = request({ host: base.hostname, port: base.port, path, method: "GET", headers: { host, ...AGENT } }, (answer) => {
    let said = "";
    answer.on("data", (part) => { said += part; });
    answer.on("end", () => done({ status: answer.statusCode, type: answer.headers["content-type"] || "", said: said.slice(0, 4000) }));
  });
  asked.on("error", (error) => done({ status: 0, type: "", said: error.message }));
  asked.end();
});

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
const QUIET = (n) => page(`Walk notes ${n}`, `<h1>Notes ${n}</h1><p>A page left by the walk.</p>`);
const ASKS = page("Walk asks", `<a id="out" href="https://brightwater.example/release">release</a><script>addEventListener("load", () => setTimeout(() => { document.getElementById("out").click(); fetch(${JSON.stringify(OUTSIDE + "/phone-home")}).catch(() => {}); location.hash = "#/routed"; parent.postMessage({ walk: { routed: location.hash } }, "*"); }, 300));</script>`);
const MOVES = page("Walk moves", `<script>setTimeout(() => { location.href = ${JSON.stringify(OUTSIDE + "/moved")}; }, 200);</script>`);
const REFRESHES = `<!doctype html><html><head><meta http-equiv="refresh" content="0;url=${OUTSIDE}/refreshed"><title>Walk refreshes</title></head><body></body></html>`;
const REACHES = page("Walk reaches", `<link rel="dns-prefetch" href="//walk-outside.localhost:${outside.address().port}"><link rel="preconnect" href="${OUTSIDE}"><script>let rtc = "none"; try { const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${UDP_PORT}" }] }); pc.createDataChannel("walk"); pc.createOffer().then((offer) => pc.setLocalDescription(offer)).catch(() => {}); rtc = "made"; } catch (error) { rtc = "refused: " + error.name; } parent.postMessage({ walk: { rtc } }, "*");</script>`);
const KEEPS = page("Walk keeps", `<script>window.walkKept = (async () => { const kept = {}; try { localStorage.setItem("walk", "1"); kept.storage = localStorage.getItem("walk") === "1"; } catch { kept.storage = false; } try { document.cookie = "walk=1"; kept.cookie = document.cookie.includes("walk=1"); } catch { kept.cookie = false; } try { await navigator.serviceWorker.register("/sw.js"); kept.worker = true; } catch { kept.worker = false; } return kept; })(); window.walkKept.then((kept) => { if (parent !== window) parent.postMessage({ walk: { kept } }, "*"); });</script>`);
const CLICKS = (n) => `<!doctype html><html><head><title>Walk ${n}</title></head><body><a id="out" href="${OUTSIDE}/${n}">out</a><script>setTimeout(() => document.getElementById("out").click(), 300);</script></body></html>`;
const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
const withBom = (text) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]);

const served = await pageAt(args.page);
const minted = [];
const { cdp: send, close, port: chromePort } = await openChrome((message) => {
  if (message.method === "Network.requestWillBeSent") minted.push({ address: message.params.request.url, method: message.params.request.method });
});
const cdp = withBrowserCommandDeadline(send, 20_000, () => activeCheck);
const run = async (expression) => {
  const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error("in page: " + (result.exceptionDetails.exception?.description || result.exceptionDetails.text));
  return result.result.value;
};
const until = async (expression, what, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await run(expression)) return; }
    catch (error) { if (error instanceof BrowserCommandTimeout) throw error; }
    await sleep(200);
  }
  throw new Error("timed out waiting for: " + what);
};
const soon = async (expression, ms = 6000) => {
  try { await until(expression, "", ms); return true; }
  catch (error) { if (error instanceof BrowserCommandTimeout) throw error; return false; }
};
const tabs = async () => (await fetch(`http://127.0.0.1:${chromePort}/json`)).json();
const askTab = (tab, expression) => new Promise((done) => {
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  const timer = setTimeout(() => { socket.close(); done(null); }, 5000);
  socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
  socket.onmessage = (event) => { const message = JSON.parse(event.data); if (message.id !== 1) return; clearTimeout(timer); socket.close(); done(message.result?.result?.value ?? null); };
  socket.onerror = () => { clearTimeout(timer); done(null); };
});
const shot = async (name) => { const { data } = await cdp("Page.captureScreenshot", { format: "png" }); writeFileSync(join(out, name + ".png"), Buffer.from(data, "base64")); };
const SIGNED_IN = `localStorage.setItem('pony.key', ${JSON.stringify(key)}); localStorage.setItem('pony.base', ${JSON.stringify(innBase)}); localStorage.setItem('pony.room.' + ${JSON.stringify(innId)}, ${JSON.stringify(room)}); localStorage.setItem('pony.name.' + ${JSON.stringify(innId)}, 'walk-artifacts')`;
const cardWith = (mark) => `[...document.querySelectorAll('#log .body')].reverse().find((b) => b.textContent.includes(${JSON.stringify(mark)}))?.querySelector('.artifact')`;
const WINDOW = "(() => { const box = document.getElementById('sheet'), frame = box.querySelector('iframe'), r = box.getBoundingClientRect(); return { shown: !box.hidden && box.dataset.kind === 'artifact', state: box.dataset.state || '', full: !!box.dataset.full, spin: !!box.querySelector('.view .spin'), src: frame ? frame.src : '', sandbox: frame ? frame.getAttribute('sandbox') : null, allow: frame ? frame.getAttribute('allow') : null, referrer: frame ? frame.referrerPolicy : '', bar: (box.querySelector('.bar') || {}).textContent || '', barShown: !!box.querySelector('.bar') && box.querySelector('.bar').getClientRects().length > 0, safe: (box.querySelector('.safe') || {}).textContent || '', older: box.querySelector('.older') && !box.querySelector('.older').hidden ? box.querySelector('.older').textContent : '', ask: box.querySelector('.ask') && !box.querySelector('.ask').hidden ? box.querySelector('.ask').textContent : '', blocked: box.querySelector('.blocked') && !box.querySelector('.blocked').hidden ? box.querySelector('.blocked').textContent : '', gone: (box.querySelector('.gone') || {}).textContent || '', w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight, backEntry: !!(history.state && history.state.artifact) }; })()";
const opened = async (mark) => { await run(`${cardWith(mark)}.click()`); await until("document.getElementById('sheet').dataset.state === 'open'", "the artifact " + mark + " open in its window", 20000); return run(WINDOW); };
const escape = () => run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
const views = () => minted.filter((one) => one.method === "POST" && one.address.endsWith("/api/files/view")).length;
const mark = (what) => `artifact-${what}-${Date.now().toString(36)}`;
const MORE_ROWS = "[...document.querySelectorAll('.more-layer [role=menuitem]')]";
const moreRows = async () => { await run("document.querySelector('#sheet .bar [aria-label=\"More\"]')?.click()"); await soon("!!document.querySelector('.more-layer')", 3000); return run(`${MORE_ROWS}.map((row) => row.textContent)`); };
const rowNamed = (text) => `${MORE_ROWS}.find((row) => row.textContent.startsWith(${JSON.stringify(text)}))`;
const tapped = async (text) => (await cdp("Runtime.evaluate", { expression: `(() => { const row = ${rowNamed(text)}; if (row) row.click(); return !!row; })()`, userGesture: true, returnByValue: true })).result.value;
const newTabs = async (before) => (await tabs()).filter((one) => one.type === "page" && !before.includes(one.id));
const noted = (text) => `document.getElementById('log').textContent.split(${JSON.stringify(text)}).length - 1`;
const VIEW_ANSWERED = (how) => `(() => { const real = window.fetch; window.fetch = async (asked, how = {}) => { if (!String(asked).endsWith('/api/files/view')) return real(asked, how); window.fetch = real; ${how} }; })()`;
const pick = (text) => run(`(() => { const row = ${rowNamed(text)}; if (row) row.click(); return !!row; })()`);
const sayCard = async (what, url) => { await say(`${what} ${url} (test line)`); await until(`!!${cardWith(what)}`, "the card for " + what); };
try {
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Network.enable");

  activeCheck = "open an expiring artifact in its own tab";
  const lateLink = { url: await leave("walk-late.html", QUIET("late")) };
  lateLink.view = await viewOf(lateLink.url);
  lateLink.at = Date.now();
  await cdp("Page.navigate", { url: lateLink.view });
  await until("document.readyState === 'complete'", "the late artifact in a tab of its own");
  lateLink.shownFirst = await run("document.title");

  for (const size of [{ name: "desktop", width: 1280, height: 800, mobile: false }, { name: "phone", width: 390, height: 844, mobile: true }]) {
    activeCheck = `${size.name}: open the room`;
    await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: size.mobile });
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: size.mobile });
    await cdp("Page.navigate", { url: served.address });
    await until("document.readyState === 'complete'", "the page");
    await run(SIGNED_IN);
    await cdp("Page.navigate", { url: served.address });
    await until(`!document.getElementById('app').hidden && ponyWalk.current === ${JSON.stringify(room)}`, "the room", 20000);
    await run("window.walkHeard = []; addEventListener('message', (event) => { if (event.data && event.data.walk) return walkHeard.push({ origin: event.origin, walk: event.data.walk }); walkHeard.push({ origin: event.origin, said: event.data }); })");

    const notes = `walk-notes-v2-${size.name}.html`, first = await leave(notes, QUIET(1)), second = await leave(notes, QUIET(2));
    const firstMark = mark("first"), secondMark = mark("second");
    await sayCard(firstMark, first);
    await until(`${cardWith(firstMark)}?.querySelector('.about').textContent.includes('v1 of 2')`, "the older copy's metadata", 8000);
    await run(`(() => {
      const fetchVersions = window.fetch;
      window.fetch = (address, options) => {
        const asked = new URL(address, location.href);
        if (asked.pathname !== "/api/files/versions" || asked.searchParams.get("url") !== ${JSON.stringify(second)}) {
          return fetchVersions(address, options);
        }
        window.fetch = fetchVersions;
        return new Promise((release) => { window.releaseWalkVersions = release; })
          .then(() => fetchVersions(address, options));
      };
    })()`);
    await sayCard(secondMark, second);
    await until("typeof window.releaseWalkVersions === 'function'", "the newer copy's request held before fetching versions");
    const placeholder = await run(`(() => {
      const card = ${cardWith(secondMark)};
      return card.querySelector('.title').textContent.includes('v2') && !card.querySelector('.about').textContent;
    })()`);
    check(size.name, "a filename containing v2 stays a placeholder while its metadata is pending", placeholder);
    await run("window.releaseWalkVersions(); delete window.releaseWalkVersions");
    await until(`${cardWith(secondMark)}?.querySelector('.about').textContent.includes('v2')`, "the newer copy's metadata", 8000);
    const cards = await run(`[${cardWith(firstMark)}, ${cardWith(secondMark)}].map((card) => ({ text: card.textContent, title: card.querySelector('.title').textContent, about: card.querySelector('.about').textContent, href: card.getAttribute('href'), focusable: card.tabIndex === 0, role: card.getAttribute('role'), w: Math.round(card.getBoundingClientRect().width) }))`);
    check(size.name, "a line that carries an .html file shows a card in place of the link: the page's title, its version and size, Tap to open, a button and no link to the file", cards[1].title === "Walk notes 2" && /v2 · \d+ B/.test(cards[1].about) && cards[1].text.includes("Tap to open") && cards[1].href === null && cards[1].focusable && cards[1].role === "button" && cards[1].w <= 320, JSON.stringify(cards[1]));
    check(size.name, "an older copy's card says which copy it is of how many: v1 of 2", cards[0].title === "Walk notes 1" && cards[0].about.includes("v1 of 2"), JSON.stringify(cards[0]));
    await shot(`${size.name}-1-card`);
    await run("window.walkSeen = 0; visualViewport.addEventListener('resize', () => { walkSeen = innerHeight; })");
    for (const tall of [size.height - 336, size.height]) {
      activeCheck = `${size.name}: open the room`;
    await cdp("Emulation.setDeviceMetricsOverride", { width: size.width, height: tall, deviceScaleFactor: 2, mobile: size.mobile });
      await until(`walkSeen === ${tall}`, "the page seeing the screen " + tall + " tall");
    }

    const viewsBefore = views();
    const opening = await run(`(() => { ${cardWith(secondMark)}.click(); return ${WINDOW}; })()`);
    await until("document.getElementById('sheet').dataset.state === 'open'", "the window open", 20000);
    const open = await run(WINDOW);
    const fills = size.mobile ? open.w === open.vw && open.h === open.vh : Math.abs(open.w - Math.round(open.vw * 0.92)) <= 2 && Math.abs(open.h - Math.round(open.vh * 0.92)) <= 2;
    check(size.name, "tapping the card opens the window at once with a spinner while the inn makes a view link", opening.shown && opening.state === "opening" && opening.spin && opening.src === "", JSON.stringify(opening));
    check(size.name, "the page then runs in a frame from the artifact address, sandboxed with scripts and forms only and nothing allowed, and the spinner goes", open.src.startsWith(artifactAt + "/v/") && open.sandbox === "allow-scripts allow-forms" && open.allow === "" && open.referrer === "no-referrer" && !open.spin && views() === viewsBefore + 1, JSON.stringify({ src: open.src.slice(0, 60), sandbox: open.sandbox, allow: open.allow, referrer: open.referrer, spin: open.spin, views: views() - viewsBefore }));
    check(size.name, size.mobile ? "on a phone the window is the whole screen, also after the keyboard came and went" : "on a desktop the window is 92% of the page with the room dimmed behind, also after the page was made shorter and tall again", fills && (await run("!document.getElementById('shade').hidden")), JSON.stringify({ w: open.w, h: open.h, vw: open.vw, vh: open.vh }));
    check(size.name, "the bar names the page and its copy, v2 of 2, and a line under it says it cannot see your key", open.bar.includes("Walk notes 2") && open.bar.includes("v2 of 2") && open.safe.includes("It cannot see your key.") && !open.older, JSON.stringify({ bar: open.bar, safe: open.safe, older: open.older }));
    const barButtons = await run("[...document.querySelectorAll('#sheet .bar button')].map((one) => ({ label: one.getAttribute('aria-label'), shown: one.getClientRects().length > 0 && one.getBoundingClientRect().width > 0 }))");
    check(size.name, "the bar shows its buttons, Close the page, Full screen and More, where a finger or a mouse can reach them", ["Close the page", "Full screen", "More"].every((label) => barButtons.some((one) => one.label === label && one.shown)), JSON.stringify(barButtons));
    await shot(`${size.name}-2-open`);
    await run("document.querySelector('#sheet .bar [aria-label=\"Full screen\"]').click()");
    const full = await run(WINDOW);
    await run("document.querySelector('#sheet .handle').click()");
    const back = await run(WINDOW);
    check(size.name, "full screen fills the screen and hides the bar, and the handle at the top brings the bar back without reloading the page", full.full && !full.barShown && full.w === full.vw && full.h === full.vh && !back.full && back.barShown && back.src === open.src, JSON.stringify({ full: [full.w, full.h, full.barShown], back: [back.full, back.barShown] }));
    await escape();
    await sleep(300);
    const closed = await run(WINDOW);
    const focusBack = await run(`document.activeElement === ${cardWith(secondMark)}`);
    check(size.name, "closing the window gives focus back to the card that opened it", focusBack);
    check(size.name, "Escape closes the window: the frame is gone, so the page stops running, and the back entry it added is taken away", !closed.shown && closed.src === "" && !(await run("!!document.querySelector('#sheet iframe')")) && !closed.backEntry, JSON.stringify(closed));
    const again = await opened(secondMark);
    check(size.name, "opening the card again asks the inn for a new view link, never the one that has run out", again.src.startsWith(artifactAt + "/v/") && again.src !== open.src && views() === viewsBefore + 2, JSON.stringify({ views: views() - viewsBefore, same: again.src === open.src }));
    const frameEscape = "Escape pressed with the focus inside the page still closes the window: the inn's script tells the room { escape: true }";
    activeCheck = `${size.name}: ${frameEscape}`;
    const box = await run("(() => { const r = document.querySelector('#sheet iframe').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 });
    const inFrame = await run("document.activeElement && document.activeElement.tagName === 'IFRAME'");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    const escapedFromFrame = await soon("document.getElementById('sheet').hidden && !document.querySelector('#sheet iframe')", 3000);
    if (escapedFromFrame) {
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    }
    check(size.name, frameEscape, inFrame && escapedFromFrame, JSON.stringify({ inFrame, escapedFromFrame }));
    if (!escapedFromFrame) await escape();
    await sleep(300);
    await opened(secondMark);
    await run("history.back()");
    const gestured = await soon("document.getElementById('sheet').hidden && !document.querySelector('#sheet iframe')", 5000);
    check(size.name, "the back gesture closes the window and stays in the room", gestured && (await run(`ponyWalk.current === ${JSON.stringify(room)} && !document.getElementById('app').hidden`)), JSON.stringify({ gestured }));

    const older = await opened(firstMark);
    check(size.name, "an older copy opens with a bar that names the newest, and Open newest opens v2 by a new view link", older.older.includes("An older copy. Newest: v2") && older.bar.includes("v1 of 2"), JSON.stringify({ older: older.older, bar: older.bar }));
    await run("document.querySelector('#sheet .older button').click()");
    await until("document.getElementById('sheet').dataset.state === 'open' && document.querySelector('#sheet .bar').textContent.includes('v2 of 2')", "the newest copy", 20000);
    const newest = await run(WINDOW);
    check(size.name, "Open newest shows the newest copy in the same window and leaves one back entry", newest.bar.includes("Walk notes 2") && !newest.older && newest.src !== older.src && newest.backEntry && (await run("history.length")) >= 2, JSON.stringify({ bar: newest.bar, older: newest.older }));
    await escape();
    await sleep(300);
    await leave(notes, QUIET(3), "text/html", speaker.as);
    const third = await opened(secondMark);
    await soon(`${cardWith(firstMark)}.textContent.includes('v1 of 3') && ${cardWith(secondMark)}.textContent.includes('v2 of 3')`, 5000);
    const refreshed = await run(`[${cardWith(firstMark)}, ${cardWith(secondMark)}].map((card) => card.querySelector('.about').textContent)`);
    check(size.name, "a copy left after the cards were drawn is seen when one is opened: the window names the newest, v3, and every card of that name says it is one of 3", third.older.includes("Newest: v3") && third.bar.includes("v2 of 3") && refreshed[0].includes("v1 of 3") && refreshed[1].includes("v2 of 3"), JSON.stringify({ older: third.older, bar: third.bar, refreshed }));
    const copiesAt = await run("(() => { const one = document.querySelector('#sheet .bar .copies'); if (!one) return null; const r = one.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; })()");
    if (copiesAt) for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x: copiesAt.x, y: copiesAt.y, button: "left", clickCount: 1 });
    const listed = (await soon("!!document.querySelector('.more-layer [role=menuitemradio]')", 3000)) && (await run(`(() => { const layer = document.querySelector('.more-layer'); return { placement: layer.dataset.placement, label: layer.querySelector('.menu').getAttribute('aria-label'), rows: [...layer.querySelectorAll('[role=menuitemradio]')].map((row) => ({ name: row.querySelector('.name').textContent, when: (row.querySelector('.hint') || {}).textContent || '', marked: row.getAttribute('aria-checked') === 'true' && row.classList.contains('on'), focused: document.activeElement === row })) }; })()`));
    check(size.name, "v2 of 3 in the bar, tapped where it is drawn, opens a sheet of every copy, " + (size.mobile ? "from the foot of a phone's screen" : "beside the words on a desktop"), !!copiesAt && !!listed && listed.rows.length === 3 && listed.placement === (size.mobile ? "sheet" : "popover"), JSON.stringify({ copiesAt, listed }));
    const inn = await (await fetch(`${innBase}/api/files/versions?url=${encodeURIComponent(second)}`, { headers: asWalk })).json();
    const said = (inn.versions || []).map((one) => "v" + one.version + (one.by ? " · by " + one.by.replace("@", "") : ""));
    const whenSaid = await run(`${JSON.stringify((inn.versions || []).map((one) => one.at))}.map((at) => at ? new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "")`);
    check(size.name, "the sheet lists the copies newest first, each with who left it and when, as GET /api/files/versions says", !!listed && listed.rows.map((one) => one.name).join() === said.join() && said.map((one) => one.split(" ")[0]).join() === "v3,v2,v1" && said[0] === "v3 · by walk-artifact-left" && listed.rows.every((one, at) => one.when !== "" && one.when === whenSaid[at]), JSON.stringify({ rows: listed && listed.rows, said, whenSaid }));
    check(size.name, "the copy that is open, v2, is the one marked, and the focus starts on it", !!listed && listed.rows.filter((one) => one.marked).map((one) => one.name.split(" ")[0]).join() === "v2" && listed.rows[1].focused, JSON.stringify(listed && listed.rows));
    const viewsBeforeChoice = views();
    await run("[...document.querySelectorAll('.more-layer [role=menuitemradio]')].find((row) => /^v1( |$)/.test(row.querySelector('.name').textContent))?.click()");
    await until("document.getElementById('sheet').dataset.state === 'open' && document.querySelector('#sheet .bar').textContent.includes('v1 of 3')", "the older copy chosen from the sheet", 20000);
    const chosen = await run(WINDOW);
    check(size.name, "choosing an older copy in the sheet opens it in the same window by a new view link, with the bar that names the newest, v3 by who left it, and Open newest", chosen.bar.includes("Walk notes 1") && chosen.older.includes("An older copy. Newest: v3 by walk-artifact-left") && chosen.older.includes("Open newest") && !(await run("!!document.querySelector('.more-layer')")) && views() === viewsBeforeChoice + 1, JSON.stringify({ bar: chosen.bar, older: chosen.older, views: views() - viewsBeforeChoice }));
    await shot(`${size.name}-2-older-from-the-sheet`);
    await escape();
    await sleep(300);

    await opened(secondMark);
    const theirRows = await moreRows();
    const savedFromMenu = await run(`(async () => { const got = {}; const real = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { got.saved = { name: this.download, from: this.href.split(':')[0] }; }; const row = ${rowNamed("Download")}; if (row) row.click(); for (let i = 0; row && i < 40 && !got.saved; i++) await new Promise((later) => setTimeout(later, 150)); HTMLAnchorElement.prototype.click = real; got.menu = !!document.querySelector('.more-layer'); got.state = document.getElementById('sheet').dataset.state; return got; })()`);
    check(size.name, "More, Download saves this copy under its file name, as today's save does, and the page stays open", theirRows[0] === "Download " + named(notes) && !!savedFromMenu.saved && savedFromMenu.saved.name === named(notes) && savedFromMenu.saved.from === "blob" && !savedFromMenu.menu && savedFromMenu.state === "open", JSON.stringify({ rows: theirRows, ...savedFromMenu }));
    await moreRows();
    const viewsBeforeCopy = views();
    await run("window.walkCopied = ''; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.walkCopied = text; } } })");
    const copyOffered = await pick("Copy link");
    await soon("!!window.walkCopied", 3000);
    const copied = await run("window.walkCopied");
    check(size.name, "More, Copy link copies the file's link the line carries, which opens only for people who read the room, never a view link", copyOffered && copied === second && !copied.startsWith(artifactAt) && !copied.includes("/v/") && views() === viewsBeforeCopy, JSON.stringify({ copyOffered, copied, views: views() - viewsBeforeCopy }));
    await moreRows();
    await run("document.querySelector('.more-layer .menu')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await sleep(300);
    const afterEscape = await run("({ menu: !!document.querySelector('.more-layer'), shown: !document.getElementById('sheet').hidden, state: document.getElementById('sheet').dataset.state, focus: document.activeElement ? document.activeElement.getAttribute('aria-label') || document.activeElement.tagName + '.' + document.activeElement.className : '' })");
    check(size.name, "Escape pressed in the More menu closes only the menu: the window stays open and the focus goes back to More", !afterEscape.menu && afterEscape.shown && afterEscape.state === "open" && afterEscape.focus === "More", JSON.stringify(afterEscape));
    await moreRows();
    const viewsBeforeBlocked = views(), notedBlocked = await run(noted("This browser blocked the new tab."));
    await run("window.walkOpen = window.open; window.open = () => null");
    const blockedOffered = await pick("Open in its own tab");
    const blockedSaid = await soon(`${noted("This browser blocked the new tab.")} > ${notedBlocked}`, 3000);
    await sleep(500);
    await run("window.open = window.walkOpen");
    check(size.name, "More, Open in its own tab in a browser that blocks the tab says so and asks the inn for no view link", blockedOffered && blockedSaid && views() === viewsBeforeBlocked, JSON.stringify({ blockedOffered, blockedSaid, views: views() - viewsBeforeBlocked }));
    await moreRows();
    const tabsBeforeRefusal = (await tabs()).map((one) => one.id), notedRefusal = await run(noted("You can no longer open this page"));
    await run(VIEW_ANSWERED("return new Response(JSON.stringify({ error: 'no such file' }), { status: 404, headers: { 'content-type': 'application/json' } });"));
    const refusalOffered = await tapped("Open in its own tab");
    const refusalSaid = await soon(`${noted("You can no longer open this page")} > ${notedRefusal}`, 4000);
    await sleep(1000);
    const leftOpen = await newTabs(tabsBeforeRefusal);
    for (const one of leftOpen) await fetch(`http://127.0.0.1:${chromePort}/json/close/${one.id}`);
    check(size.name, "More, Open in its own tab when the inn refuses the view link closes the blank tab it opened and says why in the room", refusalOffered && refusalSaid && leftOpen.length === 0, JSON.stringify({ refusalOffered, refusalSaid, leftOpen: leftOpen.map((one) => one.url) }));
    await moreRows();
    const framed = await run("document.querySelector('#sheet iframe').src");
    const viewsBeforeTab = views(), tabsBefore = (await tabs()).map((one) => one.id);
    await run(VIEW_ANSWERED("await new Promise((go) => { window.walkRelease = go; }); return real(asked, how);"));
    const tabOffered = await tapped("Open in its own tab");
    let blank = null;
    for (let i = 0; tabOffered && i < 25 && !blank; i++) { await sleep(200); blank = (await newTabs(tabsBefore))[0] || null; }
    const blankCut = blank ? await askTab(blank, "window.opener === null") : null;
    await run("window.walkRelease && window.walkRelease()");
    let ownTab = null;
    for (let i = 0; blank && i < 50 && !ownTab; i++) { await sleep(200); ownTab = (await tabs()).find((one) => one.id === blank.id && one.url.startsWith(artifactAt + "/v/") && one.title === "Walk notes 2"); }
    for (const one of await newTabs(tabsBefore)) await fetch(`http://127.0.0.1:${chromePort}/json/close/${one.id}`);
    const stillOpen = await run("document.getElementById('sheet').dataset.state === 'open'");
    check(size.name, "More, Open in its own tab opens a tab cut from the room's page before any view link is asked for, then shows this copy there by a view link made at the tap, not the one the window holds", tabOffered && blankCut === true && !!ownTab && ownTab.url !== framed && views() === viewsBeforeTab + 1 && stillOpen, JSON.stringify({ tabOffered, blankCut, tab: ownTab ? ownTab.url.slice(0, 60) : null, same: ownTab ? ownTab.url === framed : null, views: views() - viewsBeforeTab, stillOpen }));
    await escape();
    await sleep(300);
    const meNow = await run("ponyWalk.me"), keeper = meNow.nick.startsWith("@");
    const theirsMark = mark("theirs"), mineMark = mark("mine"), mineFile = `walk-mine-${size.name}.html`;
    await sayCard(theirsMark, await leave(`walk-theirs-${size.name}.html`, QUIET("theirs"), "text/html", speaker.as));
    await soon(`${cardWith(theirsMark)}.querySelector('.about').textContent.includes('walk-artifact-left')`, 8000);
    await opened(theirsMark);
    const notMine = await moreRows();
    await escape();
    await sleep(300);
    check(size.name, "More offers no Remove on a copy another name left, to a name that is not the innkeeper", !keeper && notMine.length > 0 && !notMine.some((row) => row.startsWith("Remove")), JSON.stringify({ keeper, nick: meNow.nick, notMine, why: keeper ? "the walk's key must not be the innkeeper's: give it a key the innkeeper made" : "" }));
    const mine = await leave(mineFile, QUIET("mine"), "text/html", meNow.as);
    await sayCard(mineMark, mine);
    await soon(`${cardWith(mineMark)}.querySelector('.about').textContent.includes('v1')`, 8000);
    await opened(mineMark);
    await run("ponyWalk.guest = true");
    const asGuest = await moreRows();
    await run("document.querySelector('.more-layer .menu')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await run("ponyWalk.guest = false");
    check(size.name, "a guest is never offered Remove this copy, even on a copy left under its name, since the inn refuses every guest", asGuest.length > 0 && !asGuest.some((row) => row.startsWith("Remove")), JSON.stringify(asGuest));
    const mineRows = await moreRows();
    const removeOffered = await pick("Remove this copy");
    const confirming = removeOffered && (await soon("!document.querySelector('#sheet .ask').hidden", 3000));
    const confirmSaid = await run("document.querySelector('#sheet .ask').textContent");
    if (confirming) await run("window.dispatchEvent(new MessageEvent('message', { data: { open: 'https://brightwater.example/forged' }, source: document.querySelector('#sheet iframe').contentWindow }))");
    await sleep(300);
    const askedAfterForged = await run("document.querySelector('#sheet .ask').textContent");
    check(size.name, "a page that asks to open a link while Remove this copy is being asked does not change the question under it", confirming && askedAfterForged === confirmSaid && !askedAfterForged.includes("forged"), JSON.stringify({ confirming, confirmSaid, askedAfterForged }));
    if (confirming) await run("[...document.querySelectorAll('#sheet .ask button')].find((one) => one.textContent === 'Remove')?.click()");
    const shut = confirming && (await soon("document.getElementById('sheet').hidden", 5000));
    const dimmed = shut && (await soon(`${cardWith(mineMark)}.classList.contains('removed')`, 8000));
    const mineCard = await run(`${cardWith(mineMark)}.textContent`);
    const listedMine = await (await fetch(`${innBase}/api/files/versions?url=${encodeURIComponent(mine)}`, { headers: asWalk })).json();
    check(size.name, "More offers Remove this copy on a copy your name left; it asks first, then the inn removes it, the window closes and the card says who removed it", mineRows.includes("Remove this copy") && confirmSaid.includes(`Remove ${named(mineFile)} v1?`) && shut && dimmed && mineCard.includes(`${named(mineFile)} v1 was removed by ${meNow.nick.replace("@", "")}`) && !!(listedMine.versions && listedMine.versions[0] && listedMine.versions[0].removed), JSON.stringify({ mineRows, confirmSaid, shut, dimmed, mineCard, removed: listedMine.versions && listedMine.versions[0] && listedMine.versions[0].removed }));
    if (!shut) { await escape(); await sleep(300); }

    const asksMark = mark("asks");
    await sayCard(asksMark, await leave(`walk-asks-${size.name}.html`, ASKS));
    await run("walkHeard.length = 0");
    await opened(asksMark);
    const asked = await soon("!document.querySelector('#sheet .ask').hidden", 8000);
    const asking = await run(WINDOW);
    check(size.name, "a link tapped inside the page asks first: it names the address in full and offers Stay and Open in a new tab", asked && asking.ask.includes("This page wants to open brightwater.example") && asking.ask.includes("https://brightwater.example/release") && asking.ask.includes("Stay") && asking.ask.includes("Open in a new tab"), JSON.stringify(asking.ask));
    await soon("!document.querySelector('#sheet .blocked').hidden", 5000);
    const blocked = await run(WINDOW);
    check(size.name, "a page that tries to send to the internet is stopped and the window says so", blocked.blocked.includes("Blocked: this page tried to send to " + new URL(OUTSIDE).host) && blocked.blocked.includes("Pages in a room cannot reach the internet.") && !reached.includes("/phone-home"), JSON.stringify(blocked.blocked));
    await run("document.querySelector('#sheet .ask button').click()");
    const stayed = await run(WINDOW);
    const faded = await soon("document.querySelector('#sheet .blocked').hidden", 9000);
    check(size.name, "Stay closes the question and keeps the page open, and the notice fades", !stayed.ask && stayed.state === "open" && faded, JSON.stringify({ ask: stayed.ask, faded }));
    const heard = await run("walkHeard");
    const routed = heard.find((one) => one.walk && one.walk.routed);
    check(size.name, "a page that routes by its address's hash keeps working in the window: it loads from its own address, not from text", !!routed && routed.walk.routed === "#/routed", JSON.stringify(routed || heard));
    if (size.name === "desktop") check("browser", "4 of 7, a message from the artifact arrives with event.origin \"null\"", heard.length > 0 && heard.every((one) => one.origin === "null"), JSON.stringify(heard.map((one) => one.origin)));
    await shot(`${size.name}-3-asks`);
    await escape();
    await sleep(300);

    const goneMark = mark("gone"), gone = await leave(`walk-gone-${size.name}.html`, QUIET("gone"));
    await sayCard(goneMark, gone);
    await soon(`${cardWith(goneMark)}.querySelector('.about').textContent.includes('v1')`, 8000);
    await fetch(innBase + "/api/files/remove", { method: "POST", headers: asWalk, body: JSON.stringify({ url: gone }) });
    await run(`${cardWith(goneMark)}.click()`);
    await until("document.getElementById('sheet').dataset.state === 'unreachable'", "the window saying the page is gone");
    const refused = await run(WINDOW);
    check(size.name, "a page that was removed, or whose room you left, opens to a plain sentence and Close, and no frame", refused.gone.includes("You can no longer open this page: you left the room, or it was removed.") && refused.src === "", JSON.stringify(refused.gone));
    await shot(`${size.name}-4-unreachable`);
    await run("document.querySelector('#sheet .gone button').click()");
    check(size.name, "Close puts you back in the room", await soon("document.getElementById('sheet').hidden && document.getElementById('shade').hidden", 3000));
    const goneCard = await run(`({ text: ${cardWith(goneMark)}.textContent, removed: ${cardWith(goneMark)}.classList.contains('removed') })`);
    check(size.name, "the card of a removed page is dimmed and says which copy was removed, and a tap opens nothing", goneCard.removed && goneCard.text.includes(`${named(`walk-gone-${size.name}.html`)} v1 was removed`), JSON.stringify(goneCard));

    const diesMark = mark("dies"), dies = await leave(`walk-dies-${size.name}.html`, QUIET("dies"));
    await sayCard(diesMark, dies);
    await run(`(() => { const real = window.fetch; window.fetch = async (asked, how = {}) => { const answer = await real(asked, how); if (!String(asked).endsWith('/api/files/view')) return answer; window.fetch = real; await real(${JSON.stringify(innBase + "/api/files/remove")}, { method: 'POST', headers: { authorization: 'Bearer ' + ponyWalk.key, 'content-type': 'application/json' }, body: JSON.stringify({ url: ${JSON.stringify(dies)} }) }); return answer; }; })()`);
    await run(`${cardWith(diesMark)}.click()`);
    const died = await soon("document.getElementById('sheet').dataset.state === 'unreachable'", 15000);
    const diedSays = await run(WINDOW);
    check(size.name, "a view link that stops working between being made and loading is not shown as the page: the window says it can no longer be opened", died && diedSays.gone.includes("You can no longer open this page") && !(await run("!!document.querySelector('#sheet iframe')")), JSON.stringify({ died, gone: diedSays.gone, state: diedSays.state }));
    await escape();
    await sleep(300);

    for (const [said, wrong] of [["javascript:", "javascript:alert(1)"], ["data:", "data:text/html,<p>x</p>"], ["the page's own address", served.address.replace(/[^/]*$/, "v/x")]]) {
      await run(`(() => { const real = window.fetch; window.fetch = async (asked, how = {}) => { if (!String(asked).endsWith('/api/files/view')) return real(asked, how); window.fetch = real; return new Response(JSON.stringify({ view: ${JSON.stringify(wrong)}, expires_in: 60 }), { status: 200, headers: { 'content-type': 'application/json' } }); }; })()`);
      await run(`${cardWith(secondMark)}.click()`);
      const kept = await soon("document.getElementById('sheet').dataset.state === 'unreachable'", 8000);
      const shown = await run(WINDOW);
      check(size.name, `a view link that is not on the artifact address (${said}) is refused, and no frame is made`, kept && shown.gone.includes("not on its artifact address") && shown.src === "" && !(await run("!!document.querySelector('#sheet iframe')")), JSON.stringify({ kept, gone: shown.gone }));
      await escape();
      await sleep(300);
    }

    if (size.name !== "desktop") continue;
    const keepsMark = mark("keeps");
    await sayCard(keepsMark, await leave("walk-keeps.html", KEEPS));
    await run("walkHeard.length = 0");
    await opened(keepsMark);
    await soon("walkHeard.some((one) => one.walk && one.walk.kept)", 8000);
    const framedKept = ((await run("walkHeard")).find((one) => one.walk && one.walk.kept) || { walk: {} }).walk.kept;
    await escape();
    const reachMark = mark("reach");
    await sayCard(reachMark, await leave("walk-reach.html", REACHES));
    await run("walkHeard.length = 0");
    const connectionsBefore = connections;
    await opened(reachMark);
    await sleep(3000);
    const rtc = ((await run("walkHeard")).find((one) => one.walk && one.walk.rtc) || { walk: {} }).walk.rtc;
    check("browser", "2 of 7, WebRTC reaches nothing outside an artifact: the page ran, and no packet comes to a STUN address it names", rtc !== undefined && datagrams.length === 0, JSON.stringify({ rtc, datagrams: datagrams.length }));
    console.log(`note browser 2 of 7, preconnect is an accepted gap (Burr, room line 2163): ${connections - connectionsBefore} connection(s) came to the address an artifact preconnects to; dns-prefetch asks no server the walk can watch`);
    await escape();
    const bomMark = mark("bom");
    await sayCard(bomMark, await leave("walk-bom.html", withBom(CLICKS("bom")), "text/html"));
    await opened(bomMark);
    const bomCaught = await soon(`!document.querySelector('#sheet .ask').hidden && document.querySelector('#sheet .ask').textContent.includes(${JSON.stringify(OUTSIDE + "/bom")})`, 6000);
    check("browser", "6 of 7, a file in UTF-8 with a byte-order mark still runs the inn's script first: its link is caught and asked about", bomCaught && !reached.includes("/bom"), JSON.stringify({ bomCaught, reached }));
    await escape();
    await sleep(300);
    const UTF16_REFUSED = "This page is saved as UTF-16. Save it as UTF-8 and leave it again.";
    const utf16Url = await leave("walk-utf16.html", utf16(CLICKS("utf16")));
    const utf16Asked = await fetch(innBase + "/api/files/view", { method: "POST", headers: asWalk, body: JSON.stringify({ url: utf16Url }) });
    const utf16Said = String((await utf16Asked.json().catch(() => ({}))).error || "");
    const utf16Mark = mark("utf16");
    await sayCard(utf16Mark, utf16Url);
    await run(`${cardWith(utf16Mark)}.click()`);
    await soon("document.getElementById('sheet').dataset.state === 'unreachable'", 8000);
    const utf16Window = await run("(document.querySelector('#sheet .gone p') || {}).textContent || ''");
    check("browser", "6 of 7, a file in UTF-16 is never opened as a page: its view link is refused, 400, with the sentence that asks for UTF-8, and the window shows that sentence as the inn wrote it", utf16Asked.status === 400 && utf16Said === UTF16_REFUSED && utf16Window === UTF16_REFUSED && !(await run("!!document.querySelector('#sheet iframe')")) && !reached.includes("/utf16"), JSON.stringify({ status: utf16Asked.status, utf16Said, utf16Window }));
    await escape();
    await sleep(300);

    const fence = (await fetch(innBase + "/", { headers: { ...AGENT, accept: "text/html" } })).headers.get("content-security-policy") || "";
    await cdp("Page.navigate", { url: innBase + "/" });
    await until("document.readyState === 'complete'", "the inn's own page");
    for (const [name, body, path] of [["walk-moves.html", MOVES, "/moved"], ["walk-refreshes.html", REFRESHES, "/refreshed"]]) {
      const view = await viewOf(await leave(name, body), innBase);
      if (!view) { check("browser", `1 of 7, the inn makes a view link for ${name} to frame on its own page`, false); continue; }
      await run(`(() => { const frame = document.createElement('iframe'); frame.setAttribute('sandbox', 'allow-scripts allow-forms'); frame.setAttribute('allow', ''); frame.src = ${JSON.stringify(view)}; document.body.append(frame); })()`);
      await sleep(2500);
      check("browser", `1 of 7, the inn's own page's frame-src stops an artifact moving its frame away with ${path === "/moved" ? "location =" : "a <meta http-equiv=\"refresh\">"} (Chrome; Safari and Firefox are not walked here)`, fence.includes(`frame-src ${artifactAt}`) && !reached.includes(path), JSON.stringify({ fence, reached }));
    }

    const keepsView = await viewOf(await leave("walk-keeps-tab.html", KEEPS));
    await cdp("Page.navigate", { url: keepsView });
    await until("document.readyState === 'complete'", "the artifact in a tab of its own");
    const tabKept = await run("window.walkKept || null");
    check("browser", "3 of 7, localStorage, cookies and serviceWorker.register fail in a tab of its own as they do in the frame", !!tabKept && !!framedKept && [tabKept, framedKept].every((kept) => !kept.storage && !kept.cookie && !kept.worker), JSON.stringify({ tab: tabKept, frame: framedKept }));

    const FIVE = "5 of 7, the artifact address with a last dot or in capitals reaches the Worker as the artifact address and never as the inn; the same host name on a port the setting does not name is the inn";
    if (LOCAL_NAMES.includes(new URL(innBase).hostname)) {
      const viewToken = new URL(await viewOf(first)).pathname;
      const host = new URL(artifactAt).host, innHost = new URL(innBase).host;
      const [lastDot, capitals, asInn, innAsked, elsewhere] = await Promise.all([
        atTheWorker(host.replace(/(:\d+)?$/, ".$1"), viewToken),
        atTheWorker(host.toUpperCase(), viewToken),
        atTheWorker(host.replace(/(:\d+)?$/, ".$1"), "/api/info"),
        atTheWorker(innHost, viewToken),
        atTheWorker(new URL(artifactAt).hostname + ":1", "/api/info"),
      ]);
      check("browser", FIVE, lastDot.status === 200 && lastDot.said.includes("Walk notes 1") && capitals.status === 200 && asInn.status === 404 && !innAsked.said.includes("Walk notes") && elsewhere.status === 200 && elsewhere.type.includes("json"), JSON.stringify({ lastDot: lastDot.status, capitals: capitals.status, asInn: asInn.status, innAsked: innAsked.status, elsewhere: elsewhere.status }));
    } else skip("browser", FIVE, "NOT RUN against a live inn: it asks with plain HTTP and a hand-made Host header, which only a local inn answers; at a live inn Cloudflare's edge answers 301 to HTTPS before the Worker sees the host");

    await cdp("Page.navigate", { url: served.address });
    await until("document.readyState === 'complete'", "the page again");
    await sleep(Math.max(0, lateLink.at + 61000 - Date.now()));
    const { entries } = await cdp("Page.getNavigationHistory");
    const lateEntry = entries.find((one) => one.url === lateLink.view);
    if (lateEntry) await cdp("Page.navigateToHistoryEntry", { entryId: lateEntry.id });
    await sleep(1500);
    const onBack = await run("({ at: location.href, title: document.title, words: document.body ? document.body.textContent.slice(0, 120) : '' })");
    await cdp("Page.reload");
    await sleep(1500);
    const onReload = await run("({ at: location.href, title: document.title, words: document.body ? document.body.textContent.slice(0, 120) : '' })");
    const keptNothing = (seen) => seen.at === lateLink.view && !seen.title.includes("Walk notes") && !seen.words.includes("Notes late");
    check("browser", "7 of 7, after the 60 seconds a view link opened in a tab shows nothing on Back or on a reload", lateLink.shownFirst === "Walk notes late" && !!lateEntry && keptNothing(onBack) && keptNothing(onReload), JSON.stringify({ shownFirst: lateLink.shownFirst, onBack, onReload }));
  }
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "(() => { const real = window.fetch; window.fetch = async (asked, how) => { const answer = await real(asked, how); if (!String(asked).endsWith('/api/info')) return answer; const info = await answer.json(); delete info.artifact_address; return new Response(JSON.stringify(info), { status: answer.status, headers: { 'content-type': 'application/json' } }); }; })()" });
  await cdp("Page.navigate", { url: served.address });
  await until(`!document.getElementById('app').hidden && ponyWalk.current === ${JSON.stringify(room)} && !!document.querySelector('#log .artifact')`, "the room on an inn that names no artifact address", 20000);
  const saved = await run("(async () => { const card = document.querySelector('#log .artifact'), got = { hint: card.querySelector('.hint').textContent, about: card.querySelector('.about').textContent }; const real = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { got.saved = { name: this.download, from: this.href.split(':')[0] }; }; card.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); for (let i = 0; i < 40 && !got.saved; i++) await new Promise((later) => setTimeout(later, 150)); HTMLAnchorElement.prototype.click = real; got.window = !document.getElementById('sheet').hidden; return got; })()");
  check("desktop", "on an inn that names no artifact address the card says Download to view, and a tap saves the file under its name instead of opening a window", saved.hint === "Download to view" && !!saved.saved && /\.html$/.test(saved.saved.name) && saved.saved.from === "blob" && !saved.window, JSON.stringify(saved));
} catch (error) {
  check("walk", "the artifacts walk completed", false, error.message);
  if (!(error instanceof BrowserCommandTimeout)) {
    try { await shot("failed"); } catch {}
  }
}

writeFileSync(join(out, "results.json"), JSON.stringify({ page: served.address, inn: innBase, artifacts: artifactAt, room, at: new Date().toISOString(), results, skipped }, null, 2));
served.close();
outside.close();
udp.close();
await close();
process.exitCode = results.length > 0 && results.every((one) => one.pass) ? 0 : 1;
