import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tabOpenedAt } from "./browser.mjs";

const select = (css) => `document.querySelector(${JSON.stringify(css)})`;
const shown = (css) => `${select(css)}?.checkVisibility({visibilityProperty:true})`;
const content = (css, words) => `${select(css)}?.innerText.includes(${JSON.stringify(words)})`;
const room = (name) => content("#roomTitle", name);
const logoReady = (css) => `${shown(css)} && ${select(css)}.complete && ${select(css)}.naturalWidth > 0`;
const exact = (css, label) => `[...document.querySelectorAll(${JSON.stringify(css)})].find(node => node.textContent.trim() === ${JSON.stringify(label)})`;
const dimensions = `(() => {
  const rect = (css) => {
    const e = document.querySelector(css);
    if (!e?.checkVisibility({visibilityProperty:true})) return null;
    const {x,y,width,height} = e.getBoundingClientRect();
    const style = getComputedStyle(e);
    return {x,y,width,height,font:style.fontSize,color:style.color,background:style.backgroundColor,scroll:e.scrollHeight,client:e.clientHeight};
  };
  return {
    viewport:[innerWidth,innerHeight], overflow:document.documentElement.scrollWidth > innerWidth,
    log:rect("#log"), composer:rect("#composer"), input:rect("#text"), header:rect("main > .head"),
    invitation:rect("#agentInvite"), cta:rect("#agentInvite a"), copy:rect("#agentInvite span, #agentInvite p"),
    rail:rect("#inns"), roomBadge:rect("#inns button.inn"), workSheet:rect("#sheet"),
  };
})()`;

