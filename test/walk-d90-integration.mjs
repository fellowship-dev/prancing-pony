import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import connector from "../connector/src/index.ts";
import { openChrome, tabOpenedAt } from "./browser.mjs";
import { worker } from "./inn.mjs";
import { relayRoomSocket } from "./fixtures/d90-live-inn.mjs";

const element = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const says = (selector, text) => `${element(selector)}?.innerText.includes(${JSON.stringify(text)})`;
const control = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.textContent.trim() === ${JSON.stringify(label)})`;

export async function walkD90Integration({ edge, origin, east, eastOrigin, west, westOrigin, session, installation, memberKey, tool, data, inventory, ownerReadback, linkWest, setEastOutage, startNewManagement }) {
  const width = Number(process.env.D90_WIDTH);
  assert.ok([360, 390, 1280].includes(width));
  const out = process.env.D90_EVIDENCE;
  mkdirSync(out, { recursive: true });
  const temp = mkdtempSync(join(tmpdir(), "d90-browser-"));
  const keyFile = join(temp, "test.pem");
  const certFile = join(temp, "test.crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile,
    "-days", "1", "-subj", "/CN=pony.test", "-addext", "subjectAltName=DNS:*.pony.test"], { stdio: "ignore" });
  const routes = new Map([
    [new URL(origin).host, (request) => connector.fetch(request, edge)],
    [new URL(eastOrigin).host, (request) => east.fetch ? east.fetch(request) : worker.fetch(request, east.env)],
    [new URL(westOrigin).host, (request) => worker.fetch(request, west.env)],
  ]);
  const disconnectStatuses = [];
  const browserReads = [];
  const roomFrames = new Map();
  const roomSocketIds = new Set();
  let activeRoomSocket = null;
  let phase = "loading an ordinary door and the opted-in room";
  const server = createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, async (asked, sent) => {
    const handler = routes.get(asked.headers.host);
    if (!handler) { sent.writeHead(404).end(); return; }
    try {
      const pieces = [];
      for await (const piece of asked) pieces.push(piece);
      const headers = new Headers(asked.headers);
      headers.set("cf-connecting-ip", "203.0.113.9");
      const answer = await handler(new Request("https://" + asked.headers.host + asked.url, {
        method: asked.method, headers, ...(pieces.length ? { body: Buffer.concat(pieces) } : {}),
      }));
      if (asked.method === "POST" && asked.url === "/workspaces/agents") disconnectStatuses.push(answer.status);
      const url = new URL(asked.url, "https://" + asked.headers.host);
      const roomRead = asked.method === "GET" && url.origin === eastOrigin && url.pathname === "/api/rooms/stable/messages";
      if (roomRead && answer.ok) {
        const payload = await answer.clone().json();
        browserReads.push({ at: Date.now(), cursor: url.searchParams.get("after"), messages: payload.messages });
      }
      if (url.origin === eastOrigin && url.pathname === "/" && answer.ok && answer.headers.get("content-type")?.startsWith("text/html")) {
        const html = await answer.text();
        const root = '<html lang="en">';
        assert.ok(html.includes(root));
        const tagged = html.replace(root, '<html lang="en" data-d90-fixture>');
        const responseHeaders = new Headers(answer.headers);
        responseHeaders.delete("content-length");
        sent.writeHead(answer.status, Object.fromEntries(responseHeaders));
        sent.end(tagged);
      } else {
        sent.writeHead(answer.status, Object.fromEntries(answer.headers));
        sent.end(Buffer.from(await answer.arrayBuffer()));
      }
    } catch {
      sent.writeHead(500).end();
    }
  });
  const relay = east.local ? relayRoomSocket(server, eastOrigin, east.local) : null;
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;
  const redirects = [];
  let chrome;
  try {
    chrome = await openChrome((message, tell) => {
      const { method, params } = message;
      if (method === "Network.webSocketCreated") {
        const room = new URL(params.url);
        if (room.host === new URL(eastOrigin).host && room.pathname === "/api/rooms/stable/ws") roomSocketIds.add(params.requestId);
      } else if (method === "Network.webSocketHandshakeResponseReceived" && roomSocketIds.has(params.requestId) && params.response.status === 101) {
        activeRoomSocket = params.requestId;
      } else if (method === "Network.webSocketClosed" && params.requestId === activeRoomSocket) {
        activeRoomSocket = null;
      } else if (method === "Network.webSocketFrameReceived" && roomSocketIds.has(params.requestId)) {
        try {
          const { type, message: line } = JSON.parse(params.response.payloadData);
          if (type === "message" && typeof line?.body === "string") roomFrames.set(line.body, Date.now());
        } catch {}
      }
      if (method !== "Fetch.requestPaused") return;
      const { request, requestId } = params;
      const target = new URL(request.url);
      redirects.push(target.pathname);
      tell("Fetch.fulfillRequest", {
        requestId, responseCode: 302,
        responseHeaders: [{ name: "Location", value: origin + target.pathname + target.search }],
      });
    }, [
      "--ignore-certificate-errors", "--no-proxy-server", "--disable-background-networking",
      `--host-resolver-rules=MAP *.pony.test 127.0.0.1:${port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
    ]);
    const main = chrome.cdp;
    await main("Fetch.enable", { patterns: [{ urlPattern: "https://app.prancingpony.chat/home*", resourceType: "Document" }] });
    await main("Network.enable");
    for (const cookie of session.split("; ")) {
      const equals = cookie.indexOf("=");
      assert.equal((await main("Network.setCookie", {
        url: origin, name: cookie.slice(0, equals), value: cookie.slice(equals + 1), secure: true, httpOnly: true, sameSite: "Lax", path: "/",
      })).success, true);
    }
    function driver(cdp) {
      const run = async (expression) => {
        const result = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
        return result.result.value;
      };
      const until = async (expression, what, timeout = 12000) => {
        const end = Date.now() + timeout;
        while (Date.now() < end) {
          if (await run(expression).catch(() => false)) return;
          await new Promise((done) => setTimeout(done, 100));
        }
        assert.fail(`${what}: ${await run("document.body?.innerText.slice(0,500)").catch(() => "")}`);
      };
      const tap = async (selector) => {
        await cdp("Page.bringToFront");
        const target = `(() => {
          const node = ${selector};
          if (!node || node.disabled || !node.checkVisibility({visibilityProperty:true})) return null;
          node.scrollIntoView({block:"nearest"});
          const {x,y,width,height} = node.getBoundingClientRect();
          const p = {x:x+width/2,y:y+height/2};
          return node.contains(document.elementFromPoint(p.x,p.y)) ? p : null;
        })()`;
        await until(target, "actionable control");
        const point = await run(target);
        for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
      };
      const type = async (selector, value) => {
        await run(`${element(selector)}.focus(); ${element(selector)}.select(); true`);
        await cdp("Input.insertText", { text: value });
      };
      const shot = async (name) => {
        await cdp("Page.bringToFront");
        await run(`document.fonts.ready.then(() => Promise.allSettled(document.getAnimations()
          .filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime))
          .map(animation => animation.finished))).then(() => true)`);
        const { data } = await cdp("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(out, name + ".png"), Buffer.from(data, "base64"));
      };
      const size = (height = width === 360 ? 800 : width === 390 ? 844 : 800) =>
        cdp("Emulation.setDeviceMetricsOverride", { width, height, mobile: width <= 390, deviceScaleFactor: 1 });
      const go = (url) => cdp("Page.navigate", { url });
      return { run, until, tap, type, shot, size, go };
    }
    const page = driver(main);
    await page.size();
    await page.go(westOrigin + "/?agentInvite=bar&room=stable");
    await page.until("document.documentElement.dataset.app === '1' && !document.querySelector('#gate').hidden", "ordinary door loaded");
    assert.equal(await page.run('document.documentElement.hasAttribute("data-d90-fixture")'), false);
    assert.equal(await page.run('!!document.querySelector("#agentInvite, .rail-home")'), false);
    assert.equal(await page.run('localStorage.getItem("pony.agentInvite")'), null);
    await page.shot("00-ordinary-door");
    await page.go(eastOrigin + "/?agentInvite=bar&room=stable");
    await page.tap(element("#useKey"));
    await page.type("#innAddress", eastOrigin);
    await page.type("#key", memberKey);
    await page.tap(element("#enter"));
    await page.until(says("#log", "the blue lantern is lit"), "seeded room and member");
    await page.until(`${element('.rail-home img')}?.naturalWidth > 0`, "fixture Home rail has a loaded logo");
    assert.equal(await page.run(`${element(".rail-home")}.getAttribute("aria-label")`), "Home");
    await page.shot("01-original-room");
    const cta = control("#agentInvite a", "Set up in My Agents");
    let compactBarLayout = null;
    if (width <= 390) {
      phase = "compact bar with long history and a focused composer";
      const measure = () => page.run(`(() => {
        const box = (selector) => {
          const el = document.querySelector(selector);
          const { top, bottom, left, right, width, height } = el.getBoundingClientRect();
          return { top, bottom, left, right, width, height,
            hittable: el.contains(document.elementFromPoint(left + width / 2, top + height / 2)) };
        };
        const log = document.querySelector("#log");
        const lines = [...log.querySelectorAll(".msg")];
        const latest = lines.at(-1).getBoundingClientRect();
        const bounds = log.getBoundingClientRect();
        return { viewport: { width: visualViewport.width, height: visualViewport.height },
          messages: lines.length, historyHeight: log.scrollHeight, historyViewport: log.clientHeight,
          latestLineVisible: latest.top >= bounds.top && latest.bottom <= bounds.bottom + 1,
          focused: document.activeElement.id, draft: document.querySelector("#text").value,
          bar: box("#agentInvite"), setup: box("#agentInvite a"), composer: box("#composer"), text: box("#text"), send: box("#send") };
      })()`);
      await page.until(`!!${cta} && document.querySelector("#log").querySelectorAll(".msg").length >= 19`, "compact bar with 19 stored messages");
      const normal = await measure();
      await page.shot("01a-compact-bar-long-history");
      assert.ok(normal.historyHeight > normal.historyViewport, "room history can scroll");
      assert.ok(normal.setup.hittable, "the bar link remains actionable above the composer");
      const draft = "Fixture draft for a reduced mobile viewport.";
      await page.tap(element("#text"));
      await page.type("#text", draft);
      const focused = await measure();
      await page.shot("01b-compact-bar-composer-focused");
      assert.equal(focused.focused, "text");
      assert.equal(focused.draft, draft);
      await page.size(420);
      await page.until("visualViewport.height <= 421", "simulated reduced viewport");
      const reduced = await measure();
      await page.shot("01c-compact-bar-reduced-viewport");
      assert.equal(reduced.focused, "text");
      assert.equal(reduced.draft, draft);
      assert.ok(reduced.historyHeight > reduced.historyViewport && reduced.historyViewport > 0);
      assert.ok(reduced.bar.bottom <= reduced.composer.top + 1, "bar does not cover the composer");
      for (const [label, target] of Object.entries({ setup: reduced.setup, text: reduced.text, send: reduced.send })) {
        assert.ok(target.hittable && target.left >= 0 && target.right <= reduced.viewport.width + 1
          && target.top >= 0 && target.bottom <= reduced.viewport.height + 1, label + " remains actionable in the reduced viewport");
      }
      await main("Input.dispatchMouseEvent", { type: "mouseWheel", x: width / 2, y: 130, deltaX: 0, deltaY: 2000 });
      await page.until(`(() => {
        const log = document.querySelector("#log");
        return log.scrollHeight - log.clientHeight - log.scrollTop < 2;
      })()`, "scroll to the latest history while the composer stays focused");
      const scrolled = await measure();
      assert.equal(scrolled.focused, "text");
      assert.equal(scrolled.draft, draft);
      assert.equal(scrolled.latestLineVisible, true);
      await page.shot("01d-compact-bar-scroll-to-latest-at-reduced-height");
      await page.size();
      await page.run(`${element("#text")}.select(); true`);
      for (const type of ["keyDown", "keyUp"]) await main("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      await page.until(`${element("#text")}.value === ""`, "clear fixture draft without sending");
      compactBarLayout = { normal, focused, reduced, scrolled, keyboard: "viewport resize simulation", draftSent: false };
    }

    const invitation = new URL(await page.run(`${cta}.href`));
    assert.equal(invitation.searchParams.get("room"), "stable");
    assert.equal(invitation.searchParams.get("bring_id"), null, "characterize the first missing contract field");
    phase = "room invitation and separate East consent";
    await page.tap(cta);
    await page.until(says("main", "Bring an agent to"), "room CTA opens fixture Home");
    await page.until(says(".home-agent-card", "rowan-codex"), "existing management agent card");
    await page.until(`new URL(location.href).searchParams.get("bring_id") === "east"`, "configured origin resolves east");
    const homeDestination = await page.run("location.href");
    await page.until(says(".home-agent-card", "No workspace has approved rowan-codex"), "management-only card");
    await page.shot("02-my-agents-management-only");
    await linkWest();
    await main("Page.reload");
    await page.until(says(".home-agent-card", "Not in this Brightwater, brightwater-east.pony.test"), "west approval leaves same-name east unapproved");
    await page.shot("02a-same-name-west-only");
    const westOnly = [{ id: "west", origin: westOrigin, name: "Brightwater", nick: "rowan-west", status: "confirmed", rooms: ["stable"] }];
    const approveAgent = control("main a", "Let rowan-codex into Brightwater");
    const linkToManage = await page.run(`${approveAgent}?.href`);
    const manager = new URL(linkToManage);
    assert.equal(manager.searchParams.get("installation"), installation);
    assert.equal(manager.searchParams.get("workspace"), "east");
    assert.deepEqual((await inventory())[0].workspaces, westOnly);

    async function moveToConsent(approve = approveAgent) {
      await page.tap(approve);
      const opened = await tabOpenedAt(chrome.port, (url) => url.startsWith(origin + "/workspaces?"));
      const tab = driver(opened.cdp);
      await tab.size();
      await tab.until(says("main", "Manage workspaces"), "existing workspace manager");
      await tab.shot("03-workspace-manager");
      const specific = control("main button", `Continue to Brightwater · east · ${eastOrigin} approval`);
      await tab.tap(specific);
      await tab.until(`location.origin === ${JSON.stringify(eastOrigin)} && !!document.querySelector("#cancel")`, "exact east inn consent");
      return { tab, opened };
    }
    let flow = await moveToConsent();
    await flow.tab.shot("04-consent-before-cancel");
    await flow.tab.tap(element("#cancel"));
    await flow.tab.until(`location.origin === ${JSON.stringify(origin)} && location.pathname === "/workspaces"`, "real decline returns to management");
    await flow.opened.cdp("Page.close");
    flow.opened.leave();
    assert.deepEqual((await inventory())[0].workspaces, westOnly);

    async function confirmConsent(flow, name, first = false) {
      await flow.tab.tap(element('#seatWay input'));
      const approvalKey = await flow.tab.run(`${element("#seatKey")}.value.length`);
      if (!approvalKey) {
        await flow.tab.type("#seatKey", memberKey);
        await flow.tab.tap(element("#name"));
      }
      await flow.tab.until(`!!${element('input[name="seatRoom"][value="stable"]:checked')}`, "selectable private room");
      if (await flow.tab.run(`${element('input[name="seatRoom"][value="side-room"]')}.checked`)) {
        await flow.tab.tap(element('input[name="seatRoom"][value="side-room"]'));
      }
      assert.equal(await flow.tab.run(`${element('input[name="seatRoom"][value="side-room"]')}.checked`), false);
      await flow.tab.type("#name", name);
      if (first) await flow.tab.shot("05-exact-room-consent");
      await flow.tab.tap(element("#approve"));
      await flow.tab.until(says("main", name), "inn approval callback displays the connected agent");
      if (first) await flow.tab.shot("06-approved-manager");
      await flow.opened.cdp("Page.close");
      flow.opened.leave();
    }
    await confirmConsent(await moveToConsent(), "rowan-east", true);
    const confirmed = (await inventory())[0];
    assert.equal(confirmed.installation, installation);
    const eastConfirmed = { id: "east", origin: eastOrigin, name: "Brightwater", nick: "rowan-east", status: "confirmed", rooms: ["stable"] };
    const sorted = (items) => [...items].sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(sorted(confirmed.workspaces), [eastConfirmed, ...westOnly]);
    assert.deepEqual(data(await tool("list_rooms", { workspace: "east" })).rooms.map(({ name }) => name), ["stable"]);
    assert.equal((await tool("read", { workspace: "east", room: "side-room" })).result.isError, true);
    await main("Page.bringToFront");
    await page.until(says(".home-agent-card", "Can reach #stable"), "Home refreshed its actual inventory");
    await page.shot("07-home-after-approval");

    phase = "partial inventory outage and recovery";
    setEastOutage(true);
    await main("Page.reload");
    const unknown = "Couldn’t verify access to Brightwater, brightwater-east.pony.test";
    const back = control("main a", "Back to #stable");
    await page.until(says(".home-agent-card", unknown), "card shows actual partial inventory outage");
    const card = await page.run('document.querySelector(".home-agent-card").innerText');
    assert.match(card, /brightwater-west\.pony\.test: approved/);
    assert.doesNotMatch(card, /brightwater-east\.pony\.test: approved|Can reach #stable|Not in |not among/);
    assert.equal(new URL(await page.run(`${back}.href`)).searchParams.has("brought"), false);
    const eastUnverified = { ...eastConfirmed, status: "unverified", rooms: null };
    assert.deepEqual(sorted((await inventory())[0].workspaces), [eastUnverified, ...westOnly]);
    await page.shot("07a-card-partial-outage");
    setEastOutage(false);
    await page.tap(control(".home-agent-card button", "Check again"));
    await page.until(says(".home-agent-card", "Can reach #stable"), "card recovers through Check again");
    await page.shot("07b-card-recovered");

    const sideTarget = await main("Target.createTarget", { url: eastOrigin + "/?room=side-room" });
    const side = await tabOpenedAt(chrome.port, (url) => url.startsWith(eastOrigin + "/"));
    try {
      const sidePage = driver(side.cdp);
      await sidePage.size();
      await sidePage.until(says("#roomTitle", "side-room"), "another room visited while Home is open");
      await sidePage.shot("07a-side-room");
    } finally {
      await main("Target.closeTarget", { targetId: sideTarget.targetId });
      side.leave();
    }
    const returnLink = new URL(await page.run(`${back}.href`));
    assert.equal(returnLink.origin, eastOrigin);
    assert.equal(returnLink.searchParams.get("room"), "stable");
    assert.equal(returnLink.searchParams.get("brought"), "1");
    phase = "return from My Agents to the original room";
    const readsBeforeReturn = browserReads.length;
    await page.tap(back);
    await page.until(says("#log", "the blue lantern is lit"), "return to the original room");
    await page.until(says("#agentInvite", "Your agent can join #stable"), "setup invitation replaced by the success notice");
    assert.equal(await page.run(`!!${cta}`), false);
    await page.shot("08-return-success");
    await page.tap(control("#agentInvite button", "Done"));
    await page.until(`!${element("#agentInvite")}.checkVisibility()`, "dismissed success notice");

    async function untilNetwork(predicate, reason, ms = 12000) {
      const end = Date.now() + ms;
      while (!predicate() && Date.now() < end) await new Promise((done) => setTimeout(done, 25));
      assert.ok(predicate(), reason);
    }
    async function observeLine(body) {
      await page.run(`(() => {
        window.fixtureRenderAt = null;
        const log = document.querySelector("#log");
        const observer = new MutationObserver(() => {
          if (!log.innerText.includes(${JSON.stringify(body)})) return;
          window.fixtureRenderAt = Date.now();
          observer.disconnect();
        });
        observer.observe(log, { subtree: true, childList: true, characterData: true });
        return true;
      })()`);
    }
    const mention = "@rowan-east can you confirm from the room?";
    phase = relay ? "actual room socket after the original-room return" : "participant mention through the waiting-read fixture";
    if (relay) await untilNetwork(() => activeRoomSocket && browserReads.slice(readsBeforeReturn).some(({ cursor }) => cursor !== null), phase);
    phase = "store participant mention";

    await page.type("#text", mention);
    const readsBeforeMention = browserReads.length;
    await page.tap(element("#send"));
    const posted = await east.call("GET", "/api/rooms/stable/messages", memberKey);
    let sequence = posted.data.messages.find(({ body }) => body === mention)?.seq;
    if (!sequence) {
      await page.until(`[...document.querySelectorAll("#log .msg:not(.pending)")].some(line => line.innerText.includes(${JSON.stringify(mention)}))`, "participant mention stored");
      sequence = (await east.call("GET", "/api/rooms/stable/messages", memberKey)).data.messages.find(({ body }) => body === mention)?.seq;
    }
    assert.ok(sequence);
    if (relay) {
      phase = "settle the compose-triggered read before measuring the live reply";
      await untilNetwork(() => browserReads.slice(readsBeforeMention).some(({ cursor }) => cursor !== null), phase);
    }
    const actor = data(await tool("hello", { workspace: "east" }));
    const reply = "Confirmed from the D-90 browser fixture.";
    const loadedAt = await page.run("performance.timeOrigin");
    await observeLine(reply);
    const liveReadsBeforeSend = browserReads.length;
    phase = relay ? "fixture MCP reply on an open Workerd room socket" : "fixture MCP reply via the waiting read";
    const sentAt = Date.now();
    const wrote = await tool("say", { workspace: "east", room: "stable", as: actor.as, body: reply, re: sequence });
    assert.equal(wrote.result.isError, undefined);
    await page.until(says("#log", reply), phase, relay ? 5000 : 155000);
    assert.equal(await page.run("performance.timeOrigin"), loadedAt);
    const sendToRenderMs = await page.run("window.fixtureRenderAt") - sentAt;
    let liveDelivery = null;
    if (relay) {
      assert.ok(roomFrames.has(reply), "Chrome received the exact fixture reply in a room socket frame");
      assert.equal(browserReads.length, liveReadsBeforeSend, "no waiting read delivered the live reply");
      assert.ok(sendToRenderMs >= 0 && sendToRenderMs <= 5000);
      liveDelivery = { sendToRenderMs, sendToFrameMs: roomFrames.get(reply) - sentAt, roomReadsBetweenSendAndRender: 0 };
    }
    await page.shot("09-visible-reply");
    phase = "persist the original socket reply after reopening";
    const openedBeforeReload = relay?.opened;
    const readsBeforeReload = browserReads.length;
    await page.go(eastOrigin + "/?room=stable");
    await page.until(`performance.timeOrigin !== ${loadedAt} && ${says("#log", reply)}`, "persistent reply after reopening room");
    await page.shot("10-reopened-room");
    const history = await east.call("GET", "/api/rooms/stable/messages", memberKey);
    const saved = history.data.messages.find(({ body }) => body === reply);
    assert.equal(saved.nick, "rowan-east");
    assert.equal(saved.re, sequence);
    assert.equal(await page.run(`!!${cta}`), false, "setup invitation stays dismissed after reopening");

    let fallbackDelivery = null;
    if (relay) {
      phase = "room socket reconnect after reload";
      await untilNetwork(() => activeRoomSocket && relay.opened > openedBeforeReload && browserReads.slice(readsBeforeReload).some(({ cursor }) => cursor !== null), phase);
      const fallbackReply = "The D-90 fixture replied while the socket was down.";
      const sameDocument = await page.run("performance.timeOrigin");
      await observeLine(fallbackReply);
      const readsBeforeDisconnect = browserReads.length;
      phase = "real socket disconnect and waiting-read fallback";
      relay.disconnect();
      await untilNetwork(() => !activeRoomSocket, "Chrome detected the disconnected socket");
      const fallbackSentAt = Date.now();
      const fallbackWrote = await tool("say", { workspace: "east", room: "stable", as: actor.as, body: fallbackReply, re: sequence });
      assert.equal(fallbackWrote.result.isError, undefined);
      await page.until(says("#status", "No live connection"), "waiting-read fallback notice");
      await page.until(says("#log", fallbackReply), "fallback read displays the new reply after socket loss", 155000);
      assert.equal(await page.run("performance.timeOrigin"), sameDocument);
      assert.ok(browserReads.slice(readsBeforeDisconnect).some(({ cursor, messages }) =>
        cursor !== null && messages.some(({ body }) => body === fallbackReply)), "the waiting-read response carried the exact fallback reply");
      assert.ok(relay.refused > 0);
      assert.equal(roomFrames.has(fallbackReply), false);
      const fallbackHistory = await east.call("GET", "/api/rooms/stable/messages", memberKey);
      const fallbackSaved = fallbackHistory.data.messages.find(({ body }) => body === fallbackReply);
      assert.equal(fallbackSaved.nick, "rowan-east");
      assert.equal(fallbackSaved.re, sequence);
      fallbackDelivery = {
        sendToRenderMs: await page.run("window.fixtureRenderAt") - fallbackSentAt,
        refusedStableUpgrades: relay.refused, successfulWaitingRead: true, storedSequence: fallbackSaved.seq,
      };
      await page.shot("10a-real-socket-loss-waiting-read");
    }


    phase = "guided setup, outage and disconnect readback";
    // The setup dialog needs a fresh management connection.
    await page.go(homeDestination);
    await page.tap(control("main button", "Connect an agent"));
    await page.tap(element('dialog button[aria-label="Codex"]'));
    await page.until(says("dialog", "Waiting for your agent to start sign-in"), "open guided setup");
    const { id: dialogInstallation, rpc: dialogRpc } = await startNewManagement();
    const dialogApprove = control("dialog a", "Let rowan-dialog into Brightwater");
    await page.until(`!!${dialogApprove}`, "managed dialog offers its own approval");
    assert.equal(new URL(await page.run(`${dialogApprove}.href`)).searchParams.get("installation"), dialogInstallation);
    setEastOutage(true);
    await confirmConsent(await moveToConsent(dialogApprove), "rowan-dialog-east");
    await main("Page.bringToFront");
    await page.until(says("dialog", unknown), "dialog shows actual inventory outage");
    const dialogBack = control("dialog a", "Back to #stable");
    assert.doesNotMatch(await page.run('document.querySelector("dialog").innerText'), /approved rowan-dialog|is not in|not among|Can reach/);
    const dialogOutageLink = new URL(await page.run(`${dialogBack}.href`));
    assert.equal(dialogOutageLink.origin, eastOrigin);
    assert.equal(dialogOutageLink.searchParams.get("room"), "stable");
    assert.equal(dialogOutageLink.searchParams.has("brought"), false);
    const dialogUnknown = { ...eastUnverified, nick: "rowan-dialog-east" };
    assert.deepEqual((await inventory()).find(({ installation }) => installation === dialogInstallation).workspaces, [dialogUnknown]);
    await page.shot("11-dialog-outage");
    setEastOutage(false);
    await page.tap(control("dialog button", "Try again"));
    await page.until(says("dialog", "with #stable among its rooms"), "dialog recovers through Try again");
    assert.equal(new URL(await page.run(`${dialogBack}.href`)).searchParams.get("brought"), "1");
    await page.shot("12-dialog-recovered");
    await page.tap(element('dialog button[aria-label="Close setup"]'));
    setEastOutage(true);
    await main("Page.reload");
    const cardFor = (name) => `[...document.querySelectorAll(".home-agent-card")].find(node => node.querySelector("h3")?.textContent === ${JSON.stringify(name)})`;
    const target = cardFor("rowan-dialog");
    const remaining = cardFor("rowan-codex");
    await page.until(`${target}?.innerText.includes(${JSON.stringify(unknown)})`, "disconnect target has unverified East access");
    await page.until(`${remaining}?.innerText.includes(${JSON.stringify(unknown)})`, "surviving agent has unverified East access");
    const button = `[...(${target}?.querySelectorAll("button") ?? [])].find(node => node.textContent.trim() === "Disconnect from Agent management")`;
    await page.shot("13-before-disconnect-during-outage");
    await page.tap(button);
    await page.until(`!${target} && !!${remaining}`, "disconnect removes exactly the selected installation");
    assert.deepEqual(disconnectStatuses, [204]);
    assert.equal((await dialogRpc("tools/list")).status, 401);
    const pending = await ownerReadback();
    assert.equal(pending.setup, null, "disconnected setup does not reappear");
    assert.deepEqual(pending.remoteRevocations, { pending: 1, failed: 0 });
    assert.deepEqual(pending.connections.map((connection) => connection.installation), [installation]);
    assert.deepEqual(sorted(pending.connections[0].workspaces), [eastUnverified, ...westOnly]);
    assert.equal(new URL(await page.run(`${back}.href`)).searchParams.has("brought"), false);
    await page.shot("14-disconnected-during-outage");

    setEastOutage(false);
    await page.tap(control(".home-agent-card button", "Check again"));
    await page.until(says(".home-agent-card", "Can reach #stable"), "surviving installation recovers after disconnect");
    const recovered = await ownerReadback();
    assert.deepEqual(recovered.connections.map((connection) => connection.installation), [installation]);
    assert.deepEqual(sorted(recovered.connections[0].workspaces), [eastConfirmed, ...westOnly]);
    assert.deepEqual(recovered.remoteRevocations, { pending: 1, failed: 0 });
    assert.equal((await dialogRpc("tools/list")).status, 401);
    assert.equal(new URL(await page.run(`${back}.href`)).searchParams.get("brought"), "1");
    await page.shot("15-survivor-readback-after-recovery");
    const report = {
      width, compactBarLayout, fixtureOptIn: { ordinaryDoorClean: true, fixtureHomeLogoLoaded: true }, roomCtaWorkspaceId: null, resolvedWorkspace: "east", managerInstallation: installation,
      browserHomeRedirect: redirects, canceledWithoutGrant: true,
      managerSelectedWorkspaceExplicitly: "east", confirmed,
      returnSuccessMarker: returnLink.searchParams.has("brought"), invitationRemained: false,
      workspaceOutage: { card: eastUnverified, unaffectedWorkspace: westOnly[0], dialog: dialogUnknown, bothRecovered: true },
      disconnectDuringOutage: { status: disconnectStatuses[0], disconnectedInstallation: dialogInstallation,
        oldMcpStatus: 401, remaining: recovered.connections[0], remoteCleanup: recovered.remoteRevocations },
      replySource: "fixture-mcp-say", liveDelivery, fallbackDelivery, replyWithoutReload: true, replyPersistedAfterReopen: true, reply: { seq: saved.seq, re: saved.re, nick: saved.nick, body: saved.body },
    };
    writeFileSync(join(out, "integration.json"), JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    writeFileSync(join(out, "first-failure.json"), JSON.stringify({ width, phase }, null, 2) + "\n");
    throw error;
  } finally {
    relay?.close();
    await chrome?.close();
    server.closeAllConnections();
    server.close();
    rmSync(temp, { recursive: true, force: true });
  }
}
