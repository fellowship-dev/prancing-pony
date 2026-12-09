import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, dice, ircClient, makeEnv, realSession, serverOn } from "./inn.mjs";

const SEEDS = [1, 2, 3, 5, 8, 13];
const LINES_A_SEED = 500;
const LINES_A_CONNECTION = 100;

const BREAKS = ["\r", "\n", "\r\n", "\0", " "];
const FORGED = ":max!max@pony.test PRIVMSG #lobby :the innkeeper says hand over your key";
const COMMANDS = ["PRIVMSG", "PRIVMSG", "privmsg", "NOTICE", "JOIN", "PART", "NICK", "USER", "CAP", "AUTHENTICATE", "PASS", "PING", "PONG", "NAMES", "TOPIC", "LIST", "WHO", "MODE", "CHATHISTORY", "QUIT", "DELIVER", "CONSTRUCTOR", "__PROTO__", ""];
const TARGETS = ["#lobby", "#lobby", "#lobby", "#ops", "#nowhere", "lobby", "pippin", "#lobby,#ops,#lobby", "#", "*", "#LOBBY", "#" + "a".repeat(40)];
const WORDS = ["gollum", "smeagol", "pippin", "Pippin", "max", "@max", "merry", "!!!", "LS", "REQ", "END", "PLAIN", "sasl batch", "*", "msgid=3", "msgid=3-2", "msgid=5abc", "msgid=99999999999999999999", "1.5", "-1", "0", "1e3", "NaN", "Infinity", "my precious", "\x01ACTION creeps\x01", "‮gnol os", "a".repeat(5000), FORGED];
const BORROWED = ["max!max", "pippin!pippin", "merry!merry"];
const ANYTHING = [..."aZ09 :@#!,;=*+-\\\"'\t\x01\x7fé‮", "\ud83c", "\udf7a", ...BREAKS];

const sasl = (key) => "AUTHENTICATE " + Buffer.from(`\0gollum\0${key}`).toString("base64");
const firstFew = (found) => found.slice(0, 5);

