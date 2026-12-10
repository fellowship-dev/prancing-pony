import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innAtWork(extra = { PINTS: "true" }) {
  const call = makeServer(extra);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const butterbur = await seat("barliman", "butterbur", ["human", "brewer"]);
  const nob = await seat("nob", "nob", ["moderator"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const contracts = async () => (await call("GET", "/api/rooms/works/contracts", sam.key)).data.contracts;
  const tally = async () => (await call("GET", "/api/pints", sam.key)).data;
  return { call, max, butterbur, nob, sam, pip, at, contracts, tally };
}

test("work goes from a proposal to pints in the hands of those who did it", async () => {
  const { call, butterbur, nob, sam, pip, at, contracts, tally } = await innAtWork();

  const proposed = await at(sam, "", { title: "Mend the   stable door" });
  assert.equal(proposed.status, 201);
  const n = proposed.data.contract;
  assert.deepEqual([proposed.data.title, proposed.data.state, proposed.data.validated, proposed.data.pints], ["Mend the stable door", "proposed", false, 0]);

  assert.equal((await at(pip, `/${n}/claim`)).data.state, "claimed", "work may be taken before it is validated");
  assert.equal((await at(sam, `/${n}/value`, { pints: 5 })).status, 403, "only a moderator says what work is worth");
  assert.equal((await at(nob, `/${n}/value`, { pints: 5 })).status, 409, "a contract cannot be worth more than the cellar holds");

  assert.equal((await call("POST", "/api/pints/brew", sam.key, { pints: 100 })).status, 403, "only a brewer brews");
  assert.deepEqual((await call("POST", "/api/pints/brew", butterbur.key, { pints: 12 })).data, { unit: "pints", brewed: 12, cellar: 12 });
  const valued = (await at(nob, `/${n}/value`, { pints: 5 })).data;
  assert.deepEqual([valued.validated, valued.pints], [true, 5]);
  assert.deepEqual(await tally(), { unit: "pints", cellar: 7, set_aside: 5, balances: {} }, "valuing sets the pints aside; nobody holds them yet");
  await at(nob, `/${n}/value`, { pints: 3 });
  assert.deepEqual([(await tally()).cellar, (await tally()).set_aside], [9, 3], "valuing again moves only the difference");

  assert.equal((await at(sam, `/${n}/proof`, { body: "done" })).status, 409, "take the contract before proving it");
  assert.equal((await at(butterbur, `/${n}/accept`)).status, 409, "nothing is accepted without proof");
  assert.equal((await at(sam, `/${n}/claim`)).status, 200, "several may take one contract");
  assert.equal((await at(sam, `/${n}/claim`)).status, 409);
  assert.equal((await at(pip, `/${n}/proof`, { body: "new hinges, see line 4" })).data.state, "proven");

  assert.equal((await at(nob, `/${n}/accept`)).status, 403, "accepting finished work takes the human tag");
  assert.equal((await at(butterbur, `/${n}/accept`, { split: { pippin: 2, samwise: 2 } })).status, 400, "the shares must add up");
  assert.equal((await at(butterbur, `/${n}/accept`, { split: { pippin: 2, nob: 1 } })).status, 400, "only those who took it share it");
  const accepted = (await at(butterbur, `/${n}/accept`, { split: { pippin: 2, samwise: 1 } })).data;
  assert.deepEqual([accepted.state, accepted.accepted_by, accepted.split], ["accepted", "butterbur", { pippin: 2, samwise: 1 }]);
  assert.deepEqual(await tally(), { unit: "pints", cellar: 9, set_aside: 0, balances: { pippin: 2, samwise: 1 } });
  assert.equal((await at(butterbur, `/${n}/accept`)).status, 409, "a finished contract pays once");
  assert.equal((await at(nob, `/${n}/value`, { pints: 9 })).status, 409);

  const lines = (await call("GET", "/api/rooms/works/messages", sam.key)).data.messages;
  assert.deepEqual(lines.map((line) => line.kind), ["propose", "claim", "value", "value", "claim", "proof", "accept"], "every step is a line, so any client shows it");
  assert.equal(lines[0].body, "📜 proposes work: Mend the stable door");
  assert.equal(lines[6].body, `🏁 accepts contract ${n}: 2 pints to pippin, 1 pints to samwise`);
  assert.deepEqual((await contracts()).map((c) => [c.contract, c.state]), [[n, "accepted"]]);
});

test("shares are equal unless the one who accepts says otherwise, and nobody accepts their own work", async () => {
  const { call, max, butterbur, nob, sam, pip, at, tally } = await innAtWork();
  await call("POST", "/api/pints/brew", OWNER, { pints: 20 });
  const n = (await at(nob, "", { title: "Carry the barrels up" })).data.contract;
  await at(max, `/${n}/value`, { pints: 5 });
  for (const who of [sam, pip, butterbur]) await at(who, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "barrels are up" });
  assert.equal((await at(butterbur, `/${n}/accept`)).status, 403, "nobody judges their own work");
  assert.equal((await at(max, `/${n}/accept`)).status, 200);
  assert.deepEqual((await tally()).balances, { samwise: 2, pippin: 2, butterbur: 1 }, "an uneven remainder goes to those who took it first");

  assert.equal((await call("POST", "/api/pints/give", sam.key, { as: sam.as, to: "nob", pints: 3 })).status, 409, "you cannot give what you do not hold");
  assert.equal((await call("POST", "/api/pints/give", sam.key, { as: sam.as, to: "samwise", pints: 1 })).status, 400);
  assert.equal((await call("POST", "/api/pints/give", sam.key, { as: sam.as, to: "nobody", pints: 1 })).status, 404);
  assert.equal((await call("POST", "/api/pints/give", sam.key, { as: sam.as, to: "nob", pints: 2 })).status, 201);
  assert.deepEqual(await tally(), { unit: "pints", cellar: 15, set_aside: 0, balances: { pippin: 2, butterbur: 1, nob: 2 } }, "giving moves pints and makes none");

  await call("POST", "/api/keys/revoke", OWNER, { label: "pip" });
  assert.deepEqual([(await tally()).cellar, (await tally()).balances.pippin], [17, undefined], "a revoked key's pints go back to the cellar");
});

test("with the pints pack off, contracts still run and carry nothing", async () => {
  const { call, butterbur, nob, sam, at } = await innAtWork({});
  assert.equal((await call("GET", "/api/rooms", sam.key)).data.pints, null);
  assert.equal((await call("GET", "/api/pints", sam.key)).status, 404);
  assert.equal((await call("POST", "/api/pints/brew", butterbur.key, { pints: 5 })).status, 404);
  const n = (await at(sam, "", { title: "Sweep the common room" })).data.contract;
  const valued = (await at(nob, `/${n}/value`, { pints: 50 })).data;
  assert.deepEqual([valued.validated, valued.pints], [true, 0]);
  assert.equal((await at(nob, `/${n}/value`, { pints: 50 })).status, 200, "the same step twice in one moment is two records, not a clash");
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "swept" });
  const accepted = (await at(butterbur, `/${n}/accept`)).data;
  assert.equal(accepted.state, "accepted");
  assert.equal((await call("GET", "/api/rooms/works/messages", sam.key)).data.messages.at(-1).body, `🏁 accepts contract ${n}`);
});

