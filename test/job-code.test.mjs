import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, readThroughTheFence, serverOn } from "./inn.mjs";

const WORKS = "works";
const STEPS = ["value", "claim", "release", "proof", "accept", "reject", "cancel"];
const TOOL_OF = { value: "value", claim: "claim", release: "release", proof: "prove", accept: "accept", reject: "reject", cancel: "cancel" };
const SHARED = "a1b2c3d4";
const idStarting = (start, fill) => start + fill.repeat(64 - start.length);

async function innWithWork(side = "") {
  const env = makeEnv({ PINTS: "true" });
  const call = serverOn(env);
  assert.equal((await call("POST", "/api/rooms", OWNER, { name: WORKS })).status, 201);
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: name + side })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: me.nick, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const sam = await seat("sam", "samwise");
  await call("POST", "/api/pints/brew", OWNER, { pints: 40 });
  const at = (who, path, body = {}) => call("POST", `/api/rooms/${WORKS}/contracts${path}`, who.key, { as: who.as, ...body });
  const tool = async (who, name, args = {}) => {
    const result = (await call("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { room: WORKS, as: who.as, ...args } } })).data.result;
    const text = result.content[0].text;
    return result.isError ? { refused: text } : readThroughTheFence(text);
  };
  const proposes = async (title) => (await at(sam, "", { title })).data;
  const jobs = async () => (await call("GET", `/api/rooms/${WORKS}/contracts`, OWNER)).data.contracts;
  const job = async (id) => (await jobs()).find((found) => found.id === id);
  const room = env.ROOMS.get(WORKS);
  const directory = env.DIRECTORY.get("directory");
  const renamed = async (found, id) => {
    room.sql.exec("UPDATE contracts SET id = ? WHERE seq = ?", id, found.line);
    return job(id);
  };
  const says = (body) => call("POST", `/api/rooms/${WORKS}/messages`, sam.key, { as: sam.as, body });
  const everyRecord = async () => (await call("GET", `/api/rooms/${WORKS}/messages?after=0&limit=200`, OWNER)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const takesIn = async (records) => assert.equal((await call("POST", `/api/rooms/${WORKS}/import`, OWNER, { records })).data.rejected, 0);
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  return { call, at, tool, nob, butterbur, sam, proposes, jobs, job, renamed, says, everyRecord, takesIn, tally, room, directory };
}

const walkedBy = (inn) => [
  [inn.nob, "value", { pints: 4 }, "open"],
  [inn.sam, "claim", {}, "claimed"],
  [inn.sam, "release", {}, "open"],
  [inn.sam, "claim", {}, "claimed"],
  [inn.sam, "proof", { body: "new hinges" }, "proven"],
  [inn.butterbur, "reject", { body: "the latch" }, "claimed"],
  [inn.sam, "proof", { body: "latch and hinges" }, "proven"],
  [inn.butterbur, "accept", {}, "accepted"],
];

test("every answer that gives a job gives its code: the first 8 characters of its id", async () => {
  const inn = await innWithWork();
  const proposed = await inn.proposes("Mend the stable door");
  assert.match(proposed.id, /^[0-9a-f]{64}$/);
  assert.equal(proposed.code, proposed.id.slice(0, 8), "the answer to a proposal carries the code");
  assert.equal(typeof proposed.line, "number", "and the number of the line it was proposed on");
  assert.deepEqual((await inn.jobs()).map((found) => found.code), [proposed.code], "the list carries it");
  assert.equal((await inn.tool(inn.sam, "contracts")).contracts[0].code, proposed.code, "and so does the list through the MCP door");
  assert.equal((await inn.tool(inn.sam, "propose", { title: "Sweep the yard" })).code.length, 8, "and a proposal made through the MCP door");
  for (const [who, step, body] of walkedBy(inn)) {
    const answered = await inn.at(who, `/${proposed.code}/${step}`, body);
    assert.deepEqual([step, answered.status, answered.data.code], [step, 200, proposed.code], "each step's answer carries the code");
  }
});

test("each of the seven steps is taken by the job's code over HTTP, and by the MCP tools", async () => {
  const inn = await innWithWork();
  const overHttp = await inn.proposes("Mend the stable door");
  for (const [who, step, body, state] of walkedBy(inn)) {
    const answered = await inn.at(who, `/${overHttp.code}/${step}`, body);
    assert.deepEqual([step, answered.status, answered.data.state, answered.data.id], [step, 200, state, overHttp.id]);
  }
  const cancelled = await inn.proposes("Dig a second well");
  const ended = await inn.at(inn.nob, `/${cancelled.code}/cancel`, { body: "one well is enough" });
  assert.deepEqual([ended.status, ended.data.state, ended.data.id], [200, "cancelled", cancelled.id]);

  const overMcp = await inn.proposes("Thatch the roof");
  for (const [who, step, body, state] of walkedBy(inn)) {
    const answered = await inn.tool(who, TOOL_OF[step], { contract: overMcp.code, ...body });
    assert.deepEqual([step, answered.state, answered.id], [step, state, overMcp.id]);
  }
  const dropped = await inn.proposes("Paint the sign");
  assert.deepEqual((await inn.tool(inn.nob, "cancel", { contract: dropped.code })).state, "cancelled");
  assert.deepEqual(await inn.tally(), { unit: "pints", cellar: 32, set_aside: 0, balances: { samwise: 8 } }, "work taken and judged by code is paid");
});

test("the whole id names the job too", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  assert.equal((await inn.at(inn.sam, `/${door.id}/claim`)).data.state, "claimed");
  assert.equal((await inn.tool(inn.sam, "release", { contract: door.id })).state, "proposed");
});

const WHO_TAKES = (inn) => [[inn.nob, "value"], [inn.sam, "claim"], [inn.sam, "release"], [inn.sam, "proof"], [inn.butterbur, "accept"], [inn.butterbur, "reject"], [inn.nob, "cancel"]];

test("a number names no job at any of the seven doors or tools, whoever asks and however it is written, and nothing changes", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  await inn.at(inn.nob, `/${door.code}/value`, { pints: 4 });
  await inn.at(inn.sam, `/${door.code}/claim`);
  await inn.at(inn.sam, `/${door.code}/proof`, { body: "new hinges" });
  const before = await inn.jobs();
  const linesBefore = (await inn.everyRecord()).length;
  const tallyBefore = await inn.tally();
  const said = { pints: 2, body: "x" };
  for (const [who, step] of WHO_TAKES(inn)) {
    for (const written of [String(door.line), String(door.line).padStart(7, "0"), "9999"]) {
      const answered = await inn.at(who, `/${written}/${step}`, said);
      assert.deepEqual([step, written, answered.status, answered.data], [step, written, 404, { error: "not found" }], "a number in the address is no door");
      assert.equal((await inn.tool(who, TOOL_OF[step], { contract: written, ...said })).refused, "no such contract", `${step} by the number ${written} written as text`);
    }
    assert.equal((await inn.tool(who, TOOL_OF[step], { contract: door.line, ...said })).refused, "no such contract", `${step} by a JSON number`);
    assert.equal((await inn.tool(who, TOOL_OF[step], { contract: 12345678, ...said })).refused, "no such contract", `${step} by a JSON number of 8 digits`);
    assert.equal((await inn.tool(who, TOOL_OF[step], said)).refused, "no such contract", `${step} with no job named`);
  }
  assert.deepEqual(await inn.jobs(), before, "no job changed");
  assert.equal((await inn.everyRecord()).length, linesBefore, "no line was written");
  assert.deepEqual(await inn.tally(), tallyBefore, "and no pint moved");
});

