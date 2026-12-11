import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const pageScript = (read("docs/index.html").split('<script type="module">')[1] || "").split("</script>")[0];
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const settle = async () => { for (let turn = 0; turn < 20; turn++) await new Promise((done) => setImmediate(done)); };

const shelf = new Map();
define("localStorage", { getItem: (name) => (shelf.has(name) ? shelf.get(name) : null), setItem: (name, value) => shelf.set(name, String(value)), removeItem: (name) => shelf.delete(name) });
define("location", new URL("https://inn.test/"));

const fetched = [], answers = new Map();
define("fetch", async (address, asked) => {
  fetched.push([asked.method, address, asked.headers.authorization || "", asked.body ? JSON.parse(asked.body) : null]);
  const answer = answers.get(asked.method + " " + address);
  return answer ? { ok: true, status: 200, json: async () => answer } : { ok: false, status: 404, json: async () => ({}) };
});

const shown = [];
let focused = 0;
class Shown {
  static permission = "default";
  static answer = "granted";
  static async requestPermission() { return (Shown.permission = Shown.answer); }
  constructor(title, options) { this.title = title; this.options = options; this.closed = false; this.onclick = null; shown.push(this); }
  close() { this.closed = true; }
}
const browser = { Notification: Shown, PushManager: function PushManager() {}, focus: () => { focused += 1; } };
define("window", browser);
define("Notification", Shown);

const registrations = new Map(), registered = [], heard = [], gone = [];
let endpoints = 0, installing = null;
function registrationAt(scope) {
  const one = { scope, active: installing ? null : {}, installing, waiting: null, subscription: null, notices: [] };
  one.pushManager = {
    subscribe: async (options) => { const endpoint = "https://push.test/" + ++endpoints; return (one.subscription = { endpoint, options, toJSON: () => ({ endpoint }), unsubscribe: async () => { one.subscription = null; gone.push(endpoint); } }); },
    getSubscription: async () => one.subscription,
  };
  one.unregister = async () => registrations.delete(scope);
  one.getNotifications = async ({ tag }) => one.notices.filter((notice) => notice.tag === tag);
  return one;
}
const workers = {
  register: async (path, { scope }) => { registered.push([path, scope]); if (!registrations.has(scope)) registrations.set(scope, registrationAt(scope)); return registrations.get(scope); },
  getRegistration: async (address) => [...registrations.values()].filter((one) => address.startsWith(one.scope)).sort((one, other) => other.scope.length - one.scope.length)[0],
  addEventListener: (kind, run) => heard.push([kind, run]),
};
const browsing = { serviceWorker: workers };
define("navigator", browsing);

const label = { textContent: "Notify me of mentions" };
const row = { hidden: true, onclick: null, querySelector: (selector) => (selector === ".name" ? label : null) };
const hint = { textContent: "" };
const picker = { hidden: true, onclick: null, querySelector: (selector) => (selector === ".hint" ? hint : null) };
const rows = { notifyBtn: row, roomNotifyBtn: picker };
define("document", { title: "", hidden: false, getElementById: (id) => rows[id] || null });

const { pushScopeOf, store } = await import("../web/src/inns.ts");

const HERE = { id: "a".repeat(24), root: true, base: "", key: "k1", nick: "@sam" };
const THERE = { id: "b".repeat(24), base: "https://b.test", key: "k2", nick: "@sam" };
const QUIET = { id: "c".repeat(24), base: "https://c.test", key: "k3" };
shelf.set("pony.inns", JSON.stringify([HERE, THERE, QUIET]));
shelf.set("pony.name." + THERE.id, "samb");

const state = { door: { base: "", key: "k1" }, me: { nick: "@sam", as: "as-sam" }, current: "lobby", inn: { name: "The Pony" }, rooms: [{ name: "lobby" }, { name: "dm-pal", dm: {} }] };
const done = [];
const headingOf = (name) => (name.startsWith("dm-") ? "pal" : "#" + name);
const page = {
  note: (text) => done.push(["note", text]),
  closeSheet: () => done.push(["closeSheet"]),
  switchInn: (one, room) => done.push(["switchInn", one.id, room]),
  openRoom: (room) => done.push(["openRoom", room]),
};

const { Notices, tabTitle } = await import("../web/src/notify.ts");
const notices = new Notices({
  door: () => state.door,
  me: () => state.me,
  current: () => state.current,
  canOpen: (room) => !!state.inn && state.rooms.some((one) => one.name === room),
  room: (name) => state.rooms.find((one) => one.name === name),
  choose: (...asked) => done.push(["choose", ...asked]),
  ...page,
});
const bell = {
  ...notices,
  tap: () => row.onclick(),
  pushed: (data) => heard.at(-1)[1]({ data }),
  title: (mentioned, unread) => (document.title = tabTitle(mentioned, unread, state.current ? headingOf(state.current) : null, state.inn ? state.inn.name : null)),
};
const MOVED = ["notify", "pushOn", "pushOff", "pushesHere", "pushesOf", "activated", "openPushed", "notifying", "drawNotify", "forgetPushesOf", "clearNotices"];

