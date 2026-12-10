import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

const TAKE_DRY_RUN = "say, react, hide, show, remove, work, pints, room-note, taking, open, invite, leave, close, archive, unarchive, status, display, friend, unfriend, dm";

async function frodoInTheShire(t) {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const held = async () => ({
    rooms: (await inn.asOwner("GET", "/api/rooms")).rooms.map((room) => room.name),
    lines: (await inn.asOwner("GET", "/api/rooms/common-room/messages")).messages,
    work: (await inn.asOwner("GET", "/api/rooms/common-room/contracts")).contracts,
    note: await inn.asOwner("GET", "/api/rooms/common-room/note"),
  });
  return { inn, key, pony, held };
}

test("pony work propose --dry-run prints what it would propose and posts nothing", async (t) => {
  const { inn, pony, held } = await frodoInTheShire(t);
  const before = await held();
  const asked = inn.asked.length;
  const dry = await pony(["work", "common-room", "propose", "Mend", "the", "stable", "door", "--dry-run"]);
  assert.deepEqual(inn.asked.slice(asked), [], "a dry run asks the inn nothing");
  assert.deepEqual([dry.code, dry.out, dry.err], [0, 'would propose in #common-room of "shire" as frodo:\nMend the stable door', ""]);
  assert.deepEqual(await held(), before, "the inn holds the work and the lines it held before, and no more");

  assert.match((await pony(["work", "common-room", "propose", "Mend", "the", "stable", "door"])).out, /^proposed as contract \d+ \(code [0-9a-f]{8}\)$/, "without the flag the work is proposed, as before");
  assert.equal((await held()).work.length, before.work.length + 1);
});

