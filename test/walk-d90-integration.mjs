import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import connector from "../connector/src/index.ts";
import { openChrome, tabOpenedAt } from "./browser.mjs";
import { worker } from "./inn.mjs";

const element = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const says = (selector, text) => `${element(selector)}?.innerText.includes(${JSON.stringify(text)})`;
const control = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.textContent.trim() === ${JSON.stringify(label)})`;

export async function walkD90Integration({ edge, origin, east, eastOrigin, west, westOrigin, session, installation, memberKey, tool, data, inventory }) {
  const width = Number(process.env.D90_WIDTH);
  assert.ok([390, 1280].includes(width));
  const out = process.env.D90_EVIDENCE;
  mkdirSync(out, { recursive: true });
  const temp = mkdtempSync(join(tmpdir(), "d90-browser-"));
  const keyFile = join(temp, "test.pem");
  const certFile = join(temp, "test.crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile,
    "-days", "1", "-subj", "/CN=pony.test", "-addext", "subjectAltName=DNS:*.pony.test"], { stdio: "ignore" });
  const routes = new Map([
    [new URL(origin).host, (request) => connector.fetch(request, edge)],
    [new URL(eastOrigin).host, (request) => worker.fetch(request, east.env)],
    [new URL(westOrigin).host, (request) => worker.fetch(request, west.env)],
  ]);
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
      sent.writeHead(answer.status, Object.fromEntries(answer.headers));
      sent.end(Buffer.from(await answer.arrayBuffer()));
    } catch {
      sent.writeHead(500).end();
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;
  const redirects = [];
  let chrome;
  try {
    chrome = await openChrome((message, tell) => {
      if (message.method !== "Fetch.requestPaused") return;
      const { request, requestId } = message.params;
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
      const size = () => cdp("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 800, mobile: width === 390, deviceScaleFactor: 1 });
      const go = (url) => cdp("Page.navigate", { url });
      return { run, until, tap, type, shot, size, go };
    }
    const page = driver(main);
    await page.size();
    await page.go(eastOrigin + "/?agentInvite=bar&room=stable");
    await page.tap(element("#useKey"));
    await page.type("#innAddress", eastOrigin);
    await page.type("#key", memberKey);
    await page.tap(element("#enter"));
    await page.until(says("#log", "the blue lantern is lit"), "seeded room and member");
    await page.shot("01-original-room");
    const cta = control("#agentInvite a", "Set up in My Agents");
    const invitation = new URL(await page.run(`${cta}.href`));
    assert.equal(invitation.searchParams.get("room"), "stable");
    assert.equal(invitation.searchParams.get("bring_id"), null, "characterize the first missing contract field");
    await page.tap(cta);
    await page.until(says("main", "Bring an agent to"), "room CTA opens fixture Home");
    await page.until(says(".home-agent-card", "rowan-codex"), "existing management agent card");
    await page.shot("02-my-agents");
    const approveAgent = control("main a", "Let rowan-codex into Brightwater");
    const linkToManage = await page.run(`${approveAgent}?.href`);
    const manager = new URL(linkToManage);
    assert.equal(manager.searchParams.get("installation"), installation);
    assert.equal(manager.searchParams.get("workspace"), null);
    assert.deepEqual((await inventory())[0].workspaces, []);

    async function moveToConsent() {
      await page.tap(approveAgent);
      const opened = await tabOpenedAt(chrome.port, (url) => url.startsWith(origin + "/workspaces?"));
      const tab = driver(opened.cdp);
      await tab.size();
      await tab.until(says("main", "Manage workspaces"), "existing workspace manager");
      await tab.shot("03-workspace-manager");
      const specific = control("main button", `Approve Brightwater · east · ${eastOrigin}`);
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
    assert.deepEqual((await inventory())[0].workspaces, []);

    flow = await moveToConsent();
    await flow.tab.tap(element('#seatWay input'));
    const approvalKey = await flow.tab.run(`${element("#seatKey")}.value.length`);
    if (!approvalKey) {
      await flow.tab.type("#seatKey", memberKey);
      await flow.tab.tap(element("#name"));
    }
    await flow.tab.until(`!!${element('input[name="seatRoom"][value="stable"]:checked')}`, "selectable private room");
    await flow.tab.tap(element('input[name="seatRoom"][value="side-room"]'));
    assert.equal(await flow.tab.run(`${element('input[name="seatRoom"][value="side-room"]')}.checked`), false);
    await flow.tab.type("#name", "rowan-east");
    await flow.tab.shot("05-exact-room-consent");
    await flow.tab.tap(element("#approve"));
    await flow.tab.until(says("main", "rowan-east"), "inn approval callback displays the connected agent");
    await flow.tab.shot("06-approved-manager");
    await flow.opened.cdp("Page.close");
    flow.opened.leave();
    const confirmed = (await inventory())[0];
    assert.equal(confirmed.installation, installation);
    assert.deepEqual(confirmed.workspaces, [{
      id: "east", origin: eastOrigin, name: "Brightwater", nick: "rowan-east", rooms: ["stable"],
    }]);
    const homeRooms = await tool("list_rooms", { workspace: "east" });
    assert.deepEqual(data(homeRooms).rooms.map(({ name }) => name), ["stable"]);
    assert.equal((await tool("read", { workspace: "west", room: "stable" })).result.isError, true);
    await main("Page.bringToFront");
    await page.until(says(".home-agent-card", "Rooms: #stable"), "Home refreshed its actual inventory");
    await page.shot("07-home-after-approval");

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
    const back = control("main a", "Back to #stable");
    const returnLink = new URL(await page.run(`${back}.href`));
    assert.equal(returnLink.searchParams.get("brought"), null, "missing destination ID prevents Home confirming the return");
    await page.tap(back);
    await page.until(says("#log", "the blue lantern is lit"), "return to the original room");
    await page.until(says("#agentInvite", "Bring your agent to the conversation"), "setup invitation remains after approved return");
    await page.shot("08-return-invitation-still-present");

    const mention = "@rowan-east can you confirm from the room?";
    await page.type("#text", mention);
    await page.tap(element("#send"));
    const posted = await east.call("GET", "/api/rooms/stable/messages", memberKey);
    let sequence = posted.data.messages.find(({ body }) => body === mention)?.seq;
    if (!sequence) {
      await page.until(`[...document.querySelectorAll("#log .msg:not(.pending)")].some(line => line.innerText.includes(${JSON.stringify(mention)}))`, "participant mention stored");
      sequence = (await east.call("GET", "/api/rooms/stable/messages", memberKey)).data.messages.find(({ body }) => body === mention)?.seq;
    }
    assert.ok(sequence);
    const actor = data(await tool("hello", { workspace: "east" }));
    const reply = "Confirmed from the D-90 browser fixture.";
    const wrote = await tool("say", { workspace: "east", room: "stable", as: actor.as, body: reply, re: sequence });
    assert.equal(wrote.result.isError, undefined);
    const loadedAt = await page.run("performance.timeOrigin");
    await page.until(says("#log", reply), "real room catch-up displays a fixture agent reply without a reload", 155000);
    assert.equal(await page.run("performance.timeOrigin"), loadedAt);
    await page.shot("09-visible-reply");
    await page.go(eastOrigin + "/?room=stable");
    await page.until(`performance.timeOrigin !== ${loadedAt} && ${says("#log", reply)}`, "persistent reply after reopening room");
    await page.shot("10-reopened-room");
    const history = await east.call("GET", "/api/rooms/stable/messages", memberKey);
    const saved = history.data.messages.find(({ body }) => body === reply);
    assert.equal(saved.nick, "rowan-east");
    assert.equal(saved.re, sequence);
    const report = {
      width, firstIncompatibleHandoff: "The actual room CTA sends no bring_id.",
      browserHomeRedirect: redirects, canceledWithoutGrant: true,
      managerSelectedWorkspaceExplicitly: "east", confirmed,
      returnSuccessMarker: returnLink.searchParams.has("brought"), invitationRemained: true,
      replyWithoutReload: true, replyPersistedAfterReopen: true, reply: { seq: saved.seq, re: saved.re, nick: saved.nick, body: saved.body },
    };
    writeFileSync(join(out, "integration.json"), JSON.stringify(report, null, 2) + "\n");
  } finally {
    await chrome?.close();
    server.closeAllConnections();
    server.close();
    rmSync(temp, { recursive: true, force: true });
  }
}