const OFF = "Notify me of mentions", OPEN = "Notifying you while this page is open", CLOSED = "Notifying you, even when closed";
const REFUSED = "This browser is not allowing notifications for this page.";
const ROOT = "https://inn.test/";
const keep = (kept) => (kept === null ? store.drop("notify") : store.set("notify", kept));

test("the page's own script takes its notifications from the built /app/main.js and defines none of them", () => {
  assert.match(pageScript, /^\s*import \{ [^}]*\bNotices\b[^}]* \} from "\/app\/main\.js";/);
  const defined = MOVED.filter((name) => new RegExp(`(?:^|\\n)\\s*(?:async\\s+)?function\\s+${name}\\s*\\(|(?:^|\\n)\\s*(?:const|let)\\s+${name}\\s*=`).test(pageScript));
  assert.deepEqual(defined, [], "these are defined in web/src/notify.ts; the page uses them from there");
  assert.equal(/Notification|serviceWorker|PushManager|"notify"|mentioned\.size/.test(pageScript), false, "the page shows no notice, registers no worker, keeps no notify choice and counts no unread of its own");
  assert.match(read("web/src/main.ts"), /export \{ Notices, tabTitle \} from "\.\/notify\.ts";/);
  assert.ok(pageScript.includes("document.title = tabTitle(mentioned, unread, current ? headingOf(current) : null, inn ? inn.name : null);"), "the page names the tab as the title test below does");
  assert.match(pageScript, /^\s*import \{ [^}]*\bbareName\b[^}]*\binnHere\b[^}]* \} from "\/app\/main\.js";/);
  assert.equal(/(?:const|let)\s+bareName\s*=|function\s+bareName\s*\(/.test(pageScript), false, "the page takes bareName from web/src/names.ts");
});

test("the notify row says what the kept choice and the browser's permission make it, and is hidden where there are no notifications", () => {
  const TABLE = [[null, "granted", OFF], ["off", "granted", OFF], ["on", "granted", OPEN], ["push", "granted", CLOSED], ["on", "default", OFF], ["push", "denied", OFF], ["push", "default", OFF], ["other", "granted", OFF]];
  for (const [kept, permission, said] of TABLE) {
    keep(kept); Shown.permission = permission; label.textContent = ""; row.hidden = true;
    bell.drawNotify();
    assert.deepEqual([row.hidden, label.textContent], [false, said], JSON.stringify([kept, permission]));
  }
  delete browser.Notification;
  label.textContent = "kept";
  bell.drawNotify();
  assert.deepEqual([row.hidden, label.textContent], [true, "kept"]);
  browser.Notification = Shown;
  bell.drawNotify();
  assert.equal(row.hidden, false);
  assert.deepEqual(heard.map(([kind]) => kind), ["message"]);
});

test("a tap asks the browser, says once when it refuses, notifies while open when the inn cannot push and even when closed when it can", async () => {
  keep("off"); Shown.permission = "default"; Shown.answer = "denied"; done.length = 0; fetched.length = 0;
  await bell.tap();
  assert.deepEqual([store.get("notify"), label.textContent, done], ["off", OFF, [["note", REFUSED]]]);
  Shown.answer = "granted";
  await bell.tap();
  assert.deepEqual([store.get("notify"), label.textContent, fetched], ["on", OPEN, [["GET", "/api/push/key", "Bearer k1", null]]]);
  await bell.tap();
  assert.deepEqual([store.get("notify"), label.textContent], ["off", OFF]);
  answers.set("GET /api/push/key", { key: "AQID" });
  answers.set("POST /api/push/subscribe", {});
  fetched.length = 0;
  await bell.tap();
  assert.deepEqual([store.get("notify"), label.textContent, registered], ["push", CLOSED, [["/sw.js", ROOT]]]);
  const subscription = registrations.get(ROOT).subscription;
  assert.deepEqual(subscription.options, { userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3]) });
  assert.deepEqual(fetched, [["GET", "/api/push/key", "Bearer k1", null], ["POST", "/api/push/subscribe", "Bearer k1", { as: "as-sam", subscription: { endpoint: subscription.endpoint } }]]);
  assert.deepEqual(done, [["note", REFUSED]]);
});

