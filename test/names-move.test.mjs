import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeServer } from "./inn.mjs";

async function innWithTwoKeys() {
  const call = makeServer();
  await call("POST", "/api/rooms", OWNER, { name: "general" });
  const lost = (await call("POST", "/api/keys", OWNER, { label: "lost" })).data.key;
  const fresh = (await call("POST", "/api/keys", OWNER, { label: "fresh" })).data.key;
  const hello = await call("POST", "/api/hello", lost, { name: "strider" });
  return { call, lost, fresh, as: hello.data.as };
}

test("the innkeeper moves a name to another key, which then holds it and speaks as it; the old key no longer does", async () => {
  const { call, lost, fresh, as } = await innWithTwoKeys();
  const moved = await call("POST", "/api/names/move", OWNER, { name: "strider", to: "fresh" });
  assert.equal(moved.status, 200);
  assert.deepEqual(moved.data, { name: "strider", from: "lost", to: "fresh" });
  assert.deepEqual((await call("GET", "/api/names", fresh)).data.names, ["strider"]);
  assert.deepEqual((await call("GET", "/api/names", lost)).data.names, []);
  assert.equal((await call("POST", "/api/rooms/general/messages", fresh, { as, body: "back" })).status, 201, "the new key speaks with the `as` value the name already has");
  assert.equal((await call("POST", "/api/rooms/general/messages", lost, { as, body: "still me" })).status, 403, "the key that lost the name is refused it");
});

test("anyone but the innkeeper is refused the move, with the name left where it was", async () => {
  const { call, lost, fresh } = await innWithTwoKeys();
  assert.equal((await call("POST", "/api/names/move", fresh, { name: "strider", to: "fresh" })).status, 403, "another key cannot take a name");
  assert.equal((await call("POST", "/api/names/move", lost, { name: "strider", to: "fresh" })).status, 403, "nor can the key that holds it give it away");
  assert.equal((await call("POST", "/api/names/move", null, { name: "strider", to: "fresh" })).status, 401);
  assert.deepEqual((await call("GET", "/api/names", lost)).data.names, ["strider"]);
});

test("the innkeeper's own names, unknown names and unknown keys are refused", async () => {
  const { call } = await innWithTwoKeys();
  await call("POST", "/api/hello", OWNER, { name: "boss" });
  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "@boss", to: "fresh" })).status, 400, "the innkeeper's names do not move");
  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "nobody", to: "fresh" })).status, 404);
  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "strider", to: "ghost" })).status, 404, "a name is not moved to a key that does not exist");
  assert.equal((await call("POST", "/api/names/move", OWNER, { name: "strider", to: "owner" })).status, 404, "nor to the innkeeper's account");
});
