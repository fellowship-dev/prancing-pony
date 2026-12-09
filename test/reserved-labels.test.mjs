import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const ACCOUNTS_OF_THE_INN = ["owner", "guest", "#cellar", "#set-aside"];

test("no key is labelled with the name of one of the inn's own accounts", async () => {
  const call = makeServer({ PINTS: "true" });
  for (const label of ACCOUNTS_OF_THE_INN) {
    assert.equal((await call("POST", "/api/keys", OWNER, { label })).status, 400, `a key labelled ${label} would hold what the inn holds under that name`);
    assert.equal((await call("POST", "/api/keys", OWNER, { label: ` ${label} ` })).status, 400, `spaces around ${label} do not make it another name`);
  }
  assert.deepEqual((await call("GET", "/api/keys", OWNER)).data.keys, [], "a refused label leaves no key behind");
  assert.equal((await call("POST", "/api/keys", OWNER, { label: "cellar" })).status, 201, "a name that only resembles an account is free to use");
});

test("revoking the name of one of the inn's own accounts moves no pints", async () => {
  const call = makeServer({ PINTS: "true" });
  await call("POST", "/api/rooms", OWNER, { name: "works" });
  const max = (await call("POST", "/api/hello", OWNER, { name: "max" })).data;
  await call("POST", "/api/pints/brew", OWNER, { pints: 10 });
  const n = (await call("POST", "/api/rooms/works/contracts", OWNER, { as: max.as, title: "Mend the stable door" })).data.contract;
  await call("POST", `/api/rooms/works/contracts/${n}/value`, OWNER, { as: max.as, pints: 4 });
  const before = (await call("GET", "/api/pints", OWNER)).data;
  assert.deepEqual([before.cellar, before.set_aside], [6, 4]);
  for (const label of ACCOUNTS_OF_THE_INN) {
    assert.equal((await call("POST", "/api/keys/revoke", OWNER, { label })).status, 400, `${label} is an account of the inn, not a key to revoke`);
  }
  assert.deepEqual((await call("GET", "/api/pints", OWNER)).data, before, "pints set aside for work stay set aside");
});
