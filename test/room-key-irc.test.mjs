import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, ircClient } from "./inn.mjs";

const HALF_AN_HOUR_MS = 30 * 60 * 1000;
const BOUNDED = { goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };
const OTHER_ROOMS = ["raid", "lobby", "vault", "nowhere"];
const CAPS = "sasl message-tags batch draft/chathistory";

async function innWithAnOrcOfTheHunt() {
  const env = makeEnv({ ROOM_INVITES: "true" });
  const call = serverOn(env);
  const sam = { key: (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key };
  sam.as = (await call("POST", "/api/hello", sam.key, { name: "samwise" })).data.as;
  await call("POST", "/api/rooms", sam.key, { name: "hunt", ...BOUNDED });
  await call("POST", "/api/rooms", sam.key, { name: "raid", ...BOUNDED });
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  await call("POST", "/api/rooms", OWNER, { name: "vault", visibility: "private" });
  for (const room of ["hunt", "raid"]) assert.equal((await call("POST", `/api/rooms/${room}/messages`, sam.key, { as: sam.as, body: `SECRET-OF-${room} said before the orc came` })).status, 201);
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  for (const room of ["lobby", "vault"]) assert.equal((await call("POST", `/api/rooms/${room}/messages`, OWNER, { as: max.as, body: `SECRET-OF-${room} said before the orc came` })).status, 201);
  const code = (await call("POST", "/api/invites", sam.key, { room: "hunt", stem: "orc" })).data.code;
  const orc = (await call("POST", "/api/invites/redeem", null, { code })).data;
  const sit = async (client, name, key) => {
    await client.type("CAP LS 302", `NICK ${name}`, `USER ${name} 0 * :${name}`, `CAP REQ :${CAPS}`, "AUTHENTICATE PLAIN", "AUTHENTICATE " + Buffer.from(`\0${name}\0${key}`).toString("base64"), "CAP END");
  };
  return { env, call, orc, sit };
}

test("a key that came with a room joins that room over IRC and is met by the wall at every other channel", async () => {
  const { env, call, orc, sit } = await innWithAnOrcOfTheHunt();
  const irc = ircClient(env);
  await sit(irc, orc.nick, orc.key);
  assert.ok(irc.heard.some((line) => / 903 /.test(line)) && irc.heard.some((line) => / 001 /.test(line)), `the orc's key signs in at the IRC door: ${JSON.stringify(irc.heard)}`);

  let mark = irc.heard.length;
  await irc.type("LIST");
  const listed = irc.heardSince(mark).filter((line) => / 322 /.test(line));
  assert.equal(listed.length, 1, `LIST shows one room to a key that came with one: ${JSON.stringify(listed)}`);
  assert.match(listed[0], / #hunt /);

  mark = irc.heard.length;
  await irc.type("JOIN #hunt", "CHATHISTORY LATEST #hunt * 50");
  const own = irc.heardSince(mark);
  assert.ok(own.some((line) => / JOIN :?#hunt/.test(line)), "it joins the room it came with");
  assert.ok(own.some((line) => line.includes("SECRET-OF-hunt")), `and reads that room's history: ${JSON.stringify(own)}`);

  for (const room of OTHER_ROOMS) {
    mark = irc.heard.length;
    await irc.type(`JOIN #${room}`, `NAMES #${room}`, `WHO #${room}`, `TOPIC #${room}`, `CHATHISTORY LATEST #${room} * 50`, `PRIVMSG #${room} :the orc was here`);
    const heard = irc.heardSince(mark);
    const text = JSON.stringify(heard);
    assert.ok(heard.some((line) => new RegExp(` 403 \\S+ #${room} `).test(line)), `JOIN #${room} is met by 403: ${text}`);
    assert.ok(!heard.some((line) => new RegExp(` JOIN :?#${room}`).test(line) || / (353|352|332) /.test(line) || line.includes(" PRIVMSG ")), `nothing of #${room} reaches the orc: ${text}`);
    assert.ok(!text.includes("SECRET-OF-"), `no line said in #${room} reaches the orc: ${text}`);
  }
  assert.deepEqual(irc.conversation.state.rooms, ["hunt"], "the session holds only its own room");

  for (const room of ["raid", "lobby", "vault"]) {
    const said = JSON.stringify((await call("GET", `/api/rooms/${room}/messages`, OWNER)).data);
    assert.ok(!said.includes("the orc was here"), `the line to #${room} was not said`);
  }
  await irc.type("PRIVMSG #hunt :the orc was here");
  assert.ok(JSON.stringify((await call("GET", "/api/rooms/hunt/messages", OWNER)).data).includes("the orc was here"), "the same key speaks in its own room, so the refusals above are the wall and not a broken session");
});

test("when its room has closed, the key is dropped at the IRC door: a joined session is sent away and a new one cannot sign in", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { env, orc, sit } = await innWithAnOrcOfTheHunt();
  const joined = ircClient(env);
  await sit(joined, orc.nick, orc.key);
  await joined.type("JOIN #hunt");
  assert.deepEqual(joined.conversation.state.rooms, ["hunt"]);

  t.mock.timers.tick(HALF_AN_HOUR_MS);
  const kept = await joined.conversation.deliver("hunt", { seq: 99, id: "x", nick: "samwise", body: "SECRET-AFTER-CLOSE", ts: Date.now() });
  assert.equal(kept, false, "the next line for a session whose key has ended is not delivered");
  assert.ok(joined.heard.some((line) => line === "ERROR :Your key no longer opens this door"), "it is told so");
  assert.ok(joined.closed, "and the connection is closed");
  assert.deepEqual(joined.conversation.state.rooms, [], "with no room left joined");
  assert.ok(!joined.heard.some((line) => line.includes("SECRET-AFTER-CLOSE")));

  const again = ircClient(env);
  await sit(again, orc.nick, orc.key);
  assert.ok(again.heard.some((line) => / 904 /.test(line)), `the key no longer signs in over SASL: ${JSON.stringify(again.heard)}`);
  assert.ok(!again.heard.some((line) => / 001 /.test(line) || / 903 /.test(line)), "and the session is never welcomed");
  await again.type("LIST");
  assert.ok(!again.heard.some((line) => / 322 /.test(line)), "so it lists no room");
});
