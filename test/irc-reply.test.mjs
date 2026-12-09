import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, ircClient, settle } from "./inn.mjs";

async function innWithAReply() {
  const env = makeEnv();
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const keyOf = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const pipKey = await keyOf("pip");
  const pip = (await call("POST", "/api/hello", pipKey, { name: "pippin" })).data;
  const says = async (body, more = {}) => (await call("POST", "/api/rooms/lobby/messages", pipKey, { as: pip.as, body, ...more })).data;
  const signedIn = async (name, caps) => {
    const client = ircClient(env);
    const sasl = "AUTHENTICATE " + Buffer.from(`\0${name}\0${await keyOf(name)}`).toString("base64");
    await client.type("CAP LS 302", `NICK ${name}`, `USER ${name} 0 * :${name}`, `CAP REQ :${caps}`, "AUTHENTICATE PLAIN", sasl, "CAP END", "JOIN #lobby");
    return client;
  };
  return { says, signedIn };
}

const fromPippin = (words) => `:pippin!pippin@pony.test PRIVMSG #lobby :${words}`;

test("an IRC app that asked for message-tags gets the answered line's msgid in a +draft/reply tag", async () => {
  const { says, signedIn } = await innWithAReply();
  const sam = await signedIn("samwise", "sasl message-tags batch draft/chathistory");
  let mark = sam.heard.length;
  const question = await says("second breakfast?");
  const reply = await says("yes\nand elevenses", { re: question.seq });
  await settle();
  const shown = [
    `msgid=${question.seq} ${fromPippin("second breakfast?")}`,
    `msgid=${reply.seq};+draft/reply=${question.seq} ${fromPippin("yes")}`,
    `msgid=${reply.seq}-2;+draft/reply=${question.seq} ${fromPippin("and elevenses")}`,
  ];
  assert.deepEqual(sam.heardSince(mark), shown.map((line) => "@" + line), "a line that answers nothing carries no reply tag; every IRC line of a reply names the msgid of the line it answers, and its words stay as they were said");

  mark = sam.heard.length;
  await sam.type("CHATHISTORY LATEST #lobby * 3");
  const batch = sam.heardSince(mark)[0].split(" ")[2].slice(1);
  assert.deepEqual(sam.heardSince(mark).slice(1, -1), shown.map((line) => `@batch=${batch};${line}`), "history shows a reply as it was shown when it was said");
});

test("an IRC app that did not ask for message-tags sees re [N] before a reply's words", async () => {
  const { says, signedIn } = await innWithAReply();
  const merry = await signedIn("merry", "sasl");
  let mark = merry.heard.length;
  const question = await says("second breakfast?");
  await says("yes\nand elevenses", { re: question.seq });
  await settle();
  const shown = [fromPippin("second breakfast?"), fromPippin(`re [${question.seq}] yes`), fromPippin("and elevenses")];
  assert.deepEqual(merry.heardSince(mark), shown, "the number of the line answered comes once, before the reply's first words, and no tag is sent that was not asked for");

  await merry.type("PART #lobby");
  mark = merry.heard.length;
  await merry.type("JOIN #lobby");
  assert.deepEqual(merry.heardSince(mark).filter((line) => line.includes(" PRIVMSG ")), shown, "the lines shown on joining show a reply the same way");
});
