import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WORKS = { name: "works" };
const HUNT = { name: "hunt", goal: "Feed the camp before nightfall", minutes: 30, reward: "meat" };

async function innWithRegulars(of, room) {
  const call = serverOn(makeEnv({ PINTS: "true" }));
  assert.equal((await call("POST", "/api/rooms", OWNER, room)).status, 201);
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: name + of })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: me.nick, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" + of })).data };
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const step = async (who, path, body = {}) => {
    const answered = await call("POST", `/api/rooms/${room.name}/contracts${path}`, who.key, { as: who.as, ...body });
    assert.ok(answered.status < 300, `${who.nick} was refused at ${path || "proposing"}: ${JSON.stringify(answered)}`);
    return answered.data;
  };
  const proposes = async (who, title) => (await step(who, "", { title })).contract;
  const brews = async (pints) => assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints })).status, 201);
  const contracts = async () => (await call("GET", `/api/rooms/${room.name}/contracts`, OWNER)).data.contracts;
  const numberOf = async (title) => (await contracts()).find((contract) => contract.title === title).contract;
  const work = async () => Object.fromEntries((await contracts()).map(({ title, state, validated, valued_by, claimed_by, where, proof, accepted_by, cancelled_by, split, times }) => [title, { state, validated, valued_by, claimed_by, where, proof, accepted_by, cancelled_by, split, times }]));
  const worths = async () => Object.fromEntries((await contracts()).map(({ title, pints }) => [title, pints]));
  const pints = async () => {
    const { cellar, set_aside, balances } = (await call("GET", "/api/pints", OWNER)).data;
    return { cellar, set_aside, held: Object.values(balances).reduce((sum, held) => sum + held, 0) };
  };
  const board = async () => (await call("GET", `/api/rooms/${room.name}/board`, OWNER)).data;
  const everyRecord = async () => (await call("GET", `/api/rooms/${room.name}/messages?after=0&limit=200`, OWNER)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const takesIn = async (records) => (await call("POST", `/api/rooms/${room.name}/import`, OWNER, { records })).data;
  return { max, butterbur, sam, pip, step, proposes, brews, numberOf, work, worths, pints, board, everyRecord, takesIn };
}

const carry = async (from, to) => to.takesIn(await from.everyRecord());

