import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WORKS = "works";
const GONE = "(this message was deleted)";
const TITLE = "Mend the stable door";

async function innOver(env) {
  const call = serverOn(env);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: WORKS })).status, 201);
  assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints: 20 })).status, 201);
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: me.nick, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const work = async (who, path = "", body = {}) => {
    const answered = await call("POST", `/api/rooms/${WORKS}/contracts${path}`, who.key, { as: who.as, ...body });
    assert.ok(answered.status < 300, `${who.nick} was refused at ${path || "proposing"}: ${JSON.stringify(answered.data)}`);
    return answered.data;
  };
  const sql = () => env.ROOMS.get(env.ROOMS.idFromName(WORKS)).ctx.storage.sql;
  const lines = async () => (await call("GET", `/api/rooms/${WORKS}/messages?limit=200`, OWNER)).data.messages;
  const stepsOf = async (job) => (await lines()).filter((m) => ["value", "claim", "release"].includes(m.kind) && JSON.parse(m.ref).contract === job.id);
  const takenAndLetGo = async () => {
    const job = await work(sam, "", { title: TITLE });
    await work(nob, `/${job.contract}/value`, { pints: 3 });
    await work(pip, `/${job.contract}/claim`);
    await work(pip, `/${job.contract}/release`);
    return job;
  };
  return { call, nob, sam, pip, sql, lines, stepsOf, takenAndLetGo };
}

test("a new worth, take or let-go line names the work by its contract number and does not carry its title", async () => {
  const inn = await innOver(makeEnv({ PINTS: "true" }));
  const job = await inn.takenAndLetGo();
  const said = (await inn.stepsOf(job)).map((m) => [m.kind, m.body]);
  assert.deepEqual(said, [["value", `🍺 contract ${job.contract} is worth 3 pints`], ["claim", `🙋 takes contract ${job.contract}`], ["release", `🤲 lets contract ${job.contract} go`]], "each line names the contract, not its title");
  assert.ok(inn.sql().exec("SELECT body FROM messages WHERE kind IN ('value', 'claim', 'release')").toArray().every(({ body }) => !body.includes(TITLE)), "and no stored step holds the title");
});

test("once a proposal is deleted, older worth, take and let-go lines that carried its title show it as deleted, and their records are kept as they were", async () => {
  const inn = await innOver(makeEnv({ PINTS: "true" }));
  const job = await inn.takenAndLetGo();
  const asOlderCodeWroteThem = { value: `🍺 contract ${job.contract} is worth 3 pints: ${TITLE}`, claim: `🙋 takes contract ${job.contract}: ${TITLE}`, release: `🤲 lets contract ${job.contract} go: ${TITLE}` };
  for (const [kind, body] of Object.entries(asOlderCodeWroteThem)) inn.sql().exec("UPDATE messages SET body = ? WHERE kind = ? AND json_extract(ref, '$.contract') = ?", body, kind, job.id);
  const kept = () => inn.sql().exec("SELECT kind, body FROM messages WHERE kind IN ('value', 'claim', 'release') ORDER BY seq").toArray().map(({ kind, body }) => [kind, body]);
  const before = kept();
  assert.deepEqual((await inn.stepsOf(job)).map((m) => m.body), Object.values(asOlderCodeWroteThem), "while the proposal stands, its older lines read as they were said");

  const deleted = await inn.call("POST", `/api/rooms/${WORKS}/messages/${job.contract}/delete`, inn.sam.key, { as: inn.sam.as });
  assert.equal(deleted.status, 200, "the one who proposed it deletes the proposal");

  const shown = await inn.stepsOf(job);
  assert.deepEqual(shown.map((m) => m.body), [`🍺 contract ${job.contract} is worth 3 pints: ${GONE}`, `🙋 takes contract ${job.contract}: ${GONE}`, `🤲 lets contract ${job.contract} go: ${GONE}`], "a read shows each older line with its title as deleted");
  assert.ok(shown.every((m) => !m.deleted), "the older lines are not themselves deleted");

  const found = await inn.call("GET", `/api/rooms/${WORKS}/search?q=${encodeURIComponent("stable door")}`, OWNER);
  assert.deepEqual(found.data.messages, [], "a search for the title finds none of them");

  const history = await inn.call("GET", `/api/rooms/${WORKS}/messages/${shown[1].seq}/history`, OWNER);
  assert.deepEqual(history.data.versions.map((v) => v.body), [`🙋 takes contract ${job.contract}: ${GONE}`], "a line's history shows the title as deleted too");

  const { data } = await inn.call("POST", "/mcp", inn.pip.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room: WORKS, as: inn.pip.as, limit: 200 } } });
  const told = JSON.stringify(data);
  assert.doesNotMatch(told, /stable door/, "the MCP read does not carry the title");
  assert.match(told, /takes contract/, "and still carries the take");

  assert.deepEqual(kept(), before, "the stored records of the older lines are left as they were signed");
});
