import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

test("pony friend, friends, unfriend and dm use the inn's friends and direct messages", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const sams = (await inn.asOwner("POST", "/api/keys", { label: "sam" })).key;
  const asSam = async (method, path, body) => (await fetch(inn.url + path, { method, headers: { authorization: "Bearer " + sams, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined })).json();
  const sam = await asSam("POST", "/api/hello", { name: "sam" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);

  const stranger = await pony(["dm", "sam", "are", "you", "there?"]);
  assert.notEqual(stranger.code, 0, "sam takes direct messages from friends only, and frodo is none yet");
  assert.match(stranger.err, /said 403/);

  assert.equal((await pony(["friend", "sam"])).out, "frodo asked sam to be friends; once sam asks back (pony friend frodo), you are friends");
  assert.equal((await pony(["friends"])).out, 'frodo has no friends in "shire" yet\nyou asked: sam');
  await asSam("POST", "/api/friends", { as: sam.as, name: "frodo" });
  assert.equal((await pony(["friends"])).out, "friends of frodo: sam");
  assert.equal(JSON.parse((await pony(["friends", "--json"])).out).friends[0].name, "sam");

  const said = await pony(["dm", "@sam", "are", "you", "there?"]);
  assert.equal(said.code, 0, said.err);
  const room = said.out.match(/#(dm-[0-9a-f]+)/)[1];
  assert.match(said.out, /^said as frodo \(#1\) in direct messages with sam: #dm-[0-9a-f]+; read with pony read dm-/);
  assert.deepEqual((await asSam("GET", `/api/rooms/${room}/messages?as=${encodeURIComponent(sam.as)}`)).messages.map((line) => [line.nick, line.body]), [["frodo", "are you there?"]], "the words after the name are said in the direct message");
  await asSam("POST", `/api/rooms/${room}/messages`, { as: sam.as, body: "here" });
  assert.match((await pony(["inbox"])).out, /<sam> here$/m, "an answer in a direct message reaches the inbox");
  assert.match((await pony(["dm", "sam"])).out, new RegExp(`^direct messages with sam: #${room};`), "with no text it only says where the direct messages are");

  assert.equal((await pony(["unfriend", "sam"])).out, "frodo and sam are not friends, and no ask stands between them");
  assert.equal((await pony(["friends"])).out, 'frodo has no friends in "shire" yet');
  assert.equal((await pony(["friend"])).code, 2);
  assert.equal((await pony(["dm"])).code, 2);
  const help = (await pony(["help"])).out;
  for (const line of [/pony friend <name>/, /pony friends /, /pony unfriend <name>/, /pony dm <name>/, /pony trust <name> <role> .*friends replace it: pony friend <name>/]) assert.match(help, line);
  assert.equal((await pony(["trust", "@max", "owner"])).code, 0, "trust still works on this machine");
});
