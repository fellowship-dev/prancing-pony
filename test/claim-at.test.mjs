import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";

async function innAtWork() {
  const call = serverOn(makeEnv());
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const seat = async (label, name) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    return { key, as: me.as, nick: me.nick };
  };
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const at = (who, path, body = {}) => call("POST", "/api/rooms/works/contracts" + path, who.key, { as: who.as, ...body });
  const listed = async (n) => (await call("GET", "/api/rooms/works/contracts", OWNER)).data.contracts.find((c) => c.contract === n);
  return { max, sam: await seat("sam", "samwise"), pip: await seat("pip", "pippin"), at, listed };
}

test("a claim can say where the work is, and the list shows it beside the taker", async () => {
  const { max, sam, pip, at, listed } = await innAtWork();
  const n = (await at(max, "", { title: "Mend the stable door" })).data.contract;

  const taken = await at(sam, `/${n}/claim`, { at: "  branch   sam-hinges " });
  assert.deepEqual([taken.status, taken.data.where], [200, { samwise: "branch sam-hinges" }], "the taker says where the work is as they take it, so others know where to look before they start the same thing");
  await at(pip, `/${n}/claim`);
  const found = await listed(n);
  assert.deepEqual([found.claimed_by, found.where], [["samwise", "pippin"], { samwise: "branch sam-hinges" }], "the list keeps each taker's place under their own name, and a taker who named none has none");
});

test("where the work is must fit beside a name", async () => {
  const { max, sam, at, listed } = await innAtWork();
  const n = (await at(max, "", { title: "Sweep the yard" })).data.contract;

  const refused = await at(sam, `/${n}/claim`, { at: "x".repeat(121) });
  assert.deepEqual([refused.status, refused.data.error], [400, "say where the work is in up to 120 characters"], "a place is a branch or a short note, shown on one line of the list");
  assert.deepEqual((await listed(n)).claimed_by, [], "and a claim refused for its place takes nothing");
  assert.equal((await at(sam, `/${n}/claim`, { at: "x".repeat(120) })).status, 200);
});

test("a taker who lets work go takes their place with them, and may name a new one", async () => {
  const { max, sam, at, listed } = await innAtWork();
  const n = (await at(max, "", { title: "Thatch the roof" })).data.contract;
  await at(sam, `/${n}/claim`, { at: "the east side" });

  assert.deepEqual((await at(sam, `/${n}/release`)).data.where, {}, "nobody is sent to look where work was let go");
  assert.deepEqual((await at(sam, `/${n}/claim`)).data.where, {}, "taking it again without a place does not bring the old one back");
  await at(sam, `/${n}/release`);
  await at(sam, `/${n}/claim`, { at: "the west side" });
  assert.deepEqual((await listed(n)).where, { samwise: "the west side" }, "taking it again may say a new place");
});