test("every answer that gives a job gives line, the number of the line it was proposed on, and no field named contract", async () => {
  const inn = await innWithWork();
  const after = (await inn.says("the ponies are fed")).data.seq + 1;
  const proposed = await inn.proposes("Mend the stable door");
  const shape = (found) => [found.line, "contract" in found];
  assert.deepEqual(shape(proposed), [after, false], "the answer to a proposal");
  assert.deepEqual((await inn.jobs()).map(shape), [[after, false]], "the list");
  assert.deepEqual((await inn.tool(inn.sam, "contracts")).contracts.map(shape), [[after, false]], "the list through the MCP door");
  assert.deepEqual(shape(await inn.tool(inn.sam, "propose", { title: "Sweep the yard" })), [after + 1, false], "a proposal made through the MCP door");
  for (const [who, step, body] of walkedBy(inn)) {
    assert.deepEqual([step, ...shape((await inn.at(who, `/${proposed.code}/${step}`, body)).data)], [step, after, false], "each step's answer over HTTP");
  }
  const thatch = await inn.proposes("Thatch the roof");
  for (const [who, step, body] of walkedBy(inn)) {
    assert.deepEqual([step, ...shape(await inn.tool(who, TOOL_OF[step], { contract: thatch.code, ...body }))], [step, thatch.line, false], "each step's answer through the MCP door");
  }
});