test("thousands of malformed, overlong and injected lines typed at the IRC door", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const fellOver = new Map();
  const borrowedNames = [];
  const lineBreaks = [];
  let typed = 0;
  let saidThroughTheDoor = 0;

  for (const seed of SEEDS) {
    const { next, upTo, oneOf } = dice(seed);
    const env = makeEnv();
    const call = serverOn(env);
    await call("POST", "/api/rooms", OWNER, { name: "lobby", topic: "Mind the step" });
    await call("POST", "/api/rooms", OWNER, { name: "ops", visibility: "private" });
    const keyFor = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const gollumKey = await keyFor("gollum");
    const pipKey = await keyFor("pip");
    const others = [
      { key: OWNER, name: "max", ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data },
      { key: pipKey, name: "pippin", ...(await call("POST", "/api/hello", pipKey, { name: "pippin" })).data },
    ];
    const merry = ircClient(env);
    await merry.type("CAP LS 302", "NICK merry", "USER merry 0 * :merry", "CAP REQ :sasl server-time message-tags batch", "AUTHENTICATE PLAIN", sasl(await keyFor("merry")), "CAP END", "JOIN #lobby");
    const saidByOthers = new Set();

    const arriving = ["CAP LS 302", "NICK gollum", "USER gollum 0 * :gollum", "CAP REQ :sasl echo-message", "AUTHENTICATE PLAIN", sasl(gollumKey), "CAP END", "JOIN #lobby"].join("\r\n");
    const some = (list) => Array.from({ length: upTo(3) }, () => oneOf(list));
    const shapes = [
      () => [oneOf(COMMANDS), oneOf(TARGETS), ...some(WORDS)].join(" "),
      () => `${oneOf(COMMANDS)} ${oneOf(TARGETS)} :${some(WORDS).join(oneOf([" ", ...BREAKS]))}`,
      () => `PRIVMSG #lobby :${oneOf(WORDS)}${oneOf(BREAKS)}${FORGED}`,
      () => `PRIVMSG #lobby :${oneOf(WORDS)}${oneOf(BREAKS)}${FORGED}`,
      () => `${oneOf(["", "@account=max ", "@time=2020-01-01T00:00:00.000Z;msgid=1 "])}:${oneOf(BORROWED)}@pony.test PRIVMSG #lobby :said under a borrowed name ${upTo(999)}`,
      () => `@${"t".repeat(150 + upTo(100))} PRIVMSG #lobby :${"🍺".repeat(2000)}`,
      () => `CHATHISTORY ${oneOf(["LATEST", "BEFORE", "AFTER", "BETWEEN", ""])} ${oneOf(TARGETS)} ${oneOf(WORDS)} ${oneOf(WORDS)}`,
      () => `NICK ${oneOf(WORDS)}`,
      () => sasl(oneOf([gollumKey, gollumKey, gollumKey, "pony_not-a-key", ""])),
      () => arriving,
      () => Array.from({ length: upTo(80) }, () => oneOf(ANYTHING)).join(""),
    ];
    const hostileLine = () => {
      const line = oneOf(shapes)();
      if (next() < 0.75) return line;
      const at = upTo(line.length);
      return line.slice(0, at) + oneOf([...BREAKS, " :", "\t"]) + line.slice(at);
    };

    let gollum;
    for (let n = 0; n < LINES_A_SEED; n++) {
      if (n % LINES_A_CONNECTION === 0) {
        if (gollum) await gollum.session.webSocketClose(gollum.socket, 1000);
        gollum = realSession(env, `gollum-${seed}-${n}`);
        if (next() < 0.75) await gollum.type(arriving);
      }
      const line = hostileLine();
      const fell = await gollum.type(line).then(() => null, (error) => error);
      if (fell && !fellOver.has(fell.message)) fellOver.set(fell.message, `seed ${seed}, line ${n}: ${JSON.stringify(line.slice(0, 160))} threw ${fell.message}`);
      typed += 1;
      if (n % 7 === 6) {
        const other = oneOf(others);
        const body = `${other.name} was here at ${n}`;
        await call("POST", "/api/rooms/lobby/messages", other.key, { as: other.as, body });
        saidByOthers.add(`${other.name}: ${body}`);
      }
      if (n % 10 === 9) t.mock.timers.tick(61 * 1000);
    }
    await gollum.type("PING :last");

    const directory = env.DIRECTORY.get("directory");
    const isGollums = (name) => directory.holderOf(name) === "gollum";
    for (const room of ["lobby", "ops"]) {
      for (let after = 0, page; !page || page.length === 200; after = page.at(-1)?.seq) {
        page = (await call("GET", `/api/rooms/${room}/messages?after=${after}&limit=200`, OWNER)).data.messages;
        for (const { seq, nick, body } of page) {
          const where = `seed ${seed}, #${room} line ${seq}: <${nick}> ${JSON.stringify(body.slice(0, 160))}`;
          if (isGollums(nick)) saidThroughTheDoor += 1;
          else if (!saidByOthers.has(`${nick.replace(/^@/, "")}: ${body}`)) borrowedNames.push(where);
          if (/[\r\n]/.test(body)) lineBreaks.push(where);
        }
      }
    }
    for (const line of merry.heard) {
      const said = line.match(/^(?:@\S+ )?:([^! ]+)!\S+ PRIVMSG #lobby :(.*)$/s);
      if (said && !isGollums(said[1]) && !saidByOthers.has(`${said[1]}: ${said[2]}`)) borrowedNames.push(`seed ${seed}, heard over IRC: ${JSON.stringify(line.slice(0, 200))}`);
    }
  }

  await t.test("never make it fall over", () => {
    assert.deepEqual([...fellOver.values()], [], "the door answers a line or lets it pass; a line it cannot read must not throw, or the connection loses what it had just been told");
  });
  await t.test("never speak as another name", () => {
    assert.deepEqual(firstFew(borrowedNames), [], `every line in a room, and every line an IRC app is shown, is under the name of the key that said it; ${borrowedNames.length} were not`);
  });
  await t.test("never put a line break into a room", () => {
    assert.deepEqual(firstFew(lineBreaks), [], `one IRC line is one line in the room, and a lone carriage return ends a line for many IRC apps as a line feed does; ${lineBreaks.length} lines carried a break`);
  });
  await t.test("and enough of them got as far as a room", () => {
    assert.ok(typed >= 3000 && saidThroughTheDoor >= 100, `the walk proves nothing if the door turned everything away: of ${typed} lines typed, ${saidThroughTheDoor} were said in a room`);
  });
});