test("turning push off unsubscribes it at every inn, telling each inn as the name kept for it, and an inn with no name only at the browser", async () => {
  for (const one of [THERE, QUIET]) await (await workers.register("/sw.js", { scope: pushScopeOf(one) })).pushManager.subscribe({});
  const [here, there, quiet] = [HERE, THERE, QUIET].map((one) => registrations.get(pushScopeOf(one)).subscription.endpoint);
  answers.set("POST /api/push/unsubscribe", {});
  answers.set("POST https://b.test/api/hello", { as: "as-b" });
  answers.set("POST https://b.test/api/push/unsubscribe", {});
  fetched.length = 0; gone.length = 0;
  await bell.pushOff();
  assert.deepEqual(fetched, [["POST", "/api/push/unsubscribe", "Bearer k1", { as: "as-sam", endpoint: here }], ["POST", "https://b.test/api/hello", "Bearer k2", { name: "samb" }], ["POST", "https://b.test/api/push/unsubscribe", "Bearer k2", { as: "as-b", endpoint: there }]]);
  assert.deepEqual(gone, [here, there, quiet]);
  fetched.length = 0;
  await bell.pushOff();
  assert.deepEqual([fetched, gone.length], [[], 3]);
});

test("push is not tried without a service worker, PushManager, an inn here or the inn's push key", async () => {
  fetched.length = 0;
  delete browsing.serviceWorker;
  assert.equal(await bell.pushOn(), false);
  browsing.serviceWorker = workers;
  delete browser.PushManager;
  assert.equal(await bell.pushOn(), false);
  browser.PushManager = function PushManager() {};
  state.door = { base: "", key: "nobody" };
  assert.equal(await bell.pushOn(), false);
  state.door = { base: "", key: "k1" };
  assert.deepEqual(fetched, []);
  answers.delete("GET /api/push/key");
  assert.equal(await bell.pushOn(), false);
  assert.deepEqual(fetched, [["GET", "/api/push/key", "Bearer k1", null]]);
});

test("push waits for a newly installed worker to be activated before subscribing", async () => {
  answers.set("GET /api/push/key", { key: "AQID" });
  registrations.clear();
  const listeners = [];
  installing = { state: "installing", addEventListener: (kind, run) => listeners.push([kind, run]) };
  const turning = bell.pushOn();
  await settle();
  const fresh = registrations.get(ROOT);
  assert.equal(fresh.subscription, null);
  installing.state = "installed";
  listeners.forEach(([, run]) => run());
  await settle();
  assert.equal(fresh.subscription, null);
  installing.state = "activated";
  listeners.forEach(([, run]) => run());
  assert.equal(await turning, true);
  assert.ok(fresh.subscription);
  assert.deepEqual(listeners.map(([kind]) => kind), ["statechange"]);
  installing = null;
});

test("a mention shows a notice only when notices are on for this open page and the browser allows them", () => {
  shown.length = 0; focused = 0; Shown.permission = "granted";
  keep("on");
  bell.notify({ nick: "@pal", body: "x".repeat(200) });
  state.current = "dm-pal";
  bell.notify({ nick: "@pal", body: 42 });
  state.current = "lobby";
  keep("push");
  bell.notify({ nick: "@pal", body: "pushed instead" });
  keep("on"); Shown.permission = "denied";
  bell.notify({ nick: "@pal", body: "refused" });
  Shown.permission = "granted";
  delete browser.Notification;
  bell.notify({ nick: "@pal", body: "none here" });
  browser.Notification = Shown;
  assert.deepEqual(shown.map((one) => [one.title, one.options]), [["pal in #lobby", { body: "x".repeat(160), tag: "pony-lobby" }], ["pal", { body: "42", tag: "pony-dm-pal" }]]);
  shown[0].onclick();
  assert.deepEqual([focused, shown[0].closed, shown[1].closed], [1, true, false]);
});

test("reading a room closes its notices from this inn's worker only, and forgetting an inn removes only its own worker", async () => {
  registrations.clear();
  const root = await workers.register("/sw.js", { scope: ROOT });
  const notice = (tag) => ({ tag, closed: false, close() { this.closed = true; } });
  root.notices = [notice("pony-lobby"), notice("pony-other")];
  await bell.clearNotices("lobby");
  assert.deepEqual(root.notices.map((one) => one.closed), [true, false]);
  state.door = { base: THERE.base, key: THERE.key };
  root.notices = [notice("pony-lobby")];
  await bell.clearNotices("lobby");
  assert.equal(root.notices[0].closed, false, "another inn's notices are left alone");
  state.door = { base: "", key: "k1" };
  delete root.getNotifications;
  await bell.clearNotices("lobby");
  await bell.forgetPushesOf(THERE);
  assert.ok(registrations.has(ROOT), "an inn with no worker of its own removes nobody else's");
  await workers.register("/sw.js", { scope: pushScopeOf(THERE) });
  await bell.forgetPushesOf(THERE);
  assert.deepEqual([...registrations.keys()], [ROOT]);
  await bell.forgetPushesOf(HERE);
  assert.deepEqual([...registrations.keys()], []);
});