test("the line the inn writes for each step names the job by its code, and by a longer code where two jobs share 8 characters at that step", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  for (const [who, step, body] of walkedBy(inn)) await inn.at(who, `/${door.code}/${step}`, body);
  const well = await inn.proposes("Dig a second well");
  await inn.at(inn.nob, `/${well.code}/cancel`, { body: "one well is enough" });
  const paint = await inn.proposes("Paint the sign");
  await inn.at(inn.sam, `/${paint.code}/claim`);
  await inn.at(inn.sam, `/${paint.code}/proof`, { body: "one coat" });
  await inn.at(inn.sam, `/${paint.code}/proof`, { body: "two coats" });
  await inn.at(inn.nob, `/${paint.code}/cancel`);
  const stepLines = (await inn.everyRecord()).filter((record) => record.kind && record.kind !== "say" && record.kind !== "propose").map((record) => record.body);
  assert.deepEqual(stepLines, [
    `🍺 job ${door.code} is worth 4 pints: Mend the stable door`,
    `🙋 takes job ${door.code}: Mend the stable door`,
    `🤲 lets job ${door.code} go: Mend the stable door`,
    `🙋 takes job ${door.code}: Mend the stable door`,
    `✅ proof for job ${door.code}: new hinges`,
    `↩️ sends job ${door.code} back: the latch`,
    `✅ proof for job ${door.code}: latch and hinges`,
    `🏁 accepts job ${door.code}: 4 pints to samwise`,
    `🚫 cancels job ${well.code}: one well is enough`,
    `🙋 takes job ${paint.code}: Paint the sign`,
    `✅ proof for job ${paint.code}: one coat`,
    `✏️ rewords the proof for job ${paint.code}: two coats`,
    `🚫 cancels job ${paint.code}`,
  ]);

  await inn.renamed(await inn.proposes("Feed the ponies"), idStarting(SHARED, "0"));
  await inn.renamed(await inn.proposes("Sweep the yard"), idStarting(SHARED, "1"));
  assert.equal((await inn.at(inn.sam, `/${SHARED}1/claim`)).status, 200);
  assert.equal((await inn.everyRecord()).at(-1).body, `🙋 takes job ${SHARED}1: Sweep the yard`);
});

test("a code that two jobs share is refused with 409 at every step, over HTTP and MCP, and neither job changes", async () => {
  const inn = await innWithWork();
  await inn.renamed(await inn.proposes("Mend the stable door"), idStarting(SHARED, "0"));
  const other = await inn.renamed(await inn.proposes("Sweep the yard"), idStarting(SHARED, "1"));
  const one = await inn.job(idStarting(SHARED, "0"));
  const alone = await inn.proposes("Feed the ponies");
  assert.deepEqual([one.code, other.code], [SHARED + "0", SHARED + "1"], "each of two jobs that share 8 characters has the shortest longer code that is its own");
  assert.equal((await inn.job(alone.id)).code, alone.id.slice(0, 8), "and a job that shares none keeps 8");

  const before = await inn.jobs();
  const asked = "more than one job here starts with a1b2c3d4: give more characters";
  for (const who of [inn.nob, inn.butterbur, inn.sam]) {
    for (const step of STEPS) {
      const body = { pints: 2, body: "x" };
      const answered = await inn.at(who, `/${SHARED}/${step}`, body);
      if (answered.status !== 403) assert.deepEqual([step, answered.status, answered.data.error], [step, 409, asked]);
      const told = await inn.tool(who, TOOL_OF[step], { contract: SHARED, ...body });
      if (!/ tag; /.test(told.refused)) assert.deepEqual([step, told.refused], [step, asked]);
    }
  }
  for (const [who, step] of [[inn.nob, "value"], [inn.sam, "claim"], [inn.sam, "release"], [inn.sam, "proof"], [inn.butterbur, "accept"], [inn.butterbur, "reject"], [inn.nob, "cancel"]]) {
    const answered = await inn.at(who, `/${SHARED}/${step}`, { pints: 2, body: "x" });
    assert.deepEqual([step, answered.status, answered.data.error], [step, 409, asked], "whoever may take the step is told to give more");
    assert.equal((await inn.tool(who, TOOL_OF[step], { contract: SHARED, pints: 2, body: "x" })).refused, asked);
  }
  assert.deepEqual(await inn.jobs(), before, "no job changed");

  assert.equal((await inn.at(inn.sam, `/${other.code}/claim`)).data.id, other.id, "one more character names one of them");
  assert.deepEqual([(await inn.job(one.id)).state, (await inn.job(other.id)).state], ["proposed", "claimed"]);
});

