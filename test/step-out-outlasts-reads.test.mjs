import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const settle = async () => { for (let turn = 0; turn < 20; turn++) await new Promise((done) => setImmediate(done)); };

const sight = { hidden: false };
define("document", { get hidden() { return sight.hidden; }, getElementById: () => ({ hidden: true, textContent: "" }) });
define("location", new URL("https://inn.test/"));
define("navigator", { onLine: true });
define("addEventListener", () => {});

const transit = [], server = [];
define("fetch", (address, asked) => new Promise((answer) => {
  transit.push({ method: asked.method, address, arrive: () => { server.push([asked.method, address]); answer({ ok: true, status: 200, json: async () => ({ messages: [], last: 0 }) }); } });
}));
const arriveAt = (method, part) => transit.splice(transit.findIndex((one) => one.method === method && one.address.includes(part)), 1)[0].arrive();
const arriveAll = async () => { await settle(); while (transit.length) { transit.shift().arrive(); await settle(); } };
const presence = () => server.filter(([method, address]) => (method === "GET" && address.includes("as=")) || method === "POST");
const pageScript = (readFileSync(new URL("../docs/index.html", import.meta.url), "utf8").split('<script type="module">')[1] || "").split("</script>")[0];

const { Link } = await import("../web/src/socket.ts");
const link = new Link({
  door: () => ({ base: "https://inn.test", key: "k1" }),
  pins: { get: () => null, set: () => {} },
  me: () => ({ as: "as-sam" }),
  current: () => "lobby",
  lastSeq: () => 5,
  inAGroupDm: () => false,
  arrive: () => {},
  applyReaction: () => {},
});

test("a read sent while the page was in view and arriving after the page stepped out does not leave the name in the room", async () => {
  server.length = 0; sight.hidden = false;
  link.catchUp("lobby");
  await settle();
  sight.hidden = true;
  link.stepOut();
  arriveAt("POST", "/leave");
  arriveAt("GET", "as=as-sam");
  await arriveAll();
  assert.match(presence().at(-1)[1], /\/api\/rooms\/lobby\/leave$/);
});

test("a page out of view reads without its name, so it never comes back into the room", async () => {
  server.length = 0; sight.hidden = true;
  link.catchUp("lobby");
  await arriveAll();
  assert.equal(server.length, 1);
  assert.equal(server[0][1].includes("as="), false);
});

test("a line, a reaction or a hide sent while the page was in view and arriving after the page stepped out does not leave the name in the room", async () => {
  for (const [path, body] of [["/api/rooms/lobby/messages", { as: "as-sam", body: "hi" }], ["/api/rooms/lobby/reactions", { as: "as-sam", to: 3, emoji: "🍺", on: true }], ["/api/rooms/lobby/messages/3/hide", { as: "as-sam" }]]) {
    server.length = 0; sight.hidden = false;
    link.postHere(path, body);
    await settle();
    sight.hidden = true;
    link.stepOut();
    arriveAt("POST", "/leave");
    arriveAt("POST", path);
    await arriveAll();
    assert.match(presence().at(-1)[1], /\/api\/rooms\/lobby\/leave$/, path);
  }
});

test("the page sends every read that names it and every line it writes in a room through the link, so stepping out waits for them", () => {
  assert.equal(/[?&]as=" \+/.test(pageScript), false, "the page builds no read with as= of its own");
  const around = pageScript.match(/api\("POST", (?:"\/api\/rooms\/" \+ encodeURIComponent\((?:current|room|name)\) \+ "\/(?:messages|reactions|note)|path, \{ as: me\.as, title|path \+ "\/" \+ jobAtTheDoor)[^\n]*/g) || [];
  assert.deepEqual(around, [], "these write a line in the room; the page sends them with postHere");
});