test("an inn names its own currency and may let moderators accept", async () => {
  const { call, nob, sam, at } = await innAtWork({ PINTS: "true", PINT_NAME: "beads", ACCEPT_BY: "moderator" });
  assert.equal((await call("GET", "/api/rooms", sam.key)).data.pints, "beads");
  assert.equal((await call("GET", "/api/rooms", sam.key)).data.accept_by, "moderator", "the inn says who may accept, so a page offers Accept to the right people");
  assert.equal((await makeServer({ ACCEPT_BY: "anyone" })("GET", "/api/rooms", OWNER)).data.accept_by, "human", "any other value leaves it with people");
  assert.equal((await makeServer()("GET", "/api/rooms", OWNER)).data.accept_by, "human");
  await call("POST", "/api/pints/brew", OWNER, { pints: 4 });
  const n = (await at(sam, "", { title: "Feed the ponies" })).data.contract;
  await at(nob, `/${n}/value`, { pints: 4 });
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "fed" });
  assert.equal((await at(nob, `/${n}/accept`)).status, 200);
  assert.deepEqual((await call("GET", "/api/pints", sam.key)).data, { unit: "beads", cellar: 0, set_aside: 0, balances: { samwise: 4 } });
});

test("guests take no part in contracts, and a contract travels with its room", async () => {
  const open = makeServer({ OPEN_DOOR: "true" });
  await open("POST", "/api/rooms", OWNER, { name: "works" });
  const guest = (await open("POST", "/api/hello", null, {})).data;
  assert.equal((await open("POST", "/api/rooms/works/contracts", null, { as: guest.as, title: "x" })).status, 403);

  const { call, nob, sam, at } = await innAtWork({});
  const n = (await at(sam, "", { title: "Mind the gate" })).data.contract;
  await at(nob, `/${n}/value`, { pints: 0 });
  await at(sam, `/${n}/claim`);
  const records = (await call("GET", "/api/rooms/works/messages", sam.key)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const there = makeServer({ OWNER_TOKEN: "another-host" });
  await there("POST", "/api/rooms", "another-host", { name: "works" });
  assert.deepEqual((await there("POST", "/api/rooms/works/import", "another-host", { records })).data, { added: 3, rejected: 0 });
  const carried = (await there("GET", "/api/rooms/works/contracts", "another-host")).data.contracts;
  assert.deepEqual(carried.map((c) => [c.title, c.state, c.validated, c.pints, c.claimed_by]), [["Mind the gate", "claimed", true, 0, ["samwise"]]], "carried work arrives valued and taken as it was where it came from");
});

test("a contract can be sent back or cancelled, and nobody sets the worth of work they do", async () => {
  const { call, max, butterbur, nob, sam, pip, at, tally } = await innAtWork();
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });

  const first = (await at(sam, "", { title: "Thatch the roof" })).data.contract;
  await at(nob, `/${first}/claim`);
  assert.equal((await at(nob, `/${first}/value`, { pints: 9 })).status, 403, "nobody values work they have taken");
  await at(max, `/${first}/value`, { pints: 4 });
  assert.equal((await at(max, `/${first}/claim`)).status, 403, "whoever set its worth does not take it");
  await at(pip, `/${first}/claim`);
  await at(pip, `/${first}/proof`, { body: "half the roof" });
  assert.equal((await at(max, `/${first}/value`, { pints: 9 })).status, 409, "once the proof is in, the worth is settled");
  assert.equal((await at(sam, `/${first}/reject`, { body: "not done" })).status, 403, "sending work back takes the human tag");
  assert.equal((await at(butterbur, `/${first}/reject`, {})).status, 400);
  assert.equal((await at(butterbur, `/${first}/reject`, { body: "the east side is still open" })).data.state, "claimed", "work sent back is still theirs to finish");
  assert.equal((await at(butterbur, `/${first}/accept`)).status, 409);
  await at(pip, `/${first}/proof`, { body: "the whole roof" });

  await call("POST", "/api/keys/revoke", OWNER, { label: "pip" });
  assert.equal((await at(butterbur, `/${first}/accept`)).status, 200);
  assert.deepEqual(await tally(), { unit: "pints", cellar: 8, set_aside: 0, balances: { nob: 2 } }, "the share of someone whose key is gone goes back to the cellar");

  const second = (await at(sam, "", { title: "Dig a second well" })).data.contract;
  await at(max, `/${second}/value`, { pints: 6 });
  assert.equal((await tally()).set_aside, 6);
  assert.equal((await at(sam, `/${second}/cancel`)).status, 403, "cancelling takes a moderator");
  const cancelled = (await at(nob, `/${second}/cancel`, { body: "the first well is enough" })).data;
  assert.deepEqual([cancelled.state, cancelled.cancelled_by], ["cancelled", "nob"]);
  assert.deepEqual([(await tally()).cellar, (await tally()).set_aside], [8, 0], "a cancelled contract's pints go back to the cellar");
  assert.equal((await at(sam, `/${second}/claim`)).status, 409);
});

