import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const page = read("docs/index.html");
const pageScript = (page.split('<script type="module">')[1] || "").split("</script>")[0];
const HOMES = {
  youMenu: ["meBtn", "notifyBtn", "settingsBtn", "logoutBtn"],
  roomMenu: ["noteBtn", "archiveBtn", "leaveDmBtn", "closeBtn"],
  settings: ["dmsBtn", "friendList", "askFriend", "leaveBtn", "inviteBtn", "logoBtn", "unlogoBtn", "keyBtn"],
};
const MOST_CALLS = 3;
const menuFiles = () => {
  try { return readdirSync(new URL("../web/src/menus/", import.meta.url)).map((name) => read("web/src/menus/" + name)); } catch { return []; }
};
const block = (opening) => {
  const from = page.indexOf(opening);
  return from < 0 ? "" : page.slice(from, page.indexOf("\n</div>", from));
};

test("the foot of the room list holds one panel, your avatar, name and status, and nothing else", () => {
  const foot = (page.match(/<div class="foot">([\s\S]*?)\n {4}<\/div>/) || [])[1] || "";
  assert.deepEqual([...foot.matchAll(/<button [^>]*id="([^"]+)"/g)].map((one) => one[1]), ["youBtn"], "the foot holds only the panel");
  for (const id of ["meFace", "meDisplay", "me", "meStatus"]) assert.match(foot, new RegExp(`id="${id}"`), `the panel holds #${id}`);
  assert.match(foot, /aria-controls="youMenu"/, "the panel opens the short menu");
});

test("each control of the old foot keeps its id and lives once in the page, in the menu or settings group it moved to, in order", () => {
  for (const [home, ids] of Object.entries(HOMES)) {
    const held = block(`<div id="${home}"`);
    assert.ok(held, `docs/index.html holds #${home}`);
    const places = ids.map((id) => held.indexOf(`id="${id}"`));
    assert.ok(places.every((at) => at >= 0), `#${home} holds ${ids.join(", ")}`);
    assert.deepEqual([...places].sort((one, other) => one - other), places, `#${home} holds them in this order: ${ids.join(", ")}`);
    for (const id of ids) assert.equal(page.split(`id="${id}"`).length - 1, 1, `#${id} is in the page once`);
  }
  const groups = block('<div id="settings"');
  assert.deepEqual([...groups.matchAll(/<h3 class="label" id="(\w+)">([^<]*)<\/h3>/g)].map((one) => one[1]), ["youHere", "keeperHere", "deviceHere"], "Settings has three groups: you in this inn, the keeper's, this device");
});

test("the menus and the panel are drawn by web/src/menus; the page's script draws no avatar and opens the room's menu through the rooms' answers", () => {
  const views = menuFiles().join("\n");
  assert.match(views, /export function mountMenus\(/, "web/src/menus/menu.tsx mounts the menus");
  assert.match(views, /identicon\(/, "the panel draws your avatar");
  for (const mount of ["mountMenus", "mountPanel"]) assert.match(read("web/src/main.ts"), new RegExp(mount + "\\("), `web/src/main.ts calls ${mount}`);
  assert.equal(/\bidenticon\(/.test(pageScript), false, "the page's script draws no avatar");
  assert.match(read("web/src/rooms/header.tsx"), /answer\.openMenu\(\)/, "the room's name in its header opens the room's menu");
  assert.match(pageScript, /answerInTheRooms\(\{[^\n]*openMenu: \(\) => showMenu\("roomMenu"\)/, "the page answers openMenu with the room's menu");
});

test(`the page reaches the menus through ${MOST_CALLS} named calls or fewer`, () => {
  const exported = [...read("web/src/main.ts").matchAll(/export \{([^}]*)\} from "\.\/menus\/[^"]+";/g)].flatMap((one) => one[1].split(",").map((name) => name.trim()).filter(Boolean));
  assert.ok(exported.length > 0 && exported.length <= MOST_CALLS, `web/src/main.ts hands the page ${exported.length} of the menus' calls: ${exported.join(", ")}`);
});