test("a code is taken in capitals and with a leading # through the MCP door, 8 digits are a code and not a line's number, and 7 hex letters are no job's name", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  assert.equal((await inn.tool(inn.sam, "claim", { contract: "#" + door.code.toUpperCase() })).id, door.id);
  assert.equal((await inn.tool(inn.sam, "release", { contract: door.code.toUpperCase() })).state, "proposed");
  assert.equal((await inn.at(inn.sam, `/${door.code.toUpperCase()}/claim`)).data.id, door.id, "capitals in an address too");

  const digits = String(door.line).padStart(8, "0");
  const yard = await inn.renamed(await inn.proposes("Sweep the yard"), idStarting(digits, "e"));
  assert.equal(yard.code, digits);
  assert.equal((await inn.at(inn.sam, `/${digits}/claim`)).data.id, yard.id, "8 digits name the job whose id starts with them");
  assert.equal((await inn.tool(inn.sam, "release", { contract: digits })).id, yard.id);
  assert.deepEqual([(await inn.job(door.id)).claimed_by, (await inn.job(yard.id)).claimed_by], [["samwise"], []], "and not the job with that number");

  assert.deepEqual((await inn.tool(inn.sam, "claim", { contract: "abcdefa" })).refused, "no such contract");
  assert.equal((await inn.at(inn.sam, "/abcdefa/claim")).status, 404);
  assert.deepEqual((await inn.tool(inn.sam, "claim", { contract: "not-a-job" })).refused, "no such contract");
  const noSuch = await inn.at(inn.sam, "/abcdefab/claim");
  assert.deepEqual([noSuch.status, noSuch.data.error], [404, "no such contract"], "a code no job here has is answered 404");
});

test("a job carried to another host has the same code there on another line, and a claim by that code there takes the same job", async () => {
  const west = await innWithWork("-west");
  const east = await innWithWork("-east");
  await west.says("the ponies are fed");
  await west.says("the bread is rising");
  const onEast = await east.proposes("Mend the stable door");
  await west.takesIn(await east.everyRecord());
  const onWest = await west.job(onEast.id);
  assert.equal(onWest.code, onEast.code, "one code on both hosts");
  assert.notEqual(onWest.line, onEast.line, "though it was proposed on another line of each host");
  const taken = await west.at(west.sam, `/${onEast.code}/claim`);
  assert.deepEqual([taken.status, taken.data.id, taken.data.claimed_by], [200, onEast.id, ["samwise-west"]]);
  await east.takesIn(await west.everyRecord());
  assert.deepEqual((await east.job(onEast.id)).claimed_by, ["samwise-west"], "and the host it came from reads that claim on the same job");
});

test("the inn keeps who took a job, and whose work waits to be judged, under the job's whole id", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  const kept = (table) => inn.directory.sql.exec(`SELECT * FROM ${table}`).toArray().map((row) => ({ ...row }));
  await inn.at(inn.nob, `/${door.code}/value`, { pints: 4 });
  await inn.at(inn.sam, `/${door.code}/claim`);
  assert.deepEqual([kept("job_claims"), kept("contract_claims")], [[{ room: WORKS, job: door.id, nick: "samwise", holder: "sam" }], []]);
  await inn.at(inn.sam, `/${door.code}/proof`, { body: "new hinges" });
  assert.deepEqual([kept("jobs_awaiting_judgement"), kept("awaiting_judgement")], [[{ room: WORKS, job: door.id, holder: "sam" }], []]);
  await inn.at(inn.butterbur, `/${door.code}/reject`, { body: "the latch" });
  assert.deepEqual(kept("jobs_awaiting_judgement"), [], "a judgement clears it");
  await inn.at(inn.sam, `/${door.code}/release`);
  assert.deepEqual(kept("job_claims"), [], "and letting go clears the claim");
});