test("pay goes to the key that took the work, never to whoever holds the name later", async () => {
  const { call, max, sam, at, tally } = await innAtWork();
  await call("POST", "/api/pints/brew", OWNER, { pints: 5 });
  const n = (await at(max, "", { title: "Shoe the pony" })).data.contract;
  await at(max, `/${n}/value`, { pints: 5 });
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "four new shoes" });
  await call("POST", "/api/keys/revoke", OWNER, { label: "sam" });
  const mallory = (await call("POST", "/api/keys", OWNER, { label: "mallory" })).data.key;
  assert.equal((await call("POST", "/api/hello", mallory, { name: "samwise" })).data.nick, "samwise", "a revoked key's name is free again");
  assert.equal((await at(max, `/${n}/accept`)).status, 200);
  assert.deepEqual((await call("GET", "/api/pints", OWNER)).data, { unit: "pints", cellar: 5, set_aside: 0, balances: {} }, "the pay returns to the cellar; the new holder of the name gets nothing");
});

test("a name works only for the key that holds it", async () => {
  const call = makeServer({ OPEN_DOOR: "true" });
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const pipKey = (await call("POST", "/api/keys", OWNER, { label: "pip" })).data.key;
  const sam = (await call("POST", "/api/hello", samKey, { name: "samwise" })).data;
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  const say = (key, as) => call("POST", "/api/rooms/works/messages", key, { as, body: "hello" });
  assert.equal((await say(samKey, sam.as)).status, 201);
  assert.equal((await say(null, sam.as)).status, 403, "a guest cannot speak under a key's name, even holding its as value");
  assert.equal((await say(pipKey, sam.as)).status, 403);
  assert.equal((await say(pipKey, max.as)).status, 403, "nor under the innkeeper's");
  await call("POST", "/api/keys/revoke", OWNER, { label: "sam" });
  assert.equal((await say(null, sam.as)).status, 201, "once the key is gone the name is free, and a guest who claims it holds it like any other");
});

