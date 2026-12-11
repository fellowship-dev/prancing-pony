import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";
import { openInn, relayOnce } from "./client-helpers.mjs";

const WORKS = "works";
const GONE = "(this message was deleted)";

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
  const deletes = (who, line) => call("POST", `/api/rooms/${WORKS}/messages/${line}/delete`, who.key, { as: who.as });
  const lines = async () => (await call("GET", `/api/rooms/${WORKS}/messages?limit=200`, OWNER)).data.messages;
  const stepLine = async (kind, contract) => (await lines()).find((m) => m.kind === kind && (kind === "propose" ? m.seq === contract : JSON.parse(m.ref).contract === contract));
  const contracts = async () => (await call("GET", `/api/rooms/${WORKS}/contracts`, OWNER)).data.contracts;
  const kept = () => JSON.stringify(env.ROOMS.get(env.ROOMS.idFromName(WORKS)).ctx.storage.sql.exec("SELECT * FROM messages").toArray());
  const takenUpTo = async (title, proof) => {
    const job = await work(sam, "", { title });
    await work(nob, `/${job.contract}/value`, { pints: 3 });
    await work(pip, `/${job.contract}/claim`, { at: "branch mend-the-gate" });
    if (proof) await work(pip, `/${job.contract}/proof`, { body: proof });
    return job;
  };
  return { call, nob, sam, pip, work, deletes, lines, stepLine, contracts, kept, takenUpTo };
}

const asTheBoardShows = ({ id, state, title, proof, claimed_by, where }) => ({ id, state, title, proof, claimed_by, where });

test("the one who gave a proof deletes its line: its words go, and the work stays proven, taken and worth what it was", async () => {
  const inn = await innOver(makeEnv({ PINTS: "true" }));
  const job = await inn.takenUpTo("Mend the gate", "the gate swings on brass hinges");
  const proofLine = await inn.stepLine("proof", job.id);

  const refused = await inn.deletes(inn.sam, proofLine.seq);
  assert.equal(refused.status, 403, "a step is deleted by its author or a moderator, not by anyone else");

  const deleted = await inn.deletes(inn.pip, proofLine.seq);
  assert.deepEqual([deleted.status, deleted.data.deleted, deleted.data.by], [200, proofLine.seq, "pippin"], "the one who gave the proof deletes its line");

  const [shown] = await inn.contracts();
  assert.deepEqual([shown.state, shown.pints, shown.claimed_by, shown.proof], ["proven", 3, ["pippin"], GONE], "the work is still proven, worth its pints and taken by the same name; its proof reads as deleted");
  const read = (await inn.lines()).find((m) => m.seq === proofLine.seq);
  assert.deepEqual([read.kind, read.body, Boolean(read.deleted), JSON.parse(read.ref).proof], ["proof", "", true, GONE], "a read shows the step as deleted, with its words gone");
  assert.doesNotMatch(inn.kept(), /brass hinges/, "and the room keeps none of its words");

  const proposal = await inn.deletes(inn.nob, job.contract);
  assert.equal(proposal.status, 200, "a moderator deletes another's proposal");
  const [after] = await inn.contracts();
  assert.deepEqual([after.state, after.title, after.pints], ["proven", GONE, 3], "the work keeps its state and worth and its title reads as deleted");
  assert.equal(after.where.pippin, "branch mend-the-gate", "a step not deleted keeps its words");
  const proposalRead = await inn.stepLine("propose", job.contract);
  assert.deepEqual([proposalRead.body, JSON.parse(proposalRead.ref).title], ["", GONE], "the title is gone from the proposal's line");

  const edited = await inn.call("POST", `/api/rooms/${WORKS}/messages/${(await inn.stepLine("claim", job.id)).seq}/edit`, inn.pip.key, { as: inn.pip.as, body: "elsewhere" });
  assert.equal(edited.status, 409, "a step of work is still not edited");
});

test("a host that never held a deleted step takes what it did from the deletion, and a host that held it erases its words, so both read the work alike", async (t) => {
  const here = await openInn(t, { PINTS: "true" });
  const there = await openInn(t, { PINTS: "true" });
  const atHere = await innOver(here.env);
  const atThere = { contracts: async () => (await serverOn(there.env)("GET", `/api/rooms/${WORKS}/contracts`, OWNER)).data.contracts, kept: () => JSON.stringify(there.env.ROOMS.get(there.env.ROOMS.idFromName(WORKS)).ctx.storage.sql.exec("SELECT * FROM messages").toArray()) };
  assert.equal((await serverOn(there.env)("POST", "/api/rooms", OWNER, { name: WORKS })).status, 201);

  const carriedFirst = await atHere.takenUpTo("Mend the gate", "");
  const neverCarried = await atHere.takenUpTo("Thatch the roof", "");
  await atHere.deletes(atHere.sam, neverCarried.contract);
  assert.equal((await relayOnce(here, there)).code, 0);

  await atHere.work(atHere.pip, `/${carriedFirst.contract}/proof`, { body: "the gate swings on brass hinges" });
  await atHere.work(atHere.pip, `/${neverCarried.contract}/proof`, { body: "new straw laid" });
  const proofOfTheCarried = await atHere.stepLine("proof", carriedFirst.id);
  assert.equal((await relayOnce(here, there)).code, 0);
  assert.match(atThere.kept(), /new straw laid/, "the second proof was carried before it was deleted");

  await atHere.deletes(atHere.pip, proofOfTheCarried.seq);
  await atHere.deletes(atHere.pip, (await atHere.stepLine("proof", neverCarried.id)).seq);
  const thirdJob = await atHere.takenUpTo("Sweep the yard", "the yard is swept clean");
  await atHere.deletes(atHere.pip, (await atHere.stepLine("proof", thirdJob.id)).seq);
  const relayed = await relayOnce(here, there);
  assert.deepEqual([relayed.code, relayed.err], [0, ""], "the relay hands nothing the other host refuses");

  const byId = (list) => list.map(asTheBoardShows).sort((one, other) => one.id.localeCompare(other.id));
  const shownHere = byId(await atHere.contracts());
  assert.deepEqual(shownHere.map(({ state, proof }) => [state, proof]), [["proven", GONE], ["proven", GONE], ["proven", GONE]]);
  assert.deepEqual(byId(await atThere.contracts()), shownHere, "each work reads the same on both hosts: state, title, proof, takers and where");
  assert.doesNotMatch(atThere.kept(), /brass hinges|new straw|swept clean/, "and the other host keeps none of the deleted words");
});
