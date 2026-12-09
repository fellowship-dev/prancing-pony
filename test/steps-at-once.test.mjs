import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWithProvenWork() {
  const call = makeServer({ PINTS: "true" });
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const sam = await seat("sam", "samwise");
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  await call("POST", "/api/pints/brew", OWNER, { pints: 20 });
  const worthFour = async (title) => {
    const n = (await at(max, "", { title })).data.contract;
    await at(max, `/${n}/value`, { pints: 4 });
    return n;
  };
  const proven = await worthFour("Mend the stable door");
  await worthFour("Sweep the common room");
  await at(sam, `/${proven}/claim`);
  await at(sam, `/${proven}/proof`, { body: "new hinges" });
  const tally = async () => (await call("GET", "/api/pints", OWNER)).data;
  const contract = async () => (await call("GET", "/api/rooms/works/contracts", OWNER)).data.contracts.find((c) => c.contract === proven);
  return { max, butterbur, at, proven, tally, contract };
}

const statuses = (answers) => answers.map((answer) => answer.status).sort();

test("work accepted twice at the same moment is paid once", async () => {
  const { butterbur, at, proven, tally } = await innWithProvenWork();
  const answers = await Promise.all([at(butterbur, `/${proven}/accept`), at(butterbur, `/${proven}/accept`)]);
  assert.deepEqual(statuses(answers), [200, 409], "the second accept finds the contract finished");
  assert.deepEqual(await tally(), { unit: "pints", cellar: 12, set_aside: 4, balances: { samwise: 4 } }, "a second payment would come out of pints set aside for other work");
});

test("work accepted and cancelled at the same moment ends one way only", async () => {
  const { max, at, proven, tally, contract } = await innWithProvenWork();
  const answers = await Promise.all([at(max, `/${proven}/accept`), at(max, `/${proven}/cancel`)]);
  assert.deepEqual(statuses(answers), [200, 409], "whichever step comes second finds the contract finished");
  const ended = await contract();
  assert.ok(!(ended.accepted_by && ended.cancelled_by), "a contract is accepted or cancelled, never both");
  assert.equal((await tally()).set_aside, 4, "paying the work out and also handing its pints back would empty what is set aside for other work");
});
