import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

const LONG_AGO = Date.now() - 400 * 24 * 60 * 60 * 1000;

test("a name has at most one open invitation: a new one replaces the one before, whose link stops working", async () => {
  const call = makeServer({ IMPORT: "true" });
  await call("POST", "/api/rooms", OWNER, { name: "general" });
  const lines = [{ key: "C1:1", ts: LONG_AGO, nick: "ana", body: "hello" }, { key: "C1:2", ts: LONG_AGO + 1, nick: "ben", body: "hi" }];
  assert.equal((await call("POST", "/api/rooms/general/old-lines", OWNER, { source: "slack", lines })).status, 200);

  const first = (await call("POST", "/api/invites", OWNER, { name: "ana" })).data;
  const forBen = (await call("POST", "/api/invites", OWNER, { name: "ben" })).data;
  const second = await call("POST", "/api/invites", OWNER, { name: "ana" });
  assert.equal(second.status, 201, "making another invitation to the same name is allowed");
  assert.equal(second.data.name, "ana");

  const stale = await call("POST", "/api/invites/redeem", null, { code: first.code });
  assert.equal(stale.status, 410, "the earlier link to that name no longer works");
  const redeemed = await call("POST", "/api/invites/redeem", null, { code: second.data.code });
  assert.equal(redeemed.status, 201);
  assert.equal(redeemed.data.nick, "ana");
  assert.equal((await call("POST", "/api/invites/redeem", null, { code: forBen.code })).data.nick, "ben", "an invitation to another name is untouched");
});
