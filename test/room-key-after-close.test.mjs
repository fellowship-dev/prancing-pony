import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

const HALF_AN_HOUR_MS = 30 * 60 * 1000;
const BOUNDED = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };
const OTHER_ROOMS = ["hunt", "raid", "lobby", "vault", "nowhere"];

async function innWithAHuntAndAPintInTheOrcsPocket() {
  const env = makeEnv({ ROOM_INVITES: "true", PINTS: "true", PINT_REACTION: "🍺" });
  const call = serverOn(env);
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const sam = await seat("sam", "samwise");
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" });
  await call("POST", "/api/rooms", sam.key, { name: "hunt", ...BOUNDED });
  await call("POST", "/api/rooms", sam.key, { name: "raid", ...BOUNDED });

  await call("POST", "/api/pints/brew", OWNER, { pints: 2 });
  const lobby = (by, path, body = {}) => call("POST", "/api/rooms/lobby/contracts" + path, by.key, { as: by.as, ...body });
  const n = (await lobby(max, "", { title: "work for samwise" })).data.code;
  await lobby(max, `/${n}/value`, { pints: 2 });
  await lobby(sam, `/${n}/claim`);
  await lobby(sam, `/${n}/proof`, { body: "done" });
  await lobby(max, `/${n}/accept`);

  const code = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data.code;
  const orc = (await call("POST", "/api/invites/redeem", null, { code })).data;
  const line = (await call("POST", "/api/rooms/hunt/messages", orc.key, { as: orc.as, body: "a boar, at the north gate" })).data.seq;
  const beer = await call("POST", "/api/rooms/hunt/reactions", sam.key, { as: sam.as, to: line, emoji: "🍺" });
  const balances = async () => (await call("GET", "/api/pints", OWNER)).data;
  return { env, call, sam, orc, line, beer, balances };
}

const routesFor = (as, line, contract) => [
  ["GET", "/api/names"], ["POST", "/api/hello", { name: "again" }], ["GET", "/api/rooms"], ["POST", "/api/rooms", { name: "den" }],
  ["POST", "/api/invites", { room: "hunt" }], ["POST", "/api/push/subscribe", { endpoint: "https://push.test/x" }], ["POST", "/api/push/unsubscribe", { endpoint: "https://push.test/x" }],
  ["GET", "/api/gravestones"], ["GET", "/api/pints"], ["POST", "/api/pints/brew", { pints: 1 }], ["POST", "/api/pints/give", { as, to: "samwise", pints: 1 }],
  ["POST", "/api/files/remove", { url: "https://pony.test/files/x" }], ["GET", "/api/status"], ["POST", "/api/status", { as, status: "back" }], ["GET", "/api/display"], ["POST", "/api/display", { as, display: "Back" }],
  ["GET", "/api/tags"], ["POST", "/api/tags", { name: "samwise", tag: "moderator" }], ["POST", "/api/tags/revoke", { name: "samwise", tag: "moderator" }],
  ["GET", "/api/keys"], ["POST", "/api/keys", { label: "mine" }], ["POST", "/api/keys/revoke", { label: "sam" }],
  ...OTHER_ROOMS.flatMap((room) => {
    const base = `/api/rooms/${room}`;
    return [
      ["GET", `${base}/messages`], ["POST", `${base}/messages`, { as, body: "here" }], ["GET", `${base}/search?q=boar`],
      ["POST", `${base}/reactions`, { as, to: line, emoji: "👍" }], ["GET", `${base}/note`], ["POST", `${base}/note`, { as, body: "mine now" }], ["GET", `${base}/taking`], ["POST", `${base}/taking`, { one_taker: true }],
      ["GET", `${base}/who`], ["GET", `${base}/board`], ["POST", `${base}/leave`, { as }], ["POST", `${base}/import`, { records: [] }], ["POST", `${base}/delete`, {}],
      ["POST", `${base}/messages/${line}/hide`, { as }], ["POST", `${base}/messages/${line}/show`, { as }],
      ["GET", `${base}/contracts`], ["POST", `${base}/contracts`, { as, title: "work after the end" }],
      ...["value", "claim", "release", "proof", "accept", "reject", "cancel"].map((step) => ["POST", `${base}/contracts/${contract}/${step}`, { as, pints: 1, body: "x" }]),
    ];
  }),
];

test("a room key sent through every HTTP route after its room closed is met by 401, the room's own routes included, and the pint it held goes back to the cellar", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { env, call, orc, line, beer, balances } = await innWithAHuntAndAPintInTheOrcsPocket();
  assert.ok(beer.status < 300, "a beer from samwise gave the orc a pint while the room was open");
  const open = await balances();
  assert.equal(open.balances[orc.nick], 1, "so the key's name held one pint before the end");
  assert.equal((await call("GET", "/api/rooms/hunt/messages", orc.key)).status, 200, "and the key worked until then");

  t.mock.timers.tick(HALF_AN_HOUR_MS);
  const asked = routesFor(orc.as, line, 1);
  for (const [method, path, body] of asked) {
    const { status } = await call(method, path, orc.key, body);
    assert.equal(status, 401, `${method} ${path} with a key whose room has closed answered ${status}; it must be 401`);
  }
  assert.ok(asked.length >= 20 + OTHER_ROOMS.length * 22, "every route was tried, in every room");

  const socket = await worker.fetch(new Request("https://pony.test/api/rooms/hunt/ws?as=" + encodeURIComponent(orc.as), { headers: { upgrade: "websocket", "sec-websocket-protocol": `pony.v1, pony.key.${orc.key}` } }), env);
  assert.ok([401, 404].includes(socket.status), `GET /api/rooms/hunt/ws answered ${socket.status}; it must be 401, or 404 where the inn offers no socket`);

  const after = await balances();
  assert.equal(after.balances[orc.nick], undefined, "the pint the orc held is no longer held by its name: the key ended and its name went with it");
  assert.equal(after.cellar, open.cellar + 1, "it went back to the cellar, so nothing is lost and nothing stays with a key that cannot be used");
  assert.equal(after.set_aside, open.set_aside);
  assert.equal((await call("GET", "/api/rooms/hunt/messages", OWNER)).status, 200, "the room can still be read by those whose keys do not end with it");
  assert.equal((await call("GET", "/api/rooms/raid/messages", OWNER)).status, 200, "and the other bounded room is still there");
});

test("a room key sent to every MCP tool after its room closed is met by 401 each time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { call, orc, line } = await innWithAHuntAndAPintInTheOrcsPocket();
  const rpc = (body) => call("POST", "/mcp", orc.key, { jsonrpc: "2.0", id: 1, ...body });
  const tools = (await rpc({ method: "tools/list" })).data.result.tools.map((tool) => tool.name);
  assert.ok(tools.length >= 20 && tools.includes("claim") && tools.includes("prove"), "the key saw the tools while its room was open");

  t.mock.timers.tick(HALF_AN_HOUR_MS);
  const as = orc.as;
  const args = { room: "hunt", as, contract: "a1b2c3d4", line, to: line, emoji: "👍", body: "x", title: "work", name: "den", q: "boar", pints: 1 };
  for (const name of tools) {
    const { status } = await rpc({ method: "tools/call", params: { name, arguments: args } });
    assert.equal(status, 401, `the MCP tool ${name} answered ${status} to a key whose room has closed; it must be 401`);
  }
  assert.equal((await rpc({ method: "tools/list" })).status, 401, "even the list of tools is kept from it");
});