export async function inspectD90({ inn, innOrigin, accountOrigin, width, mobile, port, driver, redirected, out, proposal }) {
  const readout = { width, proposal, layouts: {} };
  const homeRail = 'a.rail-home[aria-label="Home"]';
  const home = 'button[aria-label="Home"]';
  const original = "review";
  const waitRoom = (tab, name) => tab.until(room(name), "room " + name);
  const openRoom = async (flag = "") => {
    const previous = await inn.run("performance.timeOrigin");
    await inn.go(innOrigin + "/?room=review" + flag);
    await inn.until(`performance.timeOrigin !== ${previous} && ${room(original)} && ${content("#log", "the blue lantern is lit")}`, "seeded review history");
    await inn.until(`${shown("#status")} && ${content("#status", "No live connection")}`, "the waiting-reads status");
  };
  const capture = async (key) => {
    await inn.shot(`${width}-${key}`);
    const value = await inn.run(dimensions);
    assert.equal(value.overflow, false);
    assert.ok(value.input.height > 0 && value.input.y + value.input.height <= value.viewport[1]);
    readout.layouts[key] = value;
  };
  await openRoom();
  await capture("unflagged");
  assert.equal(await inn.run(`!!${select(homeRail)}`), proposal);
  assert.equal(await inn.run(`Boolean(${shown("#agentInvite")})`), false);
  await inn.tap(select("#workBtn"));
  await inn.until(shown("#sheet"), "unflagged Work sheet");
  await capture("work-sheet");
  await openRoom();
  if (mobile) await inn.tap(select("#roomsBtn"));
  await inn.shot(`${width}-unflagged-rail`);
  readout.layouts["unflagged-rail"] = await inn.run(dimensions);

  if (proposal) {
    await inn.until(logoReady(homeRail + " img"), "workspace Home rail logo");
    await inn.tap(select(homeRail));
    await inn.until(`location.origin === ${JSON.stringify(accountOrigin)} && !!${select(home)}`, "the Home rail link navigates to fixture Home");
    if (mobile) await inn.tap(select("#roomsBtn"));
    await inn.until(logoReady(home + " img"), "Home's own logo after opening menu");
    await inn.shot(`${width}-home-open-menu`);
    await inn.tap(exact("#rooms button", "Friends"));
    await inn.until(content("main", "Friends aren’t available yet."), "Friends through the actual Home menu");
    if (mobile) await inn.tap(select("#roomsBtn"));
    await inn.tap(exact("#rooms button", "My Agents"));
    await inn.until(content("main", "Connect your first agent"), "My Agents through the actual Home menu");

    for (const variant of ["card", "bar"]) {
      await openRoom("&agentInvite=" + variant);
      await inn.until(shown("#agentInvite a"), variant + " invitation");
      await capture(variant);
    }
    for (const variant of ["card", "bar"]) {
      await openRoom("&agentInvite=" + variant);
      const line = `Independent ${variant} composer check at ${width}px.`;
      await inn.tap(select("#text"));
      await inn.type("#text", line);
      await inn.tap(select("#send"));
      await inn.until(`[...document.querySelectorAll("#log .msg:not(.pending) .body")].some(body => body.textContent === ${JSON.stringify(line)})`, "stored participation with " + variant + " still displayed");
      assert.equal(await inn.run(shown("#agentInvite a")), true);
    }
    const originalLink = await inn.run(`${select("#agentInvite a")}.href`);
    const query = new URL(originalLink).searchParams;
    assert.equal(query.get("room"), original);
    readout.homeDestination = { host: new URL(originalLink).hostname, pane: query.get("pane"), workspace: query.get("bring"), room: query.get("room") };
    await inn.tap(select("#agentInvite a"));
    await inn.until(`location.origin === ${JSON.stringify(accountOrigin)} && ${content("main", "Bring an agent to The Taproom")}`, "room CTA to context-aware My Agents");
    await inn.shot(`${width}-my-agents-from-room`);
    const pick = async () => {
      await inn.tap(exact("main button", "Connect an agent"));
      await inn.tap(select('dialog[open] button[aria-label="Codex"]'));
      await inn.until(shown("dialog[open] .home-open-codex"), "Codex launch control");
    };
    const cancel = async () => {
      await inn.tap(select('dialog[open] button[aria-label="Close setup"]'));
      await inn.until(`!${select("dialog[open]")}`, "closed setup");
    };
    await pick();
    await inn.shot(`${width}-configure`);
    readout.firstUnproven = "Open Codex to connect exits the browser fixture; no workspace approval or grant was exercised.";
    await cancel();
    await pick();
    await cancel();
    readout.inventory = await inn.run(`fetch("/workspaces/agents", {headers:{Accept:"application/json"}})
      .then(response => response.json()).then(({connections,setup}) => ({connections:connections.length, pendingSetup:!!setup}))`);
    assert.deepEqual(readout.inventory, { connections: 0, pendingSetup: false });
    await inn.shot(`${width}-cancelled`);
    const otherStart = innOrigin + "/?room=review";
    await inn.run(`window.open(${JSON.stringify(otherStart)}, "_blank"); true`, true);
    const second = await tabOpenedAt(port, (url) => url.startsWith(innOrigin + "/"));
    try {
      const other = driver(second.cdp, "");
      await other.size(width, mobile ? (width === 360 ? 640 : 844) : 800, mobile);
      await waitRoom(other, "review");
      if (mobile) await other.tap(select("#roomsBtn"));
      await other.tap(exact("#roomList button .name", "side-room"));
      await waitRoom(other, "side-room");
      await other.shot(`${width}-other-room`);
    } finally {
      await second.cdp("Page.close").catch(() => {});
      second.leave();
    }
    await inn.tap(exact("main a", "Back to #review"));
    await inn.until(`${room(original)} && ${content("#log", "Independent bar composer check")}`, "Back to #review wins over the last-visited room");
    await inn.shot(`${width}-actual-return`);
    readout.return = "Pre-approval Back to #review returned to the initiating room after visiting side-room.";
    readout.fixtureHomeRedirects = redirected.splice(0);
  }
  writeFileSync(join(out, `${width}-independent.json`), JSON.stringify(readout, null, 2) + "\n");
  console.log(`ok independent D-90 ${proposal ? "proposal" : "baseline"} ${width}px`);
}