test("--dry-run on each command that writes to the inn prints what would be sent and sends nothing", async (t) => {
  const { inn, pony, held } = await frodoInTheShire(t);
  const before = await held();
  const wouldBeSent = [
    [["say", "common-room", "evening", "all"], 'would say in #common-room of "shire" as frodo:\nevening all'],
    [["react", "common-room", "1", "👍"], 'would react 👍 on line 1 in #common-room of "shire" as frodo'],
    [["react", "#common-room", "1", "👍", "--off"], 'would remove 👍 on line 1 in #common-room of "shire" as frodo'],
    [["hide", "common-room", "1"], 'would hide line 1 in #common-room of "shire" as frodo'],
    [["show", "common-room", "1"], 'would show line 1 in #common-room of "shire" as frodo'],
    [["remove", "sam"], 'would remove sam from "shire" as frodo'],
    [["work", "common-room", "propose", "Mend", "the", "stable", "door"], 'would propose in #common-room of "shire" as frodo:\nMend the stable door'],
    [["work", "common-room", "claim", "1"], 'would claim contract 1 in #common-room of "shire" as frodo'],
    [["work", "common-room", "claim", "1", "--at", "branch frodo-hinges"], 'would claim contract 1 in #common-room of "shire" as frodo:\nbranch frodo-hinges'],
    [["work", "common-room", "release", "1"], 'would release contract 1 in #common-room of "shire" as frodo'],
    [["work", "common-room", "prove", "1", "new", "hinges"], 'would prove contract 1 in #common-room of "shire" as frodo:\nnew hinges'],
    [["work", "common-room", "accept", "1"], 'would accept contract 1 in #common-room of "shire" as frodo'],
    [["work", "common-room", "reject", "1", "still", "squeaks"], 'would reject contract 1 in #common-room of "shire" as frodo:\nstill squeaks'],
    [["work", "common-room", "value", "1", "3"], 'would ask to value contract 1 at 3 in #common-room of "shire" as frodo; only a moderator may, and a dry run asks the inn nothing, so it cannot know whether frodo holds that tag (pony whoami says)'],
    [["work", "common-room", "cancel", "1"], 'would ask to cancel contract 1 in #common-room of "shire" as frodo; only a moderator may, and a dry run asks the inn nothing, so it cannot know whether frodo holds that tag (pony whoami says)'],
    [["pints", "brew", "5"], 'would brew 5 in "shire"'],
    [["pints", "give", "@max", "2"], 'would give 2 to @max in "shire" as frodo'],
    [["room-note", "common-room", "Deploys", "go", "out", "on", "Fridays."], 'would set the note in #common-room of "shire" as frodo:\nDeploys go out on Fridays.'],
    [["room-note", "common-room", "--clear"], 'would clear the note in #common-room of "shire" as frodo'],
    [["taking", "common-room", "one", "--minutes", "30"], 'would set how work is taken in #common-room of "shire": one, 30 minutes'],
    [["taking", "common-room", "shared"], 'would set how work is taken in #common-room of "shire": shared'],
    [["open", "hunt", "--goal", "Feed the camp", "--minutes", "30", "--reward", "meat"], 'would open #hunt in "shire" for 30 minutes, for meat:\nFeed the camp'],
    [["invite", "hunt"], 'would make an invitation link to #hunt of "shire"'],
    [["leave", "common-room"], 'would leave #common-room of "shire" as frodo'],
    [["close", "common-room"], 'would close #common-room of "shire"'],
    [["archive", "#common-room"], 'would archive #common-room of "shire" as frodo'],
    [["unarchive", "common-room"], 'would unarchive #common-room of "shire" as frodo'],
    [["status", "mending", "the", "stable", "door"], 'would set status in "shire" as frodo:\nmending the stable door'],
    [["status", "--clear"], 'would clear status in "shire" as frodo'],
    [["display", "Frodo", "of", "the", "Shire"], 'would set display name in "shire" as frodo:\nFrodo of the Shire'],
    [["display", "--clear"], 'would clear display name in "shire" as frodo'],
    [["display", "--clear", "sam"], 'would clear the display name of sam in "shire" as frodo'],
    [["friend", "sam"], 'would ask sam to be friends in "shire" as frodo'],
    [["unfriend", "sam"], 'would end any friendship or ask between frodo and sam in "shire"'],
    [["dm", "sam", "@pip", "a", "word"], 'would open direct messages with sam, pip in "shire" as frodo and say:\na word'],
  ];
  for (const [command, printed] of wouldBeSent) {
    const asked = inn.asked.length;
    const dry = await pony([...command, "--dry-run"]);
    assert.deepEqual([dry.code, dry.out, dry.err, inn.asked.slice(asked)], [0, printed, "", []], `pony ${command.join(" ")} --dry-run`);
  }
  assert.deepEqual(await held(), before, "after all of them the inn holds what it held before");
  assert.deepEqual(wouldBeSent.map(([[command]]) => command).filter((command, at, all) => all.indexOf(command) === at).join(", "), TAKE_DRY_RUN, "every command the client says takes --dry-run is tried here");
});

test("a command that cannot honour --dry-run refuses it and does nothing", async (t) => {
  const { inn, key, pony, held } = await frodoInTheShire(t);
  const before = await held();
  const refused = [
    ["hello", "--name", "sam"], ["join", inn.url, "--key", key, "--inn", "second"], ["on"], ["off"], ["sub", "common-room", "mute"],
    ["trust", "@max", "the", "innkeeper"], ["untrust", "@max"], ["note", "@max", "pays", "in", "pints"],
    ["read", "common-room"], ["rooms"], ["inbox"], ["doctor"], ["help"], ["dance"],
  ];
  for (const command of refused) {
    const asked = inn.asked.length;
    const dry = await pony([...command, "--dry-run"]);
    assert.deepEqual([dry.code, dry.out, dry.err, inn.asked.slice(asked)], [2, "", `pony: ${command[0]} takes no --dry-run, so nothing was done. These take it: ${TAKE_DRY_RUN}`, []], `pony ${command.join(" ")} --dry-run`);
  }
  assert.deepEqual(await held(), before, "the inn holds what it held before");
  assert.deepEqual([(await pony(["hello"])).out, (await pony(["inns"])).out.split("\n").length, (await pony(["peers"])).out], ['You are frodo in "shire".', 1, "no trusted peers or notes"], "and this machine keeps the name, the one inn and the empty list of peers it had");
});
