import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

const ARCHIVED = "this room is archived: it takes no new lines until a moderator or the innkeeper brings it back; it can still be read";

test("pony archive <room> puts a room away for a moderator and nobody else, pony rooms --archived lists it, and pony unarchive <room> brings it back", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "mordor", topic: "one does not simply walk in" });
  await inn.asOwner("POST", "/api/rooms", { name: "common-room", topic: "by the fire" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  assert.equal((await pony(["say", "mordor", "ash", "and", "dust"])).code, 0);
  const answered = async (...args) => { const { code, out, err } = await pony(args); return [code, out, err]; };
  const listed = async (...flags) => (await pony(["rooms", ...flags])).out.split("\n").slice(1);

  assert.deepEqual(await answered("archive"), [2, "", "pony: usage: pony archive <room>"], "it says how it is used and asks the inn nothing");
  assert.deepEqual(await answered("unarchive"), [2, "", "pony: usage: pony unarchive <room>"]);
  assert.deepEqual(await answered("archive", "mordor"), [8, "", `pony: ${inn.url} said 403: archiving a room takes the moderator tag; the innkeeper grants it`], "the inn decides who may archive, and the client passes on its refusal");
  assert.deepEqual(await listed(), ["#common-room  by the fire", "#mordor  one does not simply walk in"], "the refused archiving put nothing away");

  await inn.asOwner("POST", "/api/tags", { name: "frodo", tag: "moderator" });
  const asked = inn.asked.length;
  assert.deepEqual(await answered("archive", "#mordor", "--dry-run"), [0, 'would archive #mordor of "shire" as frodo', ""]);
  assert.deepEqual(inn.asked.slice(asked), [], "a dry run asks the inn nothing");

  assert.deepEqual(await answered("archive", "#mordor"), [0, "#mordor is archived, by frodo", ""]);
  assert.deepEqual(await answered("archive", "mordor"), [0, "#mordor is archived, by frodo", ""], "archiving twice is answered as the first time");
  assert.deepEqual(await listed(), ["#common-room  by the fire"], "pony rooms no longer lists it");
  assert.deepEqual(await listed("--closed"), ["#common-room  by the fire"], "nor does --closed");
  assert.deepEqual(await listed("--archived"), ["#common-room  by the fire", "#mordor  one does not simply walk in  (archived by frodo)"], "--archived adds it, and says who archived it");
  assert.deepEqual(await answered("say", "mordor", "one", "more", "thing"), [2, "", `pony: ${inn.url} said 409: ${ARCHIVED}`], "a line to it is refused with the inn's words");
  const read = (await pony(["read", "mordor", "--all"])).out;
  assert.match(read, /<frodo> ash and dust/, "what was said there is still read");
  assert.match(read, /<frodo> 📦 archives this room/, "and the room was told who archived it");

  const askedBefore = inn.asked.length;
  assert.deepEqual(await answered("unarchive", "mordor", "--dry-run"), [0, 'would unarchive #mordor of "shire" as frodo', ""]);
  assert.deepEqual(inn.asked.slice(askedBefore), [], "a dry run asks the inn nothing");
  assert.deepEqual(await listed(), ["#common-room  by the fire"], "and brings nothing back");

  assert.deepEqual(await answered("unarchive", "#mordor"), [0, "#mordor is back from the archive, by frodo", ""]);
  assert.deepEqual(await answered("unarchive", "mordor"), [2, "", `pony: ${inn.url} said 409: this room is not archived`]);
  assert.deepEqual(await listed(), ["#common-room  by the fire", "#mordor  one does not simply walk in"], "pony rooms lists it again");
  assert.equal((await pony(["say", "mordor", "back", "again"])).code, 0, "and it takes a line");
  assert.deepEqual(await answered("archive", "nowhere"), [3, "", `pony: ${inn.url} said 404: no such room`]);

  const help = (await pony(["help"])).out;
  assert.match(help, /^  pony archive <room> /m, "help names the command");
  assert.match(help, /^  pony unarchive <room> /m);
  assert.match(help, /--archived adds archived rooms/);
});