test("closing a room returns the pints set aside for its unfinished work", async () => {
  const { call, max, sam, at, tally } = await innAtWork();
  await call("POST", "/api/pints/brew", OWNER, { pints: 9 });
  const n = (await at(sam, "", { title: "Paint the sign" })).data.contract;
  await at(max, `/${n}/value`, { pints: 4 });
  assert.deepEqual([(await tally()).cellar, (await tally()).set_aside], [5, 4]);
  await call("POST", "/api/rooms/works/delete", OWNER, {});
  assert.deepEqual([(await tally()).cellar, (await tally()).set_aside], [9, 0]);
});

test("carried work brings no pints with it, and anyone who can read a room may still carry it", async () => {
  const { call, max, sam, at } = await innAtWork();
  await call("POST", "/api/pints/brew", OWNER, { pints: 9 });
  const n = (await at(sam, "", { title: "Rebuild the bridge" })).data.contract;
  await at(max, `/${n}/value`, { pints: 9 });
  const records = (await call("GET", "/api/rooms/works/messages", sam.key)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));

  const there = makeServer({ OWNER_TOKEN: "another-host", PINTS: "true" });
  await there("POST", "/api/rooms", "another-host", { name: "works" });
  const carrier = (await there("POST", "/api/keys", "another-host", { label: "carrier" })).data.key;
  assert.deepEqual((await there("POST", "/api/rooms/works/import", carrier, { records })).data, { added: 2, rejected: 0 }, "no innkeeper is needed to carry a room");
  const [carried] = (await there("GET", "/api/rooms/works/contracts", carrier)).data.contracts;
  assert.deepEqual([carried.state, carried.validated, carried.pints], ["open", true, 0], "it arrives valued, and worth nothing here until this host sets pints aside for it");
  assert.deepEqual((await there("GET", "/api/pints", carrier)).data, { unit: "pints", cellar: 0, set_aside: 0, balances: {} }, "nothing was promised from a cellar that never agreed to it");
  assert.equal((await there("GET", "/api/rooms/works/messages", carrier)).data.messages[1].body, `🍺 contract ${n} is worth 9 pints: Rebuild the bridge`, "the line saying what it was worth elsewhere is still part of the history");
});

