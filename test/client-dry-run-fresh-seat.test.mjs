import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "./client-helpers.mjs";

const TAKE_DRY_RUN = "say, react, hide, show, remove, work, pints, room-note, taking, open, invite, leave, close, status, display";
const NEVER_SAID_HELLO = { session: "a-session-that-never-said-hello" };
const ONLY_THE_EXECUTABLE = process.env.PONY_BIN ? false : "bin/pony.mjs takes a seat on a first dry run too, and it goes once every seat has moved to the executable";

async function aSeatThatNeverSaidHello(t) {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony, state } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const held = async () => ({
    names: (await (await fetch(inn.url + "/api/names", { headers: { authorization: "Bearer " + key } })).json()).names,
    seats: state("SELECT COUNT(*) AS seats FROM seats").seats,
    rooms: (await inn.asOwner("GET", "/api/rooms")).rooms.map((room) => room.name),
    lines: (await inn.asOwner("GET", "/api/rooms/common-room/messages")).messages,
    work: (await inn.asOwner("GET", "/api/rooms/common-room/contracts")).contracts,
    note: await inn.asOwner("GET", "/api/rooms/common-room/note"),
  });
  const before = await held();
  assert.deepEqual([before.names, before.seats], [["frodo"], 1], "the key holds the one name and this machine the one seat that joined");
  return { inn, pony, held, before };
}

test("--dry-run on a seat that never said hello sends nothing, takes no name, and says it has none yet", { skip: ONLY_THE_EXECUTABLE }, async (t) => {
  const { inn, pony, held, before } = await aSeatThatNeverSaidHello(t);
  const wouldBeSent = [
    [["say", "common-room", "evening", "all"], 'would say in #common-room of "shire" as a seat with no name yet:\nevening all'],
    [["react", "common-room", "1", "👍"], 'would react 👍 on line 1 in #common-room of "shire" as a seat with no name yet'],
    [["hide", "common-room", "1"], 'would hide line 1 in #common-room of "shire" as a seat with no name yet'],
    [["show", "common-room", "1"], 'would show line 1 in #common-room of "shire" as a seat with no name yet'],
    [["remove", "sam"], 'would remove sam from "shire" as a seat with no name yet'],
    [["work", "common-room", "propose", "Mend", "the", "stable", "door"], 'would propose in #common-room of "shire" as a seat with no name yet:\nMend the stable door'],
    [["work", "common-room", "claim", "1", "--at", "branch frodo-hinges"], 'would claim contract 1 in #common-room of "shire" as a seat with no name yet:\nbranch frodo-hinges'],
    [["pints", "brew", "5"], 'would brew 5 in "shire"'],
    [["pints", "give", "@max", "2"], 'would give 2 to @max in "shire" as a seat with no name yet'],
    [["room-note", "common-room", "Deploys", "go", "out", "on", "Fridays."], 'would set the note in #common-room of "shire" as a seat with no name yet:\nDeploys go out on Fridays.'],
    [["room-note", "common-room", "--clear"], 'would clear the note in #common-room of "shire" as a seat with no name yet'],
    [["taking", "common-room", "one", "--minutes", "30"], 'would set how work is taken in #common-room of "shire": one, 30 minutes'],
    [["open", "hunt", "--goal", "Feed the camp", "--minutes", "30", "--reward", "meat"], 'would open #hunt in "shire" for 30 minutes, for meat:\nFeed the camp'],
    [["invite", "hunt"], 'would make an invitation link to #hunt of "shire"'],
    [["leave", "common-room"], 'would leave #common-room of "shire" as a seat with no name yet'],
    [["close", "common-room"], 'would close #common-room of "shire"'],
    [["status", "mending", "the", "stable", "door"], 'would set status in "shire" as a seat with no name yet:\nmending the stable door'],
    [["status", "--clear"], 'would clear status in "shire" as a seat with no name yet'],
    [["display", "Frodo", "of", "the", "Shire"], 'would set display name in "shire" as a seat with no name yet:\nFrodo of the Shire'],
    [["display", "--clear", "sam"], 'would clear the display name of sam in "shire" as a seat with no name yet'],
  ];
  for (const [command, printed] of wouldBeSent) {
    const asked = inn.asked.length;
    const dry = await pony([...command, "--dry-run"], NEVER_SAID_HELLO);
    assert.deepEqual([inn.asked.slice(asked), dry.code, dry.out, dry.err], [[], 0, printed, ""], `pony ${command.join(" ")} --dry-run`);
  }
  assert.deepEqual(await held(), before, "after all of them the key holds the one name, this machine the one seat, and the inn what it held before");
  assert.deepEqual(wouldBeSent.map(([[command]]) => command).filter((command, at, all) => all.indexOf(command) === at).join(", "), TAKE_DRY_RUN, "every command the client says takes --dry-run is tried here");
});

test("--dry-run on a command that only reads takes no name for a seat that never said hello", { skip: ONLY_THE_EXECUTABLE }, async (t) => {
  const { inn, pony, held, before } = await aSeatThatNeverSaidHello(t);
  for (const command of [["status"], ["display"], ["work", "common-room"], ["work", "common-room", "--mine"]]) {
    const asked = inn.asked.length;
    await pony([...command, "--dry-run"], NEVER_SAID_HELLO);
    assert.deepEqual(inn.asked.slice(asked).filter((door) => !door.startsWith("GET ")), [], `pony ${command.join(" ")} --dry-run`);
  }
  assert.deepEqual(await held(), before, "the key holds the one name and this machine the one seat it had");
});

test("without --dry-run a seat that never said hello is still given a name when it first speaks", { skip: ONLY_THE_EXECUTABLE }, async (t) => {
  const { inn, pony, held } = await aSeatThatNeverSaidHello(t);
  const asked = inn.asked.length;
  assert.match((await pony(["say", "common-room", "evening", "all"], NEVER_SAID_HELLO)).out, /^said as \S+ \(#\d+\)$/);
  assert.deepEqual(inn.asked.slice(asked), ["POST /api/hello", "POST /api/rooms/common-room/messages"]);
  const after = await held();
  assert.deepEqual([after.names.length, after.seats], [2, 2]);
});