test("a claim and a wait for judgement kept by number before jobs had codes still pay and still clear, named by code", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  const ledger = inn.directory.sql;
  const count = (table) => ledger.exec(`SELECT COUNT(*) AS held FROM ${table}`).toArray()[0].held;
  await inn.at(inn.nob, `/${door.code}/value`, { pints: 4 });
  await inn.at(inn.sam, `/${door.code}/claim`);
  await inn.at(inn.sam, `/${door.code}/proof`, { body: "new hinges" });
  ledger.exec("DELETE FROM job_claims");
  ledger.exec("DELETE FROM jobs_awaiting_judgement");
  ledger.exec("INSERT INTO contract_claims (room, contract, nick, holder) VALUES (?, ?, ?, ?)", WORKS, door.line, "samwise", "sam");
  ledger.exec("INSERT INTO awaiting_judgement (room, contract, holder) VALUES (?, ?, ?)", WORKS, door.line, "sam");
  const accepted = await inn.at(inn.butterbur, `/${door.code}/accept`);
  assert.deepEqual([accepted.status, accepted.data.state], [200, "accepted"]);
  assert.deepEqual((await inn.tally()).balances, { samwise: 4 }, "the key on the old row is paid");
  assert.equal(count("awaiting_judgement"), 0, "and the old wait is cleared");

  const yard = await inn.proposes("Sweep the yard");
  await inn.at(inn.sam, `/${yard.code}/claim`);
  ledger.exec("DELETE FROM job_claims");
  ledger.exec("INSERT INTO contract_claims (room, contract, nick, holder) VALUES (?, ?, ?, ?)", WORKS, yard.line, "samwise", "sam");
  assert.equal((await inn.at(inn.sam, `/${yard.code}/release`)).status, 200);
  assert.equal(count("contract_claims"), 1, "letting go by code clears the old claim, and leaves the finished job's");
});

test("work judged on another host and carried in clears the wait kept here under the job's id", async () => {
  const west = await innWithWork("-west");
  const east = await innWithWork("-east");
  const door = await east.proposes("Mend the stable door");
  await west.says("the ponies are fed");
  await west.takesIn(await east.everyRecord());
  await west.at(west.nob, `/${door.code}/value`, { pints: 4 });
  await west.at(west.sam, `/${door.code}/claim`);
  await west.at(west.sam, `/${door.code}/proof`, { body: "new hinges" });
  const waiting = () => west.directory.sql.exec("SELECT job FROM jobs_awaiting_judgement").toArray().map((row) => row.job);
  assert.deepEqual(waiting(), [door.id]);
  await east.takesIn(await west.everyRecord());
  assert.equal((await east.at(east.nob, `/${door.code}/cancel`, { body: "no need" })).status, 200);
  await west.takesIn(await east.everyRecord());
  assert.equal((await west.job(door.id)).state, "cancelled");
  assert.deepEqual(waiting(), [], "the wait is cleared by the id the carry gave");
});

const MAY_TAKE = (inn) => [[inn.nob, "value"], [inn.sam, "claim"], [inn.sam, "release"], [inn.sam, "proof"], [inn.butterbur, "accept"], [inn.butterbur, "reject"], [inn.nob, "cancel"]];
const NO_SUCH = { refused: "no such contract" };
const proposedOnLine = async (inn, found, number) => {
  inn.room.sql.exec("UPDATE contracts SET seq = ? WHERE seq = ?", number, found.line);
  const now = await inn.job(found.id);
  assert.equal(now.line, number);
  return now;
};

