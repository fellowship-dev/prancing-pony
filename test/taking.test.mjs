import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWithWork(extra = { PINTS: "true" }) {
  const call = makeServer(extra);
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    return { key, ...(await call("POST", "/api/hello", key, { name })).data };
  };
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const open = async (pints = 4) => {
    const n = (await at(max, "", { title: "Mend the stable door" })).data.contract;
    await at(max, `/${n}/value`, { pints });
    return n;
  };
  const contract = async (n) => (await call("GET", "/api/rooms/works/contracts", sam.key)).data.contracts.find((c) => c.contract === n);
  return { call, max, sam, pip, at, open, contract };
}

test("in a room where work has one taker, a second claim waits until the first lets it go", async () => {
  const { call, sam, pip, at, open, contract } = await innWithWork();
  assert.equal((await call("POST", "/api/rooms/works/taking", OWNER, { one_taker: true })).status, 200);
  assert.equal((await call("GET", "/api/rooms", sam.key)).data.rooms.find((room) => room.name === "works").one_taker, true, "the room list says so, on the room");
  const n = await open();
  assert.equal((await at(sam, `/${n}/claim`)).status, 200);
  const second = await at(pip, `/${n}/claim`);
  assert.deepEqual([second.status, second.data.error], [409, "samwise has taken it; here one piece of work has one taker, until they let it go"]);

  assert.equal((await at(pip, `/${n}/release`)).status, 409, "you cannot let go of what you have not taken");
  const letGo = (await at(sam, `/${n}/release`)).data;
  assert.deepEqual([letGo.state, letGo.claimed_by], ["open", []], "work let go is on offer again");
  assert.equal((await at(pip, `/${n}/claim`)).status, 200);
  assert.deepEqual((await contract(n)).claimed_by, ["pippin"]);
});

test("unless the room says so, several may take one piece of work, and any of them may let it go", async () => {
  const { call, max, sam, pip, at, open, contract } = await innWithWork();
  const listed = (await call("GET", "/api/rooms", sam.key)).data;
  assert.deepEqual([listed.one_taker, listed.rooms.find((room) => room.name === "works").one_taker], [undefined, undefined], "one taker is no setting of the inn, and a room has it only once someone turns it on");
  const n = await open(4);
  await at(sam, `/${n}/claim`);
  assert.equal((await at(pip, `/${n}/claim`)).status, 200);
  assert.equal((await at(sam, `/${n}/release`)).data.state, "claimed");
  assert.deepEqual((await contract(n)).claimed_by, ["pippin"]);

  await at(pip, `/${n}/proof`, { body: "new hinges" });
  assert.equal((await at(pip, `/${n}/release`)).status, 409, "work is not let go with its proof in");
  assert.equal((await at(max, `/${n}/accept`)).status, 200);
  assert.deepEqual((await call("GET", "/api/pints", OWNER)).data.balances, { pippin: 4 }, "whoever let go is owed nothing");
});

test("someone who let work go and took it again is paid, on the key they took it with", async () => {
  const { call, max, sam, at, open } = await innWithWork();
  const n = await open(3);
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/release`);
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "done after all" });
  assert.equal((await at(max, `/${n}/accept`)).status, 200);
  assert.deepEqual((await call("GET", "/api/pints", OWNER)).data.balances, { samwise: 3 });
});

test("a contract says when each of its steps happened", async () => {
  const { max, sam, at, open, contract } = await innWithWork();
  const before = Date.now();
  const n = await open(2);
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/release`);
  await at(sam, `/${n}/claim`);
  await at(sam, `/${n}/proof`, { body: "done" });
  await at(max, `/${n}/accept`);
  const { times } = await contract(n);
  assert.deepEqual(Object.keys(times), ["propose", "value", "claim", "release", "proof", "accept"]);
  const inOrder = [times.propose, times.value, times.release, times.claim, times.proof, times.accept];
  assert.deepEqual(inOrder, [...inOrder].sort((a, b) => a - b), "the latest time of each step, and they follow one another");
  assert.ok(times.propose >= before && times.accept <= Date.now() + 1000);
});
