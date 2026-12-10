import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OWNER, makeEnv, serverOn, ircClient, settle } from "./inn.mjs";

const HOSTILE = JSON.parse(readFileSync(new URL("./hostile-lines.json", import.meta.url), "utf8"));
const ONE_PRIVMSG = /^(?:@\S+ )?:pippin!pippin@pony\.test PRIVMSG #lobby :[^\r\n\0]*$/;

async function innWithAnIrcReader() {
  const env = makeEnv({ LINE_LENGTH: "4000" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const keyOf = async (label) => (await call("POST", "/api/keys", OWNER, { label })).data.key;
  const pipKey = await keyOf("pip");
  const pip = (await call("POST", "/api/hello", pipKey, { name: "pippin" })).data;
  const reader = ircClient(env);
  const sit = async (client, name, caps) => {
    const sasl = "AUTHENTICATE " + Buffer.from(`\0${name}\0${await keyOf(name)}`).toString("base64");
    await client.type("CAP LS 302", `NICK ${name}`, `USER ${name} 0 * :${name}`, `CAP REQ :${caps}`, "AUTHENTICATE PLAIN", sasl, "CAP END", "JOIN #lobby");
  };
  await sit(reader, "merry", "sasl message-tags batch draft/chathistory");
  const says = (body) => call("POST", "/api/rooms/lobby/messages", pipKey, { as: pip.as, body });
  return { env, reader, says, sit };
}

test("every hostile line in the table, said over HTTP, reaches an IRC reader as PRIVMSG lines of pippin and nothing else", async () => {
  const { reader, says } = await innWithAnIrcReader();
  let said = 0;
  for (const [at, hostile] of HOSTILE.entries()) {
    const mark = reader.heard.length;
    const { status } = await says(`«${at}»${hostile.body.repeat(hostile.times || 1)}«${at}»`);
    await settle();
    if (status !== 201) continue;
    said += 1;
    const heard = reader.heardSince(mark);
    assert.ok(heard.length > 0, `${hostile.kind} (${hostile.why}): a line that was said reached the reader as nothing`);
    for (const line of heard) {
      assert.match(line, ONE_PRIVMSG, `${hostile.kind} (${hostile.why}): the reader must see one PRIVMSG of pippin in each IRC line, not a forged line or command: ${JSON.stringify(line.slice(0, 160))}`);
    }
  }
  assert.ok(said > HOSTILE.length / 2, `${said} of ${HOSTILE.length} hostile lines were said; the test proves nothing if the room turned most of them away`);
});

test("the same lines shown again when an IRC reader joins and asks for history stay as PRIVMSG lines of pippin", async () => {
  const { env, says, sit } = await innWithAnIrcReader();
  let said = 0;
  for (const [at, hostile] of HOSTILE.entries()) {
    const { status } = await says(`«${at}»${hostile.body.repeat(hostile.times || 1)}«${at}»`);
    if (status === 201) said += 1;
  }
  await settle();
  assert.ok(said > HOSTILE.length / 2, `${said} of ${HOSTILE.length} hostile lines were said`);

  const late = ircClient(env);
  const mark = late.heard.length;
  await sit(late, "frodo", "sasl message-tags batch draft/chathistory");
  await late.type("CHATHISTORY LATEST #lobby * 200");
  const shown = late.heardSince(mark).filter((line) => line.includes(" PRIVMSG "));
  assert.ok(shown.length >= said, `history showed ${shown.length} PRIVMSG lines for ${said} lines said`);
  for (const line of shown) assert.match(line, ONE_PRIVMSG, `history must not forge a line or command: ${JSON.stringify(line.slice(0, 160))}`);
});
