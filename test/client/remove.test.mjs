import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

test("pony remove <name> removes someone for a moderator and nobody else, and says who removed whom", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const trolls = (await inn.asOwner("POST", "/api/keys", { label: "troll" })).key;
  const asTheTroll = (method, path, body) => fetch(inn.url + path, { method, headers: { authorization: "Bearer " + trolls, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const troll = await (await asTheTroll("POST", "/api/hello", { name: "troll" })).json();
  assert.equal((await asTheTroll("POST", "/api/rooms/common-room/messages", { as: troll.as, body: "a troll was here" })).status, 201);
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const answered = async (...args) => { const { code, out, err } = await pony(args); return [code, out, err]; };

  assert.deepEqual(await answered("remove"), [2, "", "pony: usage: pony remove <name>"], "it says how it is used and asks the inn nothing");
  assert.deepEqual(await answered("remove", "troll"), [8, "", `pony: ${inn.url} said 403: removing someone from the inn takes the moderator tag; the innkeeper grants it`], "the inn decides who may remove, and the client passes on its refusal");
  assert.equal((await asTheTroll("GET", "/api/rooms")).status, 200, "the refused removal removed nobody");

  await inn.asOwner("POST", "/api/tags", { name: "frodo", tag: "moderator" });
  assert.deepEqual(await answered("remove", "troll"), [0, "troll is removed from the inn, by frodo", ""]);
  assert.equal((await asTheTroll("GET", "/api/rooms")).status, 401, "and the troll's key opens no door at the inn");
  assert.deepEqual(await answered("remove", "troll"), [0, "troll is removed from the inn, by frodo", ""], "removing twice is answered as the first time");

  assert.deepEqual(await answered("remove", "@max"), [8, "", `pony: ${inn.url} said 403: nobody removes the innkeeper`]);
  assert.deepEqual(await answered("remove", "frodo"), [8, "", `pony: ${inn.url} said 403: nobody removes themselves; the innkeeper ends a key that is no longer wanted`]);
  assert.deepEqual(await answered("remove", "nobody-here"), [3, "", `pony: ${inn.url} said 404: nobody holds that name`]);

  const room = (await pony(["read", "common-room", "--all"])).out;
  assert.match(room, /troll.*a troll was here/, "what the troll said is still read");
  assert.match(room, /frodo.*🚪 removes troll from the inn/, "and the room was told who removed whom");
  assert.match((await pony(["help"])).out, /^  pony remove <name> /m, "help names the command");
});
