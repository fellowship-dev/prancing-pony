import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

test("through the client a reply to your line comes with the feed the hooks show, and a reply to someone else's does not", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const max = await inn.asOwner("POST", "/api/hello", { name: "Max" });
  const frodo = await (await fetch(inn.url + "/api/hello", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ name: "frodo" }) })).json();
  const said = (who, body, re) => inn.asOwner("POST", "/api/rooms/common-room/messages", { as: who.as, body, ...(re && { re }) });
  const none = async () => (await fetch(inn.url + "/api/rooms/common-room/messages", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ as: frodo.as, body: "the ring is safe" }) })).json();

  const mine = await none();
  const others = await said(max, "an old map");
  assert.equal((await pony(["feed"])).out, "", "lines that name nobody are not handed over");
  await said(max, "that is what you think", others.seq);
  assert.equal((await pony(["feed"])).out, "", "a reply to someone else's line does not name the seat");
  await said(max, "that is what you think", mine.seq);
  assert.match((await pony(["feed"])).out, /that is what you think/, "a reply to the seat's own line is handed over without a tag");
});
