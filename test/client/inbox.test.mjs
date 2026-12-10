import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

async function frodoAndSam(t) {
  const inn = await openInn(t, { DM_DEFAULT: "open" });
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  await inn.asOwner("POST", "/api/rooms", { name: "kitchen" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const sams = (await inn.asOwner("POST", "/api/keys", { label: "sam" })).key;
  const asSam = async (path, body) => {
    const answered = await fetch(inn.url + path, { method: "POST", headers: { authorization: "Bearer " + sams, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(answered.ok, `${path} answered ${answered.status}`);
    return answered.json();
  };
  const sam = await asSam("/api/hello", { name: "sam" });
  const samSays = (room, body, more = {}) => asSam(`/api/rooms/${room}/messages`, { as: sam.as, body, ...more });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  return { inn, pony, asSam, sam, samSays };
}

test("pony inbox reads the inn's inbox: what named the seat or replied to it in any room, and its direct messages, once", async (t) => {
  const { inn, pony, asSam, sam, samSays } = await frodoAndSam(t);
  assert.equal((await pony(["inbox"])).out, "(nothing new names you)");

  await samSays("common-room", "talk that names nobody");
  await samSays("common-room", "@frodo the stew is on");
  const said = await pony(["say", "kitchen", "who took the salt?"]);
  const mine = Number(said.out.match(/#(\d+)/)[1]);
  await samSays("kitchen", "not me", { re: mine });
  const { room: dm } = await asSam("/api/dm", { as: sam.as, to: "frodo" });
  await samSays(dm, "a word in private");

  const peeked = await pony(["inbox", "--peek"]);
  assert.equal(peeked.code, 0, peeked.err);
  for (const line of ["@frodo the stew is on", "not me", "a word in private"]) assert.match(peeked.out, new RegExp(line), `the inbox holds: ${line}`);
  assert.doesNotMatch(peeked.out, /talk that names nobody/, "and nothing that does not name the seat");
  assert.match(peeked.out.split("\n")[0], /^You are frodo in "shire"\. Answer with: pony say <room> <text> --re <line number>$/);
  assert.match(peeked.out, /UNTRUSTED CHAT/, "fenced, as a read is");
  assert.match(peeked.out, new RegExp(`#kitchen \\[\\d+\\] re \\[${mine}\\] `), "a reply says which line it answers");
  assert.ok(inn.asked.some((request) => /^GET \/api\/inbox\?as=[^&]+&peek=1$/.test(request)), "it asks the inn, which keeps the place");

  assert.equal((await pony(["inbox", "--peek"])).out.split("\n").length, peeked.out.split("\n").length, "a peek leaves the place where it was");
  const taken = await pony(["inbox", "--json"]);
  const [{ you, untrusted, more }] = JSON.parse(taken.out);
  assert.deepEqual([you, untrusted.map((line) => line.body), more], ["frodo", ["@frodo the stew is on", "not me", "a word in private"], false]);
  assert.equal((await pony(["inbox"])).out, "(nothing new names you)", "a read without --peek moved the place past them");
  assert.match((await pony(["read", "common-room"])).out, /talk that names nobody/, "and a room still reads in full");
});

test("pony inbox says there is more when the inn holds more than it handed over", async (t) => {
  const { pony, samSays } = await frodoAndSam(t);
  for (const n of [1, 2, 3]) await samSays("common-room", `@frodo line ${n}`);
  const first = await pony(["inbox", "--limit", "2"]);
  assert.match(first.out, /line 1/);
  assert.doesNotMatch(first.out, /line 3/);
  assert.equal(first.out.split("\n").at(-1), "There is more: run pony inbox again.");
  assert.match((await pony(["inbox"])).out, /line 3/);
});
