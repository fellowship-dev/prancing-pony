import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innWithWorkTaken() {
  const env = makeEnv({ PINTS: "true" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const merry = await seat("merry", "meriadoc");
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const balances = async () => (await call("GET", "/api/pints", OWNER)).data.balances;
  await call("POST", "/api/pints/brew", OWNER, { pints: 20 });
  const work = (await at(max, "", { title: "Mend the stable door" })).data.contract;
  await at(max, `/${work}/value`, { pints: 4 });
  await at(sam, `/${work}/claim`);
  const listed = async () => (await call("GET", "/api/rooms/works/contracts", merry.key)).data.contracts.find((c) => c.contract === work);
  const said = async () => (await call("GET", "/api/rooms/works/messages", merry.key)).data.messages.map((line) => line.body);
  const room = env.ROOMS.get(env.ROOMS.idFromName("works"));
  const justBefore = (step, crossing) => {
    const inItsTurn = room[step].bind(room);
    room[step] = async (...told) => {
      room[step] = inItsTurn;
      await crossing();
      return inItsTurn(...told);
    };
  };
  return { max, butterbur, sam, pip, merry, at, balances, work, listed, said, justBefore };
}

test("whoever gave a proof rewords it while it waits to be judged, and the list shows the latest words", async () => {
  const { butterbur, sam, at, balances, work, listed, said } = await innWithWorkTaken();
  assert.equal((await at(sam, `/${work}/proof`, { body: "done, see abc123" })).status, 200);

  const reworded = await at(sam, `/${work}/proof`, { body: "The stable door shuts and latches. Commit abc123 on main" });
  assert.deepEqual([reworded.status, reworded.data.state, reworded.data.proof], [200, "proven", "The stable door shuts and latches. Commit abc123 on main"], "a confusing proof is put right by the one who gave it, without a judge sending it back first");
  assert.equal((await listed()).proof, "The stable door shuts and latches. Commit abc123 on main", "anyone who lists the work reads the latest words");

  const lines = await said();
  assert.ok(lines.includes(`✅ proof for contract ${work}: done, see abc123`), "the first words stay in the room's record, as the line they were");
  assert.equal(lines.at(-1), `✏️ rewords the proof for contract ${work}: The stable door shuts and latches. Commit abc123 on main`, "and the rewording is a line of its own, so the room sees the proof change");

  const same = await at(sam, `/${work}/proof`, { body: "The stable door shuts and latches. Commit abc123 on main" });
  assert.deepEqual([same.status, same.data.error], [409, "those are its words already"], "the same words again add no line");

  const accepted = await at(butterbur, `/${work}/accept`);
  assert.deepEqual([accepted.status, accepted.data.proof], [200, "The stable door shuts and latches. Commit abc123 on main"], "the judge accepts the latest words, and the answer carries them");
  assert.deepEqual(await balances(), { samwise: 4 });
});

test("nobody but the one who gave a proof rewords it", async () => {
  const { butterbur, sam, pip, merry, at, work, listed } = await innWithWorkTaken();
  await at(pip, `/${work}/claim`);
  await at(pip, `/${work}/proof`, { body: "the whole door, see line 4" });

  const otherTaker = await at(sam, `/${work}/proof`, { body: "nothing to see" });
  assert.deepEqual([otherTaker.status, otherTaker.data.error], [409, "its proof is in; only the one who gave it rewords it, until it is sent back"], "another taker must not put words in the mouth of the one who proved it");
  const noTaker = await at(merry, `/${work}/proof`, { body: "I say it is done" });
  assert.deepEqual([noTaker.status, noTaker.data.error], [409, "take the contract before you prove it"], "and someone who never took the work has no say in its proof");
  assert.equal((await listed()).proof, "the whole door, see line 4", "the proof a judge reads is still the one its giver wrote");

  await at(butterbur, `/${work}/reject`, { body: "the latch still sticks" });
  assert.equal((await at(sam, `/${work}/proof`, { body: "latch fixed too" })).status, 200, "work sent back may be proven by either taker, as before");
  const firstProver = await at(pip, `/${work}/proof`, { body: "the whole door, and the latch" });
  assert.deepEqual([firstProver.status, firstProver.data.error], [409, "its proof is in; only the one who gave it rewords it, until it is sent back"], "the proof that stands now is the other taker's, so whoever gave the one sent back does not reword it");
  assert.equal((await at(sam, `/${work}/proof`, { body: "latch fixed too, commit def456" })).data.proof, "latch fixed too, commit def456");
});

test("a proof is not reworded once the work is accepted or cancelled", async () => {
  const { max, butterbur, sam, at, work, listed, said } = await innWithWorkTaken();
  await at(sam, `/${work}/proof`, { body: "new hinges" });
  assert.equal((await at(butterbur, `/${work}/accept`)).status, 200);
  const afterAccept = await at(sam, `/${work}/proof`, { body: "new hinges and a new door" });
  assert.deepEqual([afterAccept.status, afterAccept.data.error], [409, "that contract is finished"], "what was paid for is what the judge read: its words do not change afterwards");
  assert.equal((await listed()).proof, "new hinges");

  const second = (await at(max, "", { title: "Sweep the yard" })).data.contract;
  await at(sam, `/${second}/claim`);
  await at(sam, `/${second}/proof`, { body: "swept" });
  await at(max, `/${second}/cancel`);
  assert.equal((await at(sam, `/${second}/proof`, { body: "swept twice" })).status, 409, "cancelled work is finished too");
  assert.ok(!(await said()).some((line) => line.includes("rewords the proof")), "and a refused rewording leaves no line in the room");
});

test("a proof reworded while it is being accepted is not paid for on the words read before", async () => {
  const { butterbur, sam, at, balances, work, listed, justBefore } = await innWithWorkTaken();
  await at(sam, `/${work}/proof`, { body: "new hinges" });
  justBefore("accept", async () => {
    assert.equal((await at(sam, `/${work}/proof`, { body: "no hinges after all, I painted it" })).status, 200, "the taker rewords between the judge's reading and the judge's step");
  });
  const early = await at(butterbur, `/${work}/accept`);
  assert.deepEqual([early.status, early.data.error], [409, "its proof was reworded as you accepted it; read it and accept it again"], "the judge read other words than the room holds at the step, so nothing is accepted");
  assert.deepEqual([(await listed()).state, await balances()], ["proven", {}], "and nobody is paid for words the judge did not read");

  const again = await at(butterbur, `/${work}/accept`);
  assert.deepEqual([again.status, again.data.proof], [200, "no hinges after all, I painted it"], "accepted again, the judge accepts the words that stand");
});

test("a rewording that arrives as the work is accepted is refused, and the accepted words stand", async () => {
  const { butterbur, sam, at, balances, work, listed, justBefore } = await innWithWorkTaken();
  await at(sam, `/${work}/proof`, { body: "new hinges" });
  justBefore("prove", async () => {
    assert.equal((await at(butterbur, `/${work}/accept`)).status, 200, "the judge accepts between the taker's sending and the room's step");
  });
  const late = await at(sam, `/${work}/proof`, { body: "new hinges and a new door" });
  assert.deepEqual([late.status, late.data.error], [409, "that contract is finished"], "the room decides at its own step, and by then the work is accepted");
  assert.deepEqual([(await listed()).proof, await balances()], ["new hinges", { samwise: 4 }], "the words paid for are the words the judge read");
});

test("a proof reworded while it is being sent back is not sent back on the words read before", async () => {
  const { butterbur, sam, at, work, listed, justBefore } = await innWithWorkTaken();
  await at(sam, `/${work}/proof`, { body: "done" });
  justBefore("reject", async () => {
    assert.equal((await at(sam, `/${work}/proof`, { body: "The stable door shuts and latches. Commit abc123" })).status, 200);
  });
  const early = await at(butterbur, `/${work}/reject`, { body: "say what was done" });
  assert.deepEqual([early.status, early.data.error], [409, "its proof was reworded as you sent it back; read it and send it back again"], "the judge's complaint was about words that are no longer the proof");
  assert.deepEqual([(await listed()).state, (await listed()).proof], ["proven", "The stable door shuts and latches. Commit abc123"], "so the reworded proof still waits to be judged");
});