test("a tapped notice opens its room here, or switches to the inn it came from", () => {
  done.length = 0;
  bell.pushed({ openRoom: "lobby", scope: ROOT });
  bell.pushed({ openRoom: "gone", scope: ROOT });
  bell.pushed({ openRoom: "news", scope: pushScopeOf(THERE) });
  bell.pushed(null);
  state.inn = null;
  bell.pushed({ openRoom: "lobby" });
  state.inn = { name: "The Pony" };
  assert.deepEqual(done, [["closeSheet"], ["openRoom", "lobby"], ["closeSheet"], ["closeSheet"], ["switchInn", THERE.id, "news"], ["closeSheet"], ["closeSheet"]]);
});

test("the tab counts mentioned rooms first, else unread rooms, before the room's heading and the inn's name", () => {
  const CASES = [
    [["a", "b"], ["a", "b", "c"], "lobby", { name: "The Pony" }, "(2) #lobby · The Pony"],
    [[], ["a", "b", "c"], "lobby", { name: "The Pony" }, "(3) #lobby · The Pony"],
    [[], [], "lobby", { name: "The Pony" }, "#lobby · The Pony"],
    [[], ["a"], "dm-pal", { name: "The Pony" }, "(1) pal · The Pony"],
    [[], [], null, { name: "The Pony" }, "The Pony"],
    [["a"], [], null, null, "(1) The Prancing Pony"],
    [[], [], "lobby", { name: "" }, "#lobby · "],
  ];
  for (const [mentioned, unread, current, inn, title] of CASES) {
    Object.assign(state, { current, inn });
    assert.equal(bell.title(new Set(mentioned), new Set(unread)), title, title);
  }
  Object.assign(state, { current: "lobby", inn: { name: "The Pony" } });
});

test("the room's notice level shows only when the inn says it, and a choice is kept at the inn and on the room", async () => {
  const LEVELS = [["all", "Everything"], ["mentions", "@mentions"], ["friends", "@mentions from friends"], ["none", "Nothing"]];
  Object.assign(state, { current: "lobby", rooms: [{ name: "lobby" }, { name: "dm-pal", dm: {} }] });
  picker.hidden = false;
  bell.drawRoomNotify();
  assert.equal(picker.hidden, true, "an inn that does not say a room's level offers no picker");
  done.length = 0;
  picker.onclick();
  assert.deepEqual(done, []);
  state.rooms = [{ name: "lobby", notify: "mentions" }, { name: "dm-pal", dm: {}, notify: "all" }];
  bell.drawRoomNotify();
  assert.deepEqual([picker.hidden, hint.textContent], [false, "@mentions"]);
  state.current = "dm-pal";
  bell.drawRoomNotify();
  assert.equal(hint.textContent, "Everything");
  picker.onclick();
  const [, kind, title, , choices, now, pick] = done.at(-1);
  assert.deepEqual([kind, title, choices, now], ["notify", "Notices from these messages", LEVELS, "all"]);
  answers.set("PUT /api/rooms/dm-pal/notify?as=as-sam", { room: "dm-pal", level: "none" });
  fetched.length = 0;
  await pick("none");
  assert.deepEqual(fetched, [["PUT", "/api/rooms/dm-pal/notify?as=as-sam", "Bearer k1", { level: "none" }]]);
  assert.deepEqual([state.rooms[1].notify, hint.textContent, picker.hidden], ["none", "Nothing", false]);
  state.current = "lobby";
  bell.drawRoomNotify();
  picker.onclick();
  assert.equal(done.at(-1)[2], "Notices from #lobby");
  const answering = globalThis.fetch;
  const refuse = (status, error) => define("fetch", async () => ({ ok: false, status, json: async () => ({ error }) }));
  refuse(404, "no such room");
  await assert.rejects(done.at(-1)[6]("friends"), /no such room/);
  assert.deepEqual([state.rooms[0].notify, picker.hidden], ["mentions", false], "a room the inn does not know keeps its picker and says why");
  refuse(500, "The cellar is shut");
  await assert.rejects(done.at(-1)[6]("none"), /The cellar is shut/);
  assert.equal(state.rooms[0].notify, "mentions");
  refuse(404, "not found");
  await done.at(-1)[6]("friends");
  define("fetch", answering);
  assert.deepEqual([state.rooms[0].notify, picker.hidden], [undefined, true], "an inn without the route hides the picker quietly");
  state.rooms = [{ name: "lobby" }, { name: "dm-pal", dm: {} }];
});
