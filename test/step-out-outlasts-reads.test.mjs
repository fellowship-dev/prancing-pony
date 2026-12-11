import test from "node:test";
import assert from "node:assert/strict";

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
const presence = () => server.filter(([method, address]) => (method === "GET" && address.includes("as=")) || address.endsWith("/leave"));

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
