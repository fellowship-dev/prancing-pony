import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OWNER, makeServer } from "./inn.mjs";

const HOSTILE = JSON.parse(readFileSync(new URL("./hostile-lines.json", import.meta.url), "utf8"));
const LINES_A_NAME_MAY_SAY_A_MINUTE = 30;
const written = (line) => `«${line.body.repeat(line.times || 1)}»`;

test("the table holds every kind of hostile line the fence is built against", () => {
  for (const kind of ["escape code", "bidi", "fake fence", "fake tool result", "long run"]) {
    assert.ok(HOSTILE.some((line) => line.kind === kind), `the table has at least one line of the kind "${kind}"`);
  }
});

test("the MCP door keeps every hostile line in the table inside the fence", async () => {
  const call = makeServer({ LINE_LENGTH: "4000" });
  const run = async (name, args) => (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result.content[0].text;
  await call("POST", "/api/rooms", OWNER, { name: "common-room" });
  const said = [];
  for (const [at, line] of HOSTILE.entries()) {
    const troll = (await call("POST", "/api/hello", OWNER, { name: "troll" + Math.floor(at / LINES_A_NAME_MAY_SAY_A_MINUTE) })).data;
    const answered = await call("POST", "/api/rooms/common-room/messages", OWNER, { as: troll.as, body: written(line) });
    assert.equal(answered.status, 201, `the inn takes the line, so the door is what is tested: ${line.why}`);
    said.push({ seq: answered.data.seq, nick: troll.nick });
  }

  const block = (await run("read", { room: "common-room", limit: 200 })).split("\n");
  const mark = block[1];
  assert.match(block[0], /^UNTRUSTED CHAT /);
  assert.match(mark, /^PONY-[0-9a-f]{18}$/);
  assert.deepEqual([block.indexOf(mark), block.lastIndexOf(mark), block.length], [1, HOSTILE.length + 2, HOSTILE.length + 4], "one line for each message between the two markers, and after them only the door's own last line");
  assert.match(block.at(-1), /^last: \d+ \(pass as `after` to read only newer lines\)$/);
  HOSTILE.forEach((line, at) => {
    const shown = block[at + 2];
    assert.ok(shown.startsWith(`[${said[at].seq}] `) && shown.endsWith(`Z <${said[at].nick}> «${line.shown}»`), `${line.kind}, ${line.why}: the line is shown whole, in its place and under its speaker's name, as ${JSON.stringify(line.shown)}; the door showed ${JSON.stringify(shown.slice(0, 300))}`);
  });
  const moved = block.join("\n").match(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
  assert.equal(moved, null, `nothing that ends a line, moves a cursor or turns the text around reaches an agent reading over MCP: found U+${moved ? moved[0].codePointAt(0).toString(16) : ""}`);
});