test("a JSON number of 8 digits or more through the MCP door is refused at every step, though a job here was proposed on that line and though a job's id starts with those digits, and the same digits as text name the job whose id starts so", async () => {
  const inn = await innWithWork();
  const numbered = await proposedOnLine(inn, await inn.proposes("Mend the stable door"), 12345678);
  const yard = await inn.proposes("Sweep the yard");
  assert.equal((await inn.tool(inn.nob, "value", { contract: yard.code, pints: 2 })).state, "open");
  const before = await inn.jobs();
  assert.deepEqual(await inn.tool(inn.sam, "claim", { contract: "abcdefab" }), NO_SUCH, "what an unknown code is told");
  for (const named of [12345678, 123456789012, 1e21]) {
    for (const [who, step] of MAY_TAKE(inn)) {
      assert.deepEqual([named, step, await inn.tool(who, TOOL_OF[step], { contract: named, pints: 2, body: "x" })], [named, step, NO_SUCH]);
    }
  }
  assert.deepEqual(await inn.tool(inn.sam, "claim", { contract: "12345678" }), NO_SUCH, "and the same digits as text, while no job's id starts with them");
  assert.equal((await inn.at(inn.sam, "/12345678/claim")).status, 404, "and in an address");
  assert.deepEqual(await inn.jobs(), before, "no job changed, not the one proposed on line 12345678 nor any other");

  const coded = await inn.renamed(yard, idStarting("12345678", "e"));
  const withACode = await inn.jobs();
  for (const [who, step] of MAY_TAKE(inn)) {
    assert.deepEqual([step, await inn.tool(who, TOOL_OF[step], { contract: 12345678, pints: 2, body: "x" })], [step, NO_SUCH], "once a job's id starts with those digits, the JSON number is still refused");
  }
  assert.deepEqual(await inn.jobs(), withACode, "and no job changed");
  assert.equal((await inn.tool(inn.sam, "claim", { contract: "12345678" })).id, coded.id, "the same digits as text are that job's code");
  assert.deepEqual([(await inn.job(numbered.id)).claimed_by, (await inn.job(coded.id)).claimed_by], [[], ["samwise"]], "and not the job proposed on line 12345678");
});

test("a JSON number of 1 to 7 digits through the MCP door is refused, though a job here was proposed on that line, and so are those digits as text; 8 digits as text name the job whose id starts with them", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  assert.deepEqual(await inn.tool(inn.sam, "claim", { contract: door.line }), NO_SUCH, "the number of the line the inn proposed it on");
  const yard = await proposedOnLine(inn, await inn.proposes("Sweep the yard"), 1234567);
  assert.deepEqual(await inn.tool(inn.sam, "claim", { contract: 1234567 }), NO_SUCH, "seven digits");
  assert.deepEqual(await inn.tool(inn.sam, "claim", { contract: "1234567" }), NO_SUCH, "seven digits as text");
  assert.equal((await inn.at(inn.sam, "/1234567/claim")).status, 404, "and in an address");

  const ponies = await inn.renamed(await inn.proposes("Feed the ponies"), idStarting("76543210", "e"));
  assert.equal(ponies.code, "76543210");
  assert.deepEqual(await inn.tool(inn.sam, "claim", { contract: 7654321 }), NO_SUCH, "seven digits that start a job's id");
  assert.deepEqual(await inn.tool(inn.sam, "claim", { contract: 76543210 }), NO_SUCH, "the eight digits of its code as a JSON number");
  assert.deepEqual([(await inn.job(door.id)).claimed_by, (await inn.job(yard.id)).claimed_by, (await inn.job(ponies.id)).claimed_by], [[], [], []], "no job was taken");
  assert.equal((await inn.tool(inn.sam, "claim", { contract: "76543210" })).id, ponies.id, "the same eight digits as text");
  assert.deepEqual([(await inn.job(door.id)).claimed_by, (await inn.job(yard.id)).claimed_by, (await inn.job(ponies.id)).claimed_by], [[], [], ["samwise"]]);
});

test("zero, a negative number and a number that is not whole are no job's name through the MCP door, at any step", async () => {
  const inn = await innWithWork();
  const door = await inn.proposes("Mend the stable door");
  assert.equal((await inn.tool(inn.nob, "value", { contract: door.code, pints: 2 })).state, "open");
  const before = await inn.jobs();
  for (const named of [0, -1, -door.line, door.line + 0.5, -12345678]) {
    for (const [who, step] of MAY_TAKE(inn)) {
      assert.deepEqual([named, step, await inn.tool(who, TOOL_OF[step], { contract: named, pints: 2, body: "x" })], [named, step, NO_SUCH]);
    }
  }
  assert.deepEqual(await inn.jobs(), before, "no job changed");
});
