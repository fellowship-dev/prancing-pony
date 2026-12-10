import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

const WORKS = { name: "works" };
const DOOR = "Mend the stable door";
const HINGES = "new hinges";

async function innWithRegulars(of, room) {
  const call = serverOn(makeEnv({ PINTS: "true" }));
  assert.equal((await call("POST", "/api/rooms", OWNER, room)).status, 201);
  const seatNamed = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    assert.equal(me.nick, name, `the host${of} gave the name asked for`);
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: me.nick, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" + of })).data };
  const butterbur = await seatNamed("barliman", "butterbur" + of, ["human"]);
  const nob = await seatNamed("nob", "nob" + of, ["moderator"]);
  const sam = await seatNamed("sam", "samwise" + of);
  const pippin = await seatNamed("pip", "pippin" + of);
  const step = async (who, path, body = {}) => {
    const answered = await call("POST", `/api/rooms/${room.name}/contracts${path}`, who.key, { as: who.as, ...body });
    assert.ok(answered.status < 300, `${who.nick} was refused at ${path || "proposing"}: ${JSON.stringify(answered)}`);
    return answered.data;
  };
  const proposes = async (who, title) => (await step(who, "", { title })).contract;
  const brews = async (pints) => assert.equal((await call("POST", "/api/pints/brew", OWNER, { pints })).status, 201);
  const contracts = async () => (await call("GET", `/api/rooms/${room.name}/contracts`, OWNER)).data.contracts;
  const numberOf = async (title) => (await contracts()).find((contract) => contract.title === title).contract;
  const theDoor = async () => (await contracts()).find((contract) => contract.title === DOOR);
  const theDoorAsCarried = async () => {
    const { title, proposed_by, state, validated, claimed_by, where, proof, accepted_by, cancelled_by, split, times } = await theDoor();
    return { title, proposed_by, state, validated, claimed_by, where, proof, accepted_by, cancelled_by, split, times };
  };
  const pints = async () => {
    const { cellar, set_aside, balances } = (await call("GET", "/api/pints", OWNER)).data;
    return { cellar, set_aside, taker: balances[sam.nick] ?? 0, held: Object.values(balances).reduce((sum, held) => sum + held, 0) };
  };
  const everyPint = async () => {
    const { cellar, set_aside, held } = await pints();
    return cellar + set_aside + held;
  };
  const everyRecord = async () => (await call("GET", `/api/rooms/${room.name}/messages?after=0&limit=200`, OWNER)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const recordsOf = async (...kinds) => (await everyRecord()).filter((record) => kinds.includes(record.kind));
  const takesIn = async (records) => {
    const answered = (await call("POST", `/api/rooms/${room.name}/import`, OWNER, { records })).data;
    assert.equal(answered.rejected, 0, `the host${of} rejected records its sister signed: ${JSON.stringify(answered)}`);
    return answered;
  };
  return { max, butterbur, nob, sam, pippin, seatNamed, step, proposes, brews, numberOf, theDoor, theDoorAsCarried, pints, everyPint, everyRecord, recordsOf, takesIn };
}

// The door is proposed on east and carried to west. West brews five pints and sets three aside for it.
async function theSameDoorOnTwoHosts() {
  const east = await innWithRegulars("-east", WORKS);
  const west = await innWithRegulars("-west", WORKS);
  await west.brews(5);
  const eastDoor = await east.proposes(east.max, DOOR);
  assert.deepEqual(await west.takesIn(await east.everyRecord()), { added: 1, rejected: 0 }, "the proposal is carried to the second host");
  const door = await west.numberOf(DOOR);
  await west.step(west.max, `/${door}/value`, { pints: 3 });
  return { east, west, eastDoor, door };
}

// ---------------------------------------------------------------------------
// The acceptance is carried to the host that cancelled.
// ---------------------------------------------------------------------------

const WEST_AFTER_ITS_CANCEL = { cellar: 5, set_aside: 0, taker: 0, held: 0 };
const EAST_AFTER_ITS_ACCEPT = { cellar: 3, set_aside: 0, taker: 2, held: 2 };

async function cancelledHereAndAcceptedElsewhere(cancelIsMade) {
  const { east, west, eastDoor, door } = await theSameDoorOnTwoHosts();
  const cancelsOnWest = async () => {
    await west.step(west.nob, `/${door}/cancel`, { body: "the door was sold" });
    assert.equal((await west.theDoor()).state, "cancelled", "the second host cancelled the work");
    assert.deepEqual(await west.pints(), WEST_AFTER_ITS_CANCEL, "and the three pints set aside for it there returned to its cellar");
  };
  const acceptsAndPaysOnEast = async () => {
    await east.brews(5);
    await east.step(east.max, `/${eastDoor}/value`, { pints: 2 });
    await east.step(east.sam, `/${eastDoor}/claim`, { at: "the stable" });
    await east.step(east.sam, `/${eastDoor}/proof`, { body: HINGES });
    await east.step(east.butterbur, `/${eastDoor}/accept`);
    assert.equal((await east.theDoor()).state, "accepted", "the first host accepted the work");
    assert.deepEqual(await east.pints(), EAST_AFTER_ITS_ACCEPT, "and paid its taker the two pints set aside for it there");
  };
  if (cancelIsMade === "before the acceptance") {
    await cancelsOnWest();
    await sleep(5);
    await acceptsAndPaysOnEast();
  } else {
    await acceptsAndPaysOnEast();
    await sleep(5);
    await cancelsOnWest();
  }
  const [cancel] = await west.recordsOf("cancel");
  const [accept] = await east.recordsOf("accept");
  assert.equal(cancel.ts < accept.ts, cancelIsMade === "before the acceptance", `the cancel was made ${cancelIsMade}`);
  const westHeld = await west.everyPint();
  assert.deepEqual(await west.takesIn(await east.everyRecord()), { added: 4, rejected: 0 }, "the worth, the taking, the proof and the acceptance are carried to the host that cancelled");
  return { east, west, westHeld };
}

for (const cancelIsMade of ["before the acceptance", "after the acceptance"]) {
  const told = `on a host that cancelled work ${cancelIsMade} made on another host, once that acceptance is carried in,`;

  test(`${told} the work reads accepted`, async () => {
    const { west } = await cancelledHereAndAcceptedElsewhere(cancelIsMade);
    assert.equal((await west.theDoor()).state, "accepted");
  });

  test(`${told} nobody is named as having cancelled it`, async () => {
    const { west } = await cancelledHereAndAcceptedElsewhere(cancelIsMade);
    assert.equal((await west.theDoor()).cancelled_by, "");
  });

  test(`${told} the work names the judge, the taker, the proof and the split of the host that accepted`, async () => {
    const { west } = await cancelledHereAndAcceptedElsewhere(cancelIsMade);
    const { accepted_by, claimed_by, proof, split } = await west.theDoor();
    assert.deepEqual({ accepted_by, claimed_by, proof, split }, { accepted_by: "butterbur-east", claimed_by: ["samwise-east"], proof: HINGES, split: { "samwise-east": 2 } });
  });

  test(`${told} no pints move there: the pints it had set aside stay in its cellar and it pays nobody`, async () => {
    const { west } = await cancelledHereAndAcceptedElsewhere(cancelIsMade);
    assert.deepEqual(await west.pints(), WEST_AFTER_ITS_CANCEL);
  });

  test(`${told} that host holds as many pints in all as before the carry`, async () => {
    const { west, westHeld } = await cancelledHereAndAcceptedElsewhere(cancelIsMade);
    assert.equal(westHeld, 5);
    assert.equal(await west.everyPint(), westHeld);
  });

  test(`${told} and the cancel is carried back, the host that accepted and paid moves no pints`, async () => {
    const { east, west } = await cancelledHereAndAcceptedElsewhere(cancelIsMade);
    assert.deepEqual(await east.takesIn(await west.everyRecord()), { added: 2, rejected: 0 }, "the other host's worth and its cancel are carried back");
    assert.deepEqual(await east.pints(), EAST_AFTER_ITS_ACCEPT);
  });

  test(`${told} and the cancel is carried back, both hosts read the same work`, async () => {
    const { east, west } = await cancelledHereAndAcceptedElsewhere(cancelIsMade);
    await east.takesIn(await west.everyRecord());
    assert.equal((await east.theDoor()).state, "accepted");
    assert.deepEqual(await west.theDoorAsCarried(), await east.theDoorAsCarried());
  });
}

// ---------------------------------------------------------------------------
// A step made on another host after the acceptance here is carried in.
// ---------------------------------------------------------------------------

const PAID = { cellar: 2, set_aside: 0, taker: 3, held: 3 };
const ACCEPTED_HERE = { claimed_by: ["samwise-west"], where: { "samwise-west": "the stable" }, proof: HINGES, accepted_by: "butterbur-west", split: { "samwise-west": 3 } };

async function acceptedAndPaidOnWest() {
  const { east, west, eastDoor, door } = await theSameDoorOnTwoHosts();
  await west.step(west.sam, `/${door}/claim`, { at: "the stable" });
  await west.step(west.sam, `/${door}/proof`, { body: HINGES });
  await west.step(west.butterbur, `/${door}/accept`);
  const accepted = await west.theDoor();
  assert.equal(accepted.state, "accepted", "the second host accepted the work");
  assert.deepEqual(await west.pints(), PAID, "and paid its taker the three pints set aside for it");
  const { claimed_by, where, proof, accepted_by, split } = accepted;
  assert.deepEqual({ claimed_by, where, proof, accepted_by, split }, ACCEPTED_HERE, "the work reads as it was accepted");
  await sleep(5);
  return { east, west, eastDoor, acceptedAt: accepted.times.accept };
}

const madeLaterOnEast = {
  "a taking by someone else": async ({ east, eastDoor }) => {
    await east.step(east.pippin, `/${eastDoor}/claim`, { at: "the yard" });
    return east.recordsOf("claim");
  },
  "a letting go by its taker": async ({ east, eastDoor }) => {
    const samOnEast = await east.seatNamed("sam-from-west", "samwise-west");
    await east.step(samOnEast, `/${eastDoor}/claim`, { at: "the stable" });
    await east.step(samOnEast, `/${eastDoor}/release`);
    return east.recordsOf("claim", "release");
  },
  "a sending back": async ({ east, eastDoor }) => {
    await east.step(east.sam, `/${eastDoor}/claim`);
    await east.step(east.sam, `/${eastDoor}/proof`, { body: "a coat of paint" });
    await east.step(east.butterbur, `/${eastDoor}/reject`, { body: "the hinges still squeak" });
    return east.recordsOf("reject");
  },
  "a second acceptance": async ({ east, eastDoor }) => {
    await east.brews(5);
    await east.step(east.max, `/${eastDoor}/value`, { pints: 2 });
    await east.step(east.sam, `/${eastDoor}/claim`);
    await east.step(east.sam, `/${eastDoor}/proof`, { body: "a coat of paint" });
    await east.step(east.butterbur, `/${eastDoor}/accept`);
    return east.recordsOf("accept");
  },
};

async function acceptedHereThenCarriedIn(what) {
  const hosts = await acceptedAndPaidOnWest();
  const carried = await madeLaterOnEast[what](hosts);
  assert.ok(carried.length > 0 && carried.every((record) => record.ts > hosts.acceptedAt), `${what} was made on the other host after the acceptance here`);
  assert.deepEqual(await hosts.west.takesIn(carried), { added: carried.length, rejected: 0 }, `${what} is carried in`);
  return hosts.west;
}

for (const what of Object.keys(madeLaterOnEast)) {
  const told = `when ${what} made later on another host is carried in for work accepted and paid here,`;

  test(`${told} the work stays accepted and nobody is named as having cancelled it`, async () => {
    const west = await acceptedHereThenCarriedIn(what);
    const { state, cancelled_by } = await west.theDoor();
    assert.deepEqual({ state, cancelled_by }, { state: "accepted", cancelled_by: "" });
  });

  test(`${told} the taker, the cellar and the pints set aside do not move`, async () => {
    const west = await acceptedHereThenCarriedIn(what);
    assert.deepEqual(await west.pints(), PAID);
  });

  test(`${told} its takers are still those who were paid for it`, async () => {
    const west = await acceptedHereThenCarriedIn(what);
    assert.deepEqual((await west.theDoor()).claimed_by, ACCEPTED_HERE.claimed_by);
  });

  test(`${told} where its work is found is still as it was accepted`, async () => {
    const west = await acceptedHereThenCarriedIn(what);
    assert.deepEqual((await west.theDoor()).where, ACCEPTED_HERE.where);
  });

  test(`${told} its proof is still the proof that was accepted`, async () => {
    const west = await acceptedHereThenCarriedIn(what);
    assert.equal((await west.theDoor()).proof, ACCEPTED_HERE.proof);
  });

  test(`${told} it is still accepted by the judge who accepted it here`, async () => {
    const west = await acceptedHereThenCarriedIn(what);
    assert.equal((await west.theDoor()).accepted_by, ACCEPTED_HERE.accepted_by);
  });

  test(`${told} its split is still the split that was paid here`, async () => {
    const west = await acceptedHereThenCarriedIn(what);
    assert.deepEqual((await west.theDoor()).split, ACCEPTED_HERE.split);
  });
}

// ---------------------------------------------------------------------------
// Controls: carried steps for work not finished here still apply.
// ---------------------------------------------------------------------------

test("control: a taking and a proof made on another host are carried in for work still open here, and the work reads proven by that taker", async () => {
  const { east, west, eastDoor } = await theSameDoorOnTwoHosts();
  assert.equal((await west.theDoor()).state, "open");
  await east.step(east.sam, `/${eastDoor}/claim`, { at: "the yard" });
  await east.step(east.sam, `/${eastDoor}/proof`, { body: HINGES });
  assert.deepEqual(await west.takesIn(await east.recordsOf("claim", "proof")), { added: 2, rejected: 0 });
  const { state, claimed_by, where, proof } = await west.theDoor();
  assert.deepEqual({ state, claimed_by, where, proof }, { state: "proven", claimed_by: ["samwise-east"], where: { "samwise-east": "the yard" }, proof: HINGES });
});

test("control: a taking and a proof carried in for work still open here leave its pints set aside", async () => {
  const { east, west, eastDoor } = await theSameDoorOnTwoHosts();
  await east.step(east.sam, `/${eastDoor}/claim`);
  await east.step(east.sam, `/${eastDoor}/proof`, { body: HINGES });
  await west.takesIn(await east.recordsOf("claim", "proof"));
  assert.deepEqual(await west.pints(), { cellar: 2, set_aside: 3, taker: 0, held: 0 });
});

test("control: a letting go made on another host is carried in for work taken and not yet accepted here, and the work is open again", async () => {
  const { east, west, eastDoor } = await theSameDoorOnTwoHosts();
  await east.step(east.sam, `/${eastDoor}/claim`);
  await west.takesIn(await east.recordsOf("claim"));
  assert.equal((await west.theDoor()).state, "claimed");
  await sleep(5);
  await east.step(east.sam, `/${eastDoor}/release`);
  await west.takesIn(await east.recordsOf("release"));
  const { state, claimed_by } = await west.theDoor();
  assert.deepEqual({ state, claimed_by }, { state: "open", claimed_by: [] });
});

test("control: a sending back made on another host is carried in for work proven and not yet accepted here, and its proof is gone", async () => {
  const { east, west, eastDoor } = await theSameDoorOnTwoHosts();
  await east.step(east.sam, `/${eastDoor}/claim`);
  await east.step(east.sam, `/${eastDoor}/proof`, { body: HINGES });
  await west.takesIn(await east.recordsOf("claim", "proof"));
  assert.equal((await west.theDoor()).state, "proven");
  await sleep(5);
  await east.step(east.butterbur, `/${eastDoor}/reject`, { body: "the hinges still squeak" });
  await west.takesIn(await east.recordsOf("reject"));
  const { state, proof } = await west.theDoor();
  assert.deepEqual({ state, proof }, { state: "claimed", proof: "" });
});

test("control: a cancel made on another host is carried in for work valued and not yet accepted here, and the work is cancelled by the one who cancelled it", async () => {
  const { east, west, eastDoor } = await theSameDoorOnTwoHosts();
  await east.step(east.nob, `/${eastDoor}/cancel`, { body: "the door was sold" });
  assert.deepEqual(await west.takesIn(await east.recordsOf("cancel")), { added: 1, rejected: 0 });
  const { state, cancelled_by } = await west.theDoor();
  assert.deepEqual({ state, cancelled_by }, { state: "cancelled", cancelled_by: "nob-east" });
});

test("control: the pints set aside here for work not yet accepted return to the cellar when a cancel made on another host is carried in", async () => {
  const { east, west, eastDoor } = await theSameDoorOnTwoHosts();
  assert.deepEqual(await west.pints(), { cellar: 2, set_aside: 3, taker: 0, held: 0 });
  await east.step(east.nob, `/${eastDoor}/cancel`, { body: "the door was sold" });
  await west.takesIn(await east.recordsOf("cancel"));
  assert.deepEqual(await west.pints(), { cellar: 5, set_aside: 0, taker: 0, held: 0 });
});

test("control: an acceptance made on another host is carried in for work valued and not yet accepted here, the work ends here too and its pints return to the cellar", async () => {
  const { east, west, eastDoor } = await theSameDoorOnTwoHosts();
  await east.brews(5);
  await east.step(east.max, `/${eastDoor}/value`, { pints: 2 });
  await east.step(east.sam, `/${eastDoor}/claim`);
  await east.step(east.sam, `/${eastDoor}/proof`, { body: HINGES });
  await east.step(east.butterbur, `/${eastDoor}/accept`);
  await west.takesIn(await east.everyRecord());
  assert.equal((await west.theDoor()).state, "accepted");
  assert.deepEqual(await west.pints(), { cellar: 5, set_aside: 0, taker: 0, held: 0 });
});
