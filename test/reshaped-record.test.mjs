import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { OWNER, makeServer } from "./inn.mjs";

const ROOM = "stable";

async function threeTrueRecordsOfTwoLines() {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: ROOM });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const does = async (who, path, body) => {
    const { status, data } = await call("POST", `/api/rooms/${ROOM}${path}`, who.key, { as: who.as, ...body });
    assert.ok(status < 300, `${path} was answered ${status}: ${JSON.stringify(data)}`);
    return data;
  };
  const first = (await does(sam, "/messages", { body: "second breakfast\nis served" })).seq;
  await does(pip, "/messages", { body: "and elevenses\nafter", re: first });
  const door = (await does(max, "/contracts", { title: "Mend the stable door" })).contract;
  await does(sam, `/contracts/${door}/claim`, {});
  await does(sam, `/contracts/${door}/proof`, { body: "the door shuts\nsee the yard side" });
  const { messages } = (await call("GET", `/api/rooms/${ROOM}/messages?after=0&limit=200`, OWNER)).data;
  const records = messages.map(({ kind = "say", ts, nick, body, ref = "", id, sig }) => ({ kind, ts, nick, body, ref, id, sig }));
  return { line: records.find((r) => r.kind === "say" && !r.ref), reply: records.find((r) => r.kind === "say" && r.ref), step: records.find((r) => r.kind === "proof") };
}

const split = (body) => [body.slice(0, body.indexOf("\n")), body.slice(body.indexOf("\n") + 1)];
const RESHAPED = {
  "the first line of its words moved into what it points at": (r, [first, rest]) => ({ ...r, ref: r.ref + "\n" + first, body: rest }),
  "what it points at moved into its kind": (r, [first, rest]) => ({ ...r, kind: r.kind + "\n" + r.ref, ref: first, body: rest }),
  "its kind moved into its name": (r, [first, rest]) => ({ ...r, nick: r.nick + "\n" + r.kind, kind: r.ref, ref: first, body: rest }),
  "the first line of its words moved into its name": (r, [first, rest]) => ({ ...r, nick: r.nick + "\n" + first, body: rest }),
};
const CASES = [
  ["reply", "the first line of its words moved into what it points at"],
  ["reply", "what it points at moved into its kind"],
  ["reply", "its kind moved into its name"],
  ["step", "the first line of its words moved into what it points at"],
  ["step", "what it points at moved into its kind"],
  ["step", "its kind moved into its name"],
  ["line", "the first line of its words moved into its name"],
];

const hashedText = ({ kind, ts, nick, body, ref }) => (kind === "say" && !ref ? ["pony1", ROOM, ts, nick, body] : ["pony2", ROOM, ts, nick, kind, ref, body]).join("\n");
const idOf = (record) => createHash("sha256").update(hashedText(record)).digest("hex");

async function takenInElsewhere(record) {
  const there = makeServer({ OWNER_TOKEN: "another-host" });
  await there("POST", "/api/rooms", "another-host", { name: ROOM });
  return (await there("POST", `/api/rooms/${ROOM}/import`, "another-host", { records: [record] })).data;
}

test("a true line, reply and contract step of two lines are each taken in by an inn that holds the same key", async () => {
  const records = await threeTrueRecordsOfTwoLines();
  for (const [which, record] of Object.entries(records)) {
    assert.equal(record.body.includes("\n"), true, `the ${which} has two lines`);
    assert.equal(idOf(record), record.id, `the ${which}'s id is the hash of its fields on lines of their own`);
    assert.deepEqual(await takenInElsewhere(record), { added: 1, rejected: 0 }, `the true ${which}`);
  }
});

for (const [which, how] of CASES) {
  test(`a copy of a signed ${which} with ${how} hashes to the same id, carries the same signature, and is refused because it is not the record the inn signed`, async () => {
    const record = (await threeTrueRecordsOfTwoLines())[which];
    const copy = RESHAPED[how](record, split(record.body));
    assert.notDeepEqual(copy, record);
    assert.equal(hashedText(copy), hashedText(record), "the copy hashes the very same text");
    assert.equal(idOf(copy), record.id);
    assert.deepEqual(await takenInElsewhere(copy), { added: 0, rejected: 1 });
  });
}