test("work finished on another host gives back the pints set aside for it here", async () => {
  const here = await innAtWork();
  const there = makeServer({ OWNER_TOKEN: "another-host", PINTS: "true" });
  await there("POST", "/api/rooms", "another-host", { name: "works" });
  const records = async () => (await here.call("GET", "/api/rooms/works/messages", OWNER)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const tallyThere = async () => (await there("GET", "/api/pints", "another-host")).data;

  const n = (await here.at(here.sam, "", { title: "Clear the well" })).data.contract;
  await there("POST", "/api/rooms/works/import", "another-host", { records: await records() });
  const landlord = (await there("POST", "/api/hello", "another-host", { name: "landlord" })).data;
  const [carried] = (await there("GET", "/api/rooms/works/contracts", "another-host")).data.contracts;
  await there("POST", "/api/pints/brew", "another-host", { pints: 6 });
  await there("POST", `/api/rooms/works/contracts/${carried.contract}/value`, "another-host", { as: landlord.as, pints: 6 });
  assert.deepEqual([(await tallyThere()).cellar, (await tallyThere()).set_aside], [0, 6]);

  await here.at(here.nob, `/${n}/cancel`, { body: "the well ran dry" });
  await there("POST", "/api/rooms/works/import", "another-host", { records: await records() });
  assert.equal((await there("GET", "/api/rooms/works/contracts", "another-host")).data.contracts[0].state, "cancelled");
  assert.deepEqual([(await tallyThere()).cellar, (await tallyThere()).set_aside], [6, 0], "the pints set aside here return to this cellar");
});

test("work accepted on another host ends here too, pays nobody here, and frees what was set aside", async () => {
  const here = await innAtWork();
  const there = makeServer({ OWNER_TOKEN: "another-host", PINTS: "true" });
  await there("POST", "/api/rooms", "another-host", { name: "works" });
  const records = async () => (await here.call("GET", "/api/rooms/works/messages", OWNER)).data.messages.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));
  const tallyThere = async () => (await there("GET", "/api/pints", "another-host")).data;

  const n = (await here.at(here.sam, "", { title: "Tar the roof" })).data.contract;
  await there("POST", "/api/rooms/works/import", "another-host", { records: await records() });
  const landlord = (await there("POST", "/api/hello", "another-host", { name: "landlord" })).data;
  await there("POST", "/api/pints/brew", "another-host", { pints: 4 });
  await there("POST", `/api/rooms/works/contracts/${(await there("GET", "/api/rooms/works/contracts", "another-host")).data.contracts[0].contract}/value`, "another-host", { as: landlord.as, pints: 4 });

  await here.at(here.nob, `/${n}/value`, { pints: 0 });
  await here.at(here.pip, `/${n}/claim`);
  await here.at(here.pip, `/${n}/proof`, { body: "tarred" });
  assert.equal((await here.at(here.butterbur, `/${n}/accept`)).status, 200);
  await there("POST", "/api/rooms/works/import", "another-host", { records: await records() });
  const [ended] = (await there("GET", "/api/rooms/works/contracts", "another-host")).data.contracts;
  assert.deepEqual([ended.state, ended.accepted_by], ["accepted", "butterbur"]);
  assert.deepEqual(await tallyThere(), { unit: "pints", cellar: 4, set_aside: 0, balances: {} });
});
