import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";
import { HomeAccountDirectory, HomeBrowserService } from "../home/worker.ts";
import { WorkspaceHomeInvites } from "../src/index.ts";
import { inspectD90 } from "./walk-d90-independent.mjs";
import { openChrome, tabOpenedAt } from "./browser.mjs";
import { assetsFrom, makeEnv, namespace, OWNER, serverOn, worker } from "./inn.mjs";

const at = (path) => fileURLToPath(new URL("../" + path, import.meta.url));
const out = resolve(process.argv[2] || "walk-invite-out");
const independent = process.argv.find((arg) => ["--independent-baseline", "--independent-proposal"].includes(arg));
const reviewWalk = process.argv.includes("--d90") || !!independent;
const folder = mkdtempSync(join(tmpdir(), "pony-invite-"));
const keyFile = join(folder, "key.pem");
const certFile = join(folder, "cert.pem");
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1",
  "-subj", "/CN=pony.test", "-addext", "subjectAltName=DNS:*.pony.test"], { stdio: "ignore" });
const tls = { key: readFileSync(keyFile), cert: readFileSync(certFile) };

const asked = [];
const letters = [];
let network = "203.0.113.30";

async function listenWith(answer, onUpgrade) {
  const server = createServer(tls, async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const headers = new Headers(request.headers);
      headers.set("cf-connecting-ip", network);
      const result = await answer(request.url, { method: request.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch {
      response.writeHead(500);
      response.end();
    }
  });
  server.on("upgrade", (request, socket) => {
    onUpgrade(request.url);
    socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return server;
}

let answerAccount = () => new Response(null, { status: 503 });
let answerInn = () => new Response(null, { status: 503 });
let failWorkspaceRemoval = false;
let workspaceListGate;
const accountServer = await listenWith(async (path, how) => {
  asked.push(path);
  if (path === "/api/home/account/workspaces/remove" && how.method === "POST" && failWorkspaceRemoval) {
    return Response.json({ reason: "unreached" }, { status: 503 });
  }
  if (path === "/api/home/account/workspaces" && how.method === "GET" && workspaceListGate) {
    if (await workspaceListGate) return new Response(null, { status: 503 });
  }
  return answerAccount(path, how);
}, (path) => asked.push(path + " (upgrade)"));
const innServer = await listenWith((path, how) => answerInn(path, how), () => {});
const accountOrigin = "https://app.pony.test:" + accountServer.address().port;
const innOrigin = "https://taproom.pony.test:" + innServer.address().port;

const team = makeEnv({ ROOM_INVITES: "true", SOCKETS: "false", INN_NAME: "The Taproom", HOME_INVITE_ORIGIN: accountOrigin, ASSETS: assetsFrom(at("site")) });
const keeper = serverOn(team);
if (reviewWalk) {
  team.OAUTH = "true";
  assert.equal((await keeper("POST", "/api/rooms", OWNER, { name: "review" })).status, 201);
  assert.equal((await keeper("POST", "/api/rooms", OWNER, { name: "side-room" })).status, 201);
  const host = (await keeper("POST", "/api/hello", OWNER, { name: "fixture-host" })).data;
  assert.equal((await keeper("POST", "/api/rooms/review/messages", OWNER, {
    as: host.as, body: "D-90 fixture history: the blue lantern is lit.",
  })).status, 201);
}
answerInn = (path, how) => worker.fetch(new Request(innOrigin + path, how), team);

const home = makeEnv({
  HOME_ENABLED: "false", HOME_SIGNUP_ONLY: "true", HOME_WORKSPACE_LINK: "true", HOME_STORAGE: "true", HOME_ORIGIN: accountOrigin,
  HOME_ACCOUNT_KEY: "41".repeat(32), OWNER_TOKEN: undefined,
  HOME_EMAIL: { async send(letter) { letters.push(letter); return { messageId: "fixture" }; } },
  HOME_MAIL_FROM: "codes@example.test", HOME_MAIL_REPLY_TO: "help@example.test",
});
home.HOME_ACCOUNTS = namespace(HomeAccountDirectory, home);
const edge = {
  CONNECTOR_ORIGIN: accountOrigin, HOME_ENABLED: "false", HOME_SIGNUP_ONLY: "true", HOME_PLUGIN_CONNECT: "true", HOME_WORKSPACE_LINK: "true",
  HOME_BROWSER: new HomeBrowserService({}, home), HOME_ASSETS: assetsFrom(at("connector/site")),
  CONNECTOR_WORKSPACES: { taproom: { name: "The Taproom", origin: innOrigin, binding: "INN_TAPROOM", home_invite_binding: "INN_TAPROOM_HOME" } },
  INN_TAPROOM: { fetch() { throw new Error("The account never calls the workspace over HTTP here."); } },
  INN_TAPROOM_HOME: new WorkspaceHomeInvites({}, team),
};
edge.DIRECTORY = namespace(ConnectorDirectory, edge);
answerAccount = (path, how) => connector.fetch(new Request(accountOrigin + path, how), edge);

const redirected = [];
const { cdp, close, port } = await openChrome((event, tell) => {
  if (event.method !== "Fetch.requestPaused") return;
  const { requestId, request } = event.params;
  const url = new URL(request.url);
  redirected.push(url.pathname);
  tell("Fetch.fulfillRequest", {
    requestId, responseCode: 302,
    responseHeaders: [{ name: "Location", value: accountOrigin + url.pathname + url.search }],
  });
}, ["--ignore-certificate-errors", "--host-resolver-rules=MAP *.pony.test 127.0.0.1, MAP app.prancingpony.chat ~NOTFOUND"]);
if (independent) await cdp("Fetch.enable", { patterns: [{ urlPattern: "https://app.prancingpony.chat/home*", resourceType: "Document" }] });
let failed = null;
try {
  mkdirSync(out, { recursive: true });
  const driver = (talk, suffix) => {
    const run = async (expression, userGesture = false) => {
      const reply = await talk("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture });
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
      return reply.result.value;
    };
    const until = async (expression, what) => {
      for (let tries = 0; tries < 200; tries++) {
        if (await run(expression).catch(() => false)) return;
        await new Promise((done) => setTimeout(done, 50));
      }
      throw new Error("The walk did not reach: " + what + ". The page shows: " + await run('document.body?.innerText.slice(0, 400) || ""').catch(() => "nothing"));
    };
    const control = (words) => `[...document.querySelectorAll("button, a")].find((one) => one.textContent.trim() === ${JSON.stringify(words)})`;
    const tap = async (selector) => {
      await talk("Page.bringToFront");
      const hit = `(() => {
        const element = ${selector};
        if (!element || element.disabled || !element.getClientRects().length) return null;
        element.scrollIntoView({ block: "nearest" });
        const box = element.getBoundingClientRect();
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        return element.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
      })()`;
      await until(hit, "an actionable control: " + selector);
      const point = await run(hit);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await talk("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
      }
    };
    const press = (words) => run(`${control(words)}.click()`);
    const enter = async (words) => {
      await run(`${control(words)}.focus()`);
      for (const type of ["keyDown", "keyUp"]) {
        await talk("Input.dispatchKeyEvent", {
          type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
          ...(type === "keyDown" ? { text: "\r", unmodifiedText: "\r" } : {}),
        });
      }
    };
    const type = async (selector, text) => {
      await run(`document.querySelector(${JSON.stringify(selector)}).focus()`);
      await talk("Input.insertText", { text });
    };
    const shot = async (name) => {
      await talk("Page.bringToFront");
      await run("document.fonts.ready.then(() => true)");
      if (reviewWalk) await run(`Promise.allSettled(document.getAnimations()
        .filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime))
        .map(animation => animation.finished)).then(() => true)`);
      const { data } = await talk("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(out, name + suffix + ".png"), Buffer.from(data, "base64"));
    };
    const size = (width, height, mobile) => talk("Emulation.setDeviceMetricsOverride", { width, height, mobile, deviceScaleFactor: 1 });
    const fits = async (what) => assert.equal(await run("document.documentElement.scrollWidth <= innerWidth"), true, what + " fits the width");
    return { run, until, tap, control, press, enter, type, shot, size, fits, go: (url) => talk("Page.navigate", { url }) };
  };
  const mainText = 'document.querySelector("main").innerText';
  const shows = (words) => `${mainText}.includes(${JSON.stringify(words)})`;

  const requestedWidth = Number(process.env.D90_WIDTH);
  const widths = independent ? [[1280, 800, false], [390, 844, true], [360, 640, true]]
    .filter(([width]) => width === requestedWidth) : [[1280, 800, false], [390, 844, true]];
  assert.ok(widths.length, "independent run needs a supported D90_WIDTH");
  const removalCases = reviewWalk ? ["regular"] : ["regular", "anyway", "gone"];
  for (const [index, { removal, width, height, mobile }] of removalCases.flatMap((removal) =>
    widths.map(([width, height, mobile]) => ({ removal, width, height, mobile }))).entries()) {
    network = "203.0.113." + (30 + index);
    const suffix = removal === "regular" ? "" : "-" + removal;
    const inn = driver(cdp, suffix);
    const name = "walker-" + width + suffix;
    const handle = "walker" + width + suffix;
    const address = name + "@example.test";
    for (const origin of [innOrigin, accountOrigin]) await cdp("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
    await cdp("Network.clearBrowserCookies");
    await inn.size(width, height, mobile);
    const made = await keeper("POST", "/api/invites", OWNER, { uses: 1 });
    assert.equal(made.status, 201);

    await inn.go(innOrigin + "/join/" + made.data.code);
    await inn.until('document.querySelector("#comeIn")?.offsetParent != null && !document.querySelector("#comeIn").disabled', "the invitation");
    await inn.type("#splashName", name);
    await inn.shot(`invite-1-invitation-${width}`);
    await inn.press("Come in");
    await inn.until('document.querySelector("#homeInvite")?.hidden === false', "the workspace, with the way on to an account");
    assert.equal(await inn.run('document.querySelector("#openInviteHome").textContent'), "Continue to The Prancing Pony");
    assert.equal(await inn.run('document.querySelector("#homeInviteWhat").textContent'), "Adds this workspace to your Prancing Pony account. Opens in a new tab.");
    await inn.fits("the workspace after joining");
    await inn.shot(`invite-2-joined-${width}`);

    await inn.run("window.realOpen = window.open; window.open = () => null; true");
    await inn.run('document.querySelector("#openInviteHome").click()', true);
    await inn.until('document.body.innerText.includes("Allow the new tab to open, or stay in this workspace.")', "the words for a blocked tab");
    await inn.shot(`invite-3-tab-blocked-${width}`);
    await inn.run("window.open = window.realOpen; true");

    await inn.run('document.querySelector("#openInviteHome").click()', true);
    const opened = await tabOpenedAt(port, (url) => url.startsWith(accountOrigin + "/home"));
    const tab = driver(opened.cdp, suffix);
    try {
      await tab.size(width, height, mobile);
      await tab.until('!!document.querySelector("#home-sign-in-email")', "sign-up in the new tab");
      assert.equal(await tab.run("location.href"), accountOrigin + "/home?workspace=" + encodeURIComponent(innOrigin));

      const signIn = async (email) => {
        await tab.type("#home-sign-in-email", email);
        await tab.press("Email me a code");
        await tab.until('!!document.querySelector("#home-sign-in-code")', "the code screen");
        await tab.type("#home-sign-in-code", /\b\d{6}\b/.exec(letters.findLast(({ to }) => to === email).text)[0]);
        await tab.press("Continue");
      };
      const profile = async (username) => {
        await tab.until('document.querySelector("h1")?.textContent === "Your profile"', "the profile step");
        await tab.type("#pony-profile-handle", username);
        await tab.press("Save profile");
      };
      const signOut = async () => {
        await tab.press("Sign out");
        await tab.until('!!document.querySelector("#home-sign-in-email")', "the signed-out page");
      };

      await signIn(address);
      await profile(handle);
      const question = 'document.querySelector(".account-workspace-ask h2")?.textContent === "Add The Taproom to your account?"';
      await tab.until(question, "the question that names the workspace");
      await tab.until('document.activeElement === document.querySelector(".account-workspace-ask h2")', "the cursor on the question");
      assert.equal(await tab.run('document.querySelector(".account-workspace-ask p").textContent'),
        `You are ${name} in The Taproom. It will be listed on this account, @${handle}.`);
      assert.deepEqual(await tab.run('[...document.querySelectorAll(".account-workspace-ask button")].map((button) => button.textContent)'),
        ["Add The Taproom to my account", "Don’t add it"]);
      assert.deepEqual(await tab.run('fetch("/api/home/account/workspaces").then((answer) => answer.json())'), { workspaces: [] });
      assert.equal(await tab.run('document.querySelector("#inns [aria-current]")?.getAttribute("aria-label")'), "Home");
      await tab.fits("the question");
      await tab.shot(`invite-4-question-${width}`);

      await tab.press("Add The Taproom to my account");
      const kept = shows(`You joined The Taproom as ${name}.`);
      await tab.until(kept, "the workspace listed on the account");
      assert.equal(await tab.run('document.querySelector(".account-workspaces a").textContent'), "Open The Taproom");
      assert.equal(await tab.run('document.querySelector(".account-workspaces a").href'), innOrigin + "/");
      assert.equal(await tab.run(shows("The Taproom is on your account.")), true);
      assert.equal(await tab.run("location.search"), "");
      assert.equal(await tab.run('!!document.querySelector(".account-workspace-ask")'), false);
      assert.doesNotMatch(await tab.run(mainText), /\bHome\b|soon|we’ll email/i);
      await tab.fits("the kept workspace");
      await tab.shot(`invite-5-kept-${width}`);

      if (independent) {
        await inspectD90({ inn, innOrigin, accountOrigin, width, mobile, port, driver, redirected, out, proposal: independent === "--independent-proposal" });
        continue;
      }
      if (reviewWalk) {
        const report = {};
        const byId = (id) => `document.getElementById(${JSON.stringify(id)})`;
        const visible = (id) => `!!${byId(id)}?.getClientRects().length`;
        const roomTitle = (room) => `document.querySelector("#roomTitle")?.textContent.toLowerCase().includes(${JSON.stringify(room)})`;
        const historyShows = (line) => `document.querySelector("#log")?.innerText.includes(${JSON.stringify(line)})`;
        const roomRow = (room) => `[...document.querySelectorAll("#roomList .row")].find(row => row.querySelector(".name")?.textContent === ${JSON.stringify(room)})`;
        await inn.go(innOrigin + "/?room=review");
        await inn.until(`${roomTitle("review")} && ${historyShows("the blue lantern is lit")}`, "the seeded review room");
        await inn.fits("the seeded review room");
        const controls = `[...document.querySelectorAll("#inns button, #inns a, main button, main a")]
          .filter(node => node.getClientRects().length && !node.disabled)
          .map(node => node.getAttribute("aria-label") || node.title || node.textContent.trim()).filter(Boolean)`;
        await inn.shot(`d90-1-room-${width}`);
        report.roomControls = await inn.run(controls);
        report.homeRail = await inn.run('[...document.querySelectorAll("#inns button, #inns a")].some(node => (node.getAttribute("aria-label") || node.textContent.trim()) === "Home")');
        report.roomSetupPrompt = await inn.run('document.querySelector("main").innerText.includes("Bring your agent to the conversation")');
        assert.equal(report.homeRail, false, "baseline has no room-to-Home rail entry");
        assert.equal(report.roomSetupPrompt, false, "baseline has no room setup prompt");
        assert.equal(await inn.run(visible("openInviteHome")), false, "invite-only handoff is gone on an ordinary room visit");
        report.firstMissing = "Home in the room rail (D-90 step 1); room CTA also absent (step 2)";
        const line = `Synthetic participant message at ${width}px.`;
        await inn.type("#text", line);
        await inn.tap(byId("send"));
        await inn.until(`[...document.querySelectorAll("#log .msg:not(.pending) .body")].some(body => body.textContent === ${JSON.stringify(line)})`, "the participant’s stored line");

        if (mobile) {
          await inn.tap(byId("roomsBtn"));
          await inn.shot(`d90-1a-open-rail-${width}`);
        }
        await inn.tap(byId("youBtn"));
        await inn.tap(byId("settingsBtn"));
        await inn.tap(byId("connectAgentBtn"));
        await inn.until('document.querySelector("#sheet").innerText.includes("Copy MCP address")', "existing workspace MCP setup");
        report.workspaceSetup = await inn.run('document.querySelector("#sheet").innerText');
        await inn.shot(`d90-2-workspace-setup-${width}`);
        await inn.tap(inn.control("Done"));
        await inn.tap(byId("settingsBack"));
        if (mobile && !await inn.run('document.querySelector("#rooms").classList.contains("open")')) await inn.tap(byId("roomsBtn"));
        await inn.tap(roomRow("side-room"));
        await inn.until(roomTitle("side-room"), "another last-visited room");
        await inn.go("about:blank");
        await inn.until('location.href === "about:blank"', "the workspace tab set aside");

        // Home was opened by the real invitation handoff above. It remains a separate tab.
        await tab.shot(`d90-3-linked-home-${width}`);
        report.homeSections = await tab.run('[...document.querySelectorAll("#rooms button")].map(button => button.textContent.trim()).filter(Boolean)');
        if (mobile) await tab.tap(byId("roomsBtn"));
        await tab.tap(tab.control("Friends"));
        await tab.until(shows("Friends aren’t available yet."), "Home Friends section");
        if (mobile) await tab.tap(byId("roomsBtn"));
        await tab.tap(tab.control("My Agents"));
        await tab.until(shows("Connect your first agent"), "My Agents after clicking through Home");
        const openPicker = async () => {
          await tab.tap(tab.control("Connect an agent"));
          await tab.until('!!document.querySelector("dialog[open]") && document.querySelector("dialog[open]").innerText.includes("Codex")', "the existing runtime picker");
        };
        await openPicker();
        report.picker = await tab.run('document.querySelector("dialog[open]").innerText');
        await tab.shot(`d90-4-picker-${width}`);
        const chooseCodex = async () => {
          await tab.tap('document.querySelector(`dialog[open] button[aria-label="Codex"]`)');
          await tab.until('document.querySelector("dialog[open] [aria-current=step]")?.textContent === "Configure"', "Codex configuration");
        };
        await chooseCodex();
        report.codexSetup = await tab.run('document.querySelector("dialog[open]").innerText');
        await tab.shot(`d90-5-codex-setup-${width}`);
        const closeSetup = async () => {
          await tab.tap('document.querySelector(`dialog[open] button[aria-label="Close setup"]`)');
          await tab.until('!document.querySelector("dialog[open]")', "closed setup");
        };
        await closeSetup();
        await openPicker();
        await chooseCodex();
        await closeSetup();
        report.afterCancelAndRetry = await tab.run(`fetch("/workspaces/agents", { headers: { Accept: "application/json" } })
          .then(async response => {
            const { connections, setup } = await response.json();
            return { status: response.status, connections: connections.length, pendingSetup: !!setup };
          })`);
        assert.deepEqual(report.afterCancelAndRetry, { status: 200, connections: 0, pendingSetup: false });

        await tab.tap(tab.control("Open The Taproom"));
        const returned = await tabOpenedAt(port, (url) => url === innOrigin + "/");
        const reopened = driver(returned.cdp, suffix);
        try {
          await reopened.size(width, height, mobile);
          await reopened.until(roomTitle("side-room"), "the Home link opening the last-visited room");
          await reopened.shot(`d90-6-return-side-room-${width}`);
          if (mobile && !await reopened.run('document.querySelector("#rooms").classList.contains("open")')) await reopened.tap(byId("roomsBtn"));
          await reopened.tap(roomRow("review"));
          await reopened.until(`${roomTitle("review")} && ${historyShows(line)}`, "explicitly reopening the seeded room and finding the participant line");
          await reopened.shot(`d90-7-review-reopened-${width}`);
        } finally {
          await returned.cdp("Page.close").catch(() => {});
          returned.leave();
        }
        report.return = "Open The Taproom opened the workspace root at the last-visited side-room. Review reopened manually with the participant line intact.";
        writeFileSync(join(out, `d90-${width}.json`), JSON.stringify(report, null, 2) + "\n");
        console.log(`ok D-90 ${width}px: ${report.firstMissing}; ${report.return}`);
        continue;
      }

      if (removal !== "regular") {
        const anyway = removal === "anyway";
        const workspaceInvites = edge.INN_TAPROOM_HOME;
        const unlinkAccount = workspaceInvites.unlinkAccount;
        const refresh = Promise.withResolvers();
        const notice = anyway
          ? "The Taproom is off your account. The workspace is told as soon as it can be reached."
          : "The Taproom is no longer available here, so it has been removed from your account.";
        const workspaceList = 'fetch("/api/home/account/workspaces").then((answer) => answer.json())';
        const workspaceControls = '!!document.querySelector(".account-workspaces li, .account-workspaces button, .account-workspaces a, .account-workspaces h2")';
        const atNotice = `document.activeElement === document.querySelector(".account-workspaces [role=status]") && document.activeElement.textContent === ${JSON.stringify(notice)}`;

        await tab.enter("Remove from my account");
        await tab.until('document.activeElement?.textContent === "Remove The Taproom from your account? You stay a member there. Adding it back needs a new invitation."',
          "keyboard focus on the removal question and its membership terms");
        try {
          if (anyway) {
            workspaceInvites.unlinkAccount = async () => { throw new Error("the fixture workspace did not answer"); };
          } else {
            team.HOME_INVITE_ORIGIN = "https://other.pony.test";
          }

          if (!anyway) workspaceListGate = refresh.promise;
          await tab.enter("Remove The Taproom");
          if (anyway) {
            await tab.until(shows("We couldn’t reach The Taproom, so it is still on your account."), "the unreachable workspace");
            assert.equal(await tab.run(kept), true, "the declined removal leaves the row");
            assert.equal(await tab.run(shows("Removing it anyway takes it off your account now. The workspace is told as soon as it can be reached.")), true);
            await tab.fits("the unreachable workspace");
            await tab.shot(`invite-6-unreachable-${width}`);
            workspaceListGate = refresh.promise;
            await tab.enter("Remove from my account anyway");
          }

          await tab.until(shows(notice), `the ${removal} removal confirmation`);
          assert.equal(await tab.run(kept), false, "the joined row is gone as soon as success appears");
          assert.equal(await tab.run(workspaceControls), false, "no workspace controls or heading remain");
          assert.equal(await tab.run('!!document.querySelector(".account-workspaces [role=alert]")'), false);
          await tab.until(atNotice, "keyboard focus on the exact success notice");
          await tab.fits("the removal confirmation");
          await tab.shot(`invite-7-confirmed-${width}`);

          assert.equal(edge.DIRECTORY.get("directory").pendingUnlinks([innOrigin]).some(({ holder }) => holder === name), true,
            "the connector still owes the workspace a notification");
          assert.equal(team.DIRECTORY.get("directory").keyIsAlive(name), true, "account removal leaves the workspace seat alive");

          workspaceListGate = undefined;
          refresh.resolve(false);
          await tab.go(accountOrigin + "/home");
          await tab.until(`${shows("Connect your first agent")} && !(${shows(notice)})`, "a fresh Home page after removal");
          assert.deepEqual(await tab.run(workspaceList), { workspaces: [] }, "the account link stays gone after reload");
          assert.equal(await tab.run(workspaceControls), false, "reload does not restore the workspace controls");
          assert.equal(await tab.run(kept), false);
          await tab.shot(`invite-8-reloaded-${width}`);
          console.log(`ok ${width}×${height} ${removal} removal: exact copy, keyboard focus, no stale controls, persisted removal, queued notification and retained membership`);
        } finally {
          workspaceListGate = undefined;
          refresh.resolve(false);
          workspaceInvites.unlinkAccount = unlinkAccount;
          team.HOME_INVITE_ORIGIN = accountOrigin;
        }
        continue;
      }

      await signOut();
      await signIn("second-" + width + "@example.test");
      await profile("second" + width);
      await tab.until(shows("Connect your first agent"), "the second account");
      assert.equal(await tab.run('!!document.querySelector(".account-workspaces")'), false, "another account sees nothing of the first");
      await tab.go(accountOrigin + "/home?workspace=" + encodeURIComponent(innOrigin));
      const refused = shows("That tab already added the workspace to another account, so it can’t be added to this one. Sign in to that account to see it.");
      await tab.until(refused, "the refusal of a second account");
      assert.equal(await tab.run(`!!${'[...document.querySelectorAll("button")].find((one) => one.textContent === "Check again")'}`), false);
      assert.equal(await tab.run('!!document.querySelector(".account-workspace-ask h2")'), false);
      await tab.fits("the refusal");
      await tab.shot(`invite-6-second-account-refused-${width}`);
      await tab.press("Close this message");
      await tab.until(`!(${refused}) && location.search === ""`, "the page without the refusal");

      await signOut();
      await signIn(address);
      await tab.until(kept, "the workspace still listed after signing out and in");
      await tab.shot(`invite-7-after-signing-in-again-${width}`);
      await tab.press("Remove from my account");
      await tab.until(shows("Remove The Taproom from your account? You stay a member there. Adding it back needs a new invitation."), "what removing does");
      await tab.until('document.activeElement?.textContent.startsWith("Remove The Taproom from your account?")', "the cursor on the removal question");
      await tab.fits("the removal question");
      await tab.shot(`invite-8-remove-question-${width}`);
      const removed = shows("The Taproom is off your account.");
      failWorkspaceRemoval = true;
      try {
        await tab.press("Remove The Taproom");
        await tab.until(shows("We couldn’t reach The Taproom, so it is still on your account."), "a failed removal");
        assert.equal(await tab.run(kept), true, "a failed removal keeps the joined row");
        assert.equal(await tab.run(removed), false);
        assert.equal(await tab.run('[...document.querySelectorAll("button")].some((button) => button.textContent === "Remove from my account anyway")'), true);
      } finally {
        failWorkspaceRemoval = false;
      }
      await tab.press("Keep it");
      await tab.until(`${kept} && !(${shows("Remove The Taproom from your account?")})`, "the workspace kept");
      await tab.press("Remove from my account");
      await tab.until(shows("Remove The Taproom from your account?"), "the removal question again");
      const refresh = Promise.withResolvers();
      workspaceListGate = refresh.promise;
      try {
        await tab.press("Remove The Taproom");
        await tab.until(removed, "the workspace removed");
        assert.equal(await tab.run(kept), false, "removal success is shown only after the joined row is gone");
        assert.equal(await tab.run('!!document.querySelector(".account-workspaces li")'), false);
        await tab.fits("removal success");
        await tab.shot(`invite-9-removed-${width}`);
        refresh.resolve(true);
        await tab.until(shows("Your workspaces couldn’t load."), "the list error after successful removal");
        assert.equal(await tab.run(removed), true, "the list error keeps the removal confirmation");
        assert.equal(await tab.run(kept), false, "a failed list reload cannot restore the removed row");
        await tab.shot(`invite-10-removed-list-unavailable-${width}`);
      } finally {
        workspaceListGate = undefined;
        refresh.resolve();
      }

      await tab.go(accountOrigin + "/home");
      await tab.until(`${shows("Connect your first agent")} && !(${removed})`, "a fresh Home page after removal");
      const workspaceList = 'fetch("/api/home/account/workspaces").then((answer) => answer.json())';
      const workspaceHeading = '!!document.querySelector(".account-workspaces h2")';
      assert.deepEqual(await tab.run(workspaceList), { workspaces: [] }, "removal persists across a full page reload");
      assert.equal(await tab.run(workspaceHeading), false, "there is no workspace heading after the page reload");
      assert.equal(await tab.run(kept), false);
      await signOut();
      await signIn(address);
      await tab.until(shows("Connect your first agent"), "the account after signing in following removal");
      assert.deepEqual(await tab.run(workspaceList), { workspaces: [] }, "removal persists after signing out and in");
      assert.equal(await tab.run(workspaceHeading), false);
      assert.equal(await tab.run(kept), false);
      assert.equal(team.DIRECTORY.get("directory").keyIsAlive(name), true, "the person is still a member of the workspace");
      console.log(`ok ${width}×${height} removal clears the row before refresh, survives a list 503 and reload, and preserves membership`);

      await tab.run("window.opener = null; true");
      await tab.go(accountOrigin + "/home?workspace=" + encodeURIComponent(innOrigin));
      const silent = shows("The workspace’s tab didn’t answer. If it is still open, go back to it and press Continue to The Prancing Pony again.");
      await tab.until(silent, "the words when the workspace's tab is gone");
      await tab.press("Check again");
      await tab.until(silent, "the same words after checking again");
      await tab.shot(`invite-11-workspace-tab-gone-${width}`);
    } finally {
      await opened.cdp("Page.close").catch(() => {});
      opened.leave();
    }
    console.log(`ok ${width}×${height} an invitation continued into an account, in sign-up-only mode`);
  }

  if (!reviewWalk) assert.deepEqual(asked.filter((path) => path.includes("(upgrade)") || (path.startsWith("/api/home/") && !path.startsWith("/api/home/account/"))), [],
    "nothing on these screens asks for private chat, agents or the closed invitation route");
  assert.deepEqual(asked.filter((path) => /[0-9a-f]{32}/.test(path)), [], "no handoff value, key or invitation code is ever in an account address");
} catch (error) {
  failed = error;
} finally {
  await close();
  for (const server of [accountServer, innServer]) {
    server.closeAllConnections();
    server.close();
  }
  rmSync(folder, { recursive: true, force: true });
}
if (failed) {
  console.error(failed);
  process.exit(1);
}
process.exit(0);