test("a room carried to another host arrives with every contract step: values, claims, releases, proofs and rejections", async () => {
  const east = await innWithRegulars("-east", WORKS);
  const west = await innWithRegulars("-west", WORKS);
  await east.brews(20);
  await west.brews(5);

  const door = await east.proposes(east.max, "Mend the stable door");
  await east.step(east.max, `/${door}/value`, { pints: 6 });
  await east.step(east.sam, `/${door}/claim`, { at: "the stable" });
  await east.step(east.sam, `/${door}/proof`, { body: "new hinges" });

  const floor = await east.proposes(east.max, "Sweep the common room");
  await east.step(east.max, `/${floor}/value`, { pints: 2 });
  await east.step(east.sam, `/${floor}/claim`);
  await east.step(east.pip, `/${floor}/claim`);
  await east.step(east.sam, `/${floor}/release`);

  const barrels = await east.proposes(east.max, "Stack the barrels");
  await east.step(east.max, `/${barrels}/value`, { pints: 3 });
  await east.step(east.pip, `/${barrels}/claim`);
  await east.step(east.pip, `/${barrels}/proof`, { body: "stacked by the wall" });
  await east.step(east.butterbur, `/${barrels}/reject`, { body: "two are leaking" });

  const mugs = await east.proposes(east.max, "Count the mugs");
  await east.step(east.max, `/${mugs}/value`, { pints: 1 });

  assert.deepEqual(await east.pints(), { cellar: 8, set_aside: 12, held: 0 });
  assert.deepEqual(await carry(east, west), { added: 16, rejected: 0 });

  const arrived = await west.work();
  assert.deepEqual(Object.fromEntries(Object.entries(arrived).map(([title, { state, claimed_by, proof }]) => [title, { state, claimed_by, proof }])), {
    "Mend the stable door": { state: "proven", claimed_by: ["samwise-east"], proof: "new hinges" },
    "Sweep the common room": { state: "claimed", claimed_by: ["pippin-east"], proof: "" },
    "Stack the barrels": { state: "claimed", claimed_by: ["pippin-east"], proof: "" },
    "Count the mugs": { state: "open", claimed_by: [], proof: "" },
  }, "the second host lists each piece of work in the state, with the takers and the proof, that the first host holds");
  assert.deepEqual(arrived, await east.work(), "and everything else about the work is the same on both: who valued it, where it is, and when each step was made");
  assert.deepEqual(await west.pints(), { cellar: 5, set_aside: 0, held: 0 }, "work valued on another host sets aside none of this host's pints");
  assert.deepEqual(await west.worths(), { "Mend the stable door": 0, "Sweep the common room": 0, "Stack the barrels": 0, "Count the mugs": 0 }, "so here it is worth nothing until someone values it here");

  assert.deepEqual(await carry(east, west), { added: 0, rejected: 0 }, "the same records carried again are not new");
  assert.deepEqual(await west.work(), arrived, "and carrying them again changes nothing");
  assert.deepEqual(await west.pints(), { cellar: 5, set_aside: 0, held: 0 });

  await east.step(east.butterbur, `/${door}/accept`);
  assert.deepEqual(await east.pints(), { cellar: 8, set_aside: 6, held: 6 }, "the host that accepted the work paid for it once");
  assert.deepEqual(await carry(east, west), { added: 1, rejected: 0 });
  const paidElsewhere = (await west.work())["Mend the stable door"];
  assert.deepEqual([paidElsewhere.state, paidElsewhere.split], ["accepted", { "samwise-east": 6 }]);
  assert.deepEqual(await west.pints(), { cellar: 5, set_aside: 0, held: 0 }, "work paid on another host is not paid again here");

  await west.step(west.max, `/${await west.numberOf("Count the mugs")}/value`, { pints: 2 });
  assert.deepEqual(await west.pints(), { cellar: 3, set_aside: 2, held: 0 });
  await east.step(east.max, `/${mugs}/value`, { pints: 4 });
  assert.deepEqual(await carry(east, west), { added: 1, rejected: 0 });
  assert.equal((await west.worths())["Count the mugs"], 2, "a worth set on another host does not replace the worth this host set aside");
  assert.deepEqual(await west.pints(), { cellar: 3, set_aside: 2, held: 0 });

  await east.step(east.max, `/${mugs}/cancel`, { body: "no longer wanted" });
  assert.deepEqual(await carry(east, west), { added: 1, rejected: 0 });
  assert.equal((await west.work())["Count the mugs"].state, "cancelled");
  assert.deepEqual(await west.pints(), { cellar: 5, set_aside: 0, held: 0 }, "work cancelled elsewhere frees exactly what this host had set aside for it");
});

test("in a bounded room, where worth is a score and no pints move, the worth is carried too", async () => {
  const east = await innWithRegulars("-east", HUNT);
  const west = await innWithRegulars("-west", HUNT);

  const boar = await east.proposes(east.max, "Bring down a boar");
  await east.step(east.max, `/${boar}/value`, { pints: 4 });
  await east.step(east.sam, `/${boar}/claim`);
  await east.step(east.sam, `/${boar}/proof`, { body: "it is on the spit" });
  assert.deepEqual(await carry(east, west), { added: 4, rejected: 0 });

  assert.deepEqual(await west.work(), await east.work());
  assert.deepEqual(await west.worths(), { "Bring down a boar": 4 });
  assert.deepEqual(await west.pints(), { cellar: 0, set_aside: 0, held: 0 });

  await east.step(east.butterbur, `/${boar}/accept`);
  await carry(east, west);
  assert.deepEqual((await west.board()).tally, [{ name: "samwise-east", score: 4 }]);
  assert.deepEqual((await west.board()).tally, (await east.board()).tally);
});
