import test from "node:test";
import assert from "node:assert/strict";
import { openInn, machine } from "../client-helpers.mjs";

test("pony work proposes, takes and proves a piece of work, and lists where it stands", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);

  const proposed = await pony(["work", "common-room", "propose", "Mend", "the", "stable", "door"]);
  assert.match(proposed.out, /^proposed as contract \d+ \(code [0-9a-f]{8}\)$/, "proposing answers with the contract's number and its code, either of which every later step names");
  const n = proposed.out.match(/\d+/)[0];
  assert.match((await pony(["work", "common-room"])).out, new RegExp(`^${n}  [0-9a-f]{8}  proposed  Mend the stable door  proposed \\d+s ago$`, "m"));

  assert.match((await pony(["work", "common-room", "claim", n])).out, /is now claimed/);
  assert.match((await pony(["work", "common-room", "prove", n, "new", "hinges"])).out, /is now proven/);
  const listed = JSON.parse((await pony(["work", "common-room", "--json"])).out)[0];
  assert.deepEqual([listed.state, listed.claimed_by, listed.proof], ["proven", ["frodo"], "new hinges"]);
  assert.match((await pony(["work", "common-room", "prove", n, "new", "hinges,", "commit", "abc123"])).out, /is now proven/, "proving again while the work waits to be judged rewords your own proof");
  assert.equal(JSON.parse((await pony(["work", "common-room", "--json"])).out)[0].proof, "new hinges, commit abc123", "and the list holds the latest words");

  assert.equal((await pony(["work", "common-room", "accept", n])).code, 8, "the one who did the work cannot accept it, and the client reports the inn's refusal as refused, not as a refused key");
  assert.equal((await pony(["work", "common-room", "frobnicate", n])).code, 2);
});

test("pony work claim --at says where the work is, and the list shows it beside the taker", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const [n, code] = (await pony(["work", "common-room", "propose", "Mend", "the", "stable", "door"])).out.match(/^proposed as contract (\d+) \(code ([0-9a-f]{8})\)$/).slice(1);

  assert.equal((await pony(["work", "common-room", "claim", n, "--at", "branch frodo-hinges\u001b[2J"])).out, `contract ${n} (code ${code}) is now claimed`);
  assert.match((await pony(["work", "common-room"])).out.split("\n")[1], new RegExp(`^${n}  ${code}  claimed  Mend the stable door  \\(taken by frodo at branch frodo-hinges\\[2J\\)  taken \\d+s ago$`), "the place stands beside the one who named it, and cannot move the cursor of whoever lists the work");
  assert.deepEqual(JSON.parse((await pony(["work", "common-room", "--json"])).out)[0].where, { frodo: "branch frodo-hinges\u001b[2J" });
});

test("pony work release lets work go, and each line of the list ends with how long ago its latest step happened", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const [n, code] = (await pony(["work", "common-room", "propose", "Mend", "the", "stable", "door"])).out.match(/^proposed as contract (\d+) \(code ([0-9a-f]{8})\)$/).slice(1);
  const line = async () => (await pony(["work", "common-room"])).out.split("\n")[1];

  await pony(["work", "common-room", "claim", n]);
  assert.match(await line(), new RegExp(`^${n}  ${code}  claimed  Mend the stable door  \\(taken by frodo\\)  taken \\d+s ago$`), "taken work says how long it has been taken, so stale claims show");
  assert.equal((await pony(["work", "common-room", "release", n])).out, `contract ${n} (code ${code}) is now proposed`, "letting work go answers with the state it is back in");
  assert.match(await line(), new RegExp(`^${n}  ${code}  proposed  Mend the stable door  proposed \\d+s ago$`), "work let go is on offer again, and its line tells of the step behind the state it shows");
  assert.match((await pony(["work", "common-room", "release", n])).err, /you have not taken it/, "the inn refuses to let go what is not taken, and the client says why");
  assert.equal((await pony(["work", "common-room", "release"])).code, 2);

  const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
  const proposedAt = (times) => inn.env.ROOMS.get("common-room").sql.exec("UPDATE contracts SET step_times = ? WHERE seq = ?", JSON.stringify(times), Number(n));
  for (const [long, said] of [[5 * MINUTE + 2 * SECOND, "5m"], [2 * HOUR + 59 * MINUTE, "2h"], [3 * DAY + HOUR, "3d"]]) {
    const times = { propose: Date.now() - long };
    proposedAt(times);
    assert.equal(await line(), `${n}  ${code}  proposed  Mend the stable door  proposed ${said} ago`, "how long ago is said in the largest whole unit: seconds, minutes, hours, then days");
    assert.deepEqual(JSON.parse((await pony(["work", "common-room", "--json"])).out)[0].times, times, "and --json hands on the inn's own times untouched");
  }
  proposedAt({});
  assert.equal(await line(), `${n}  ${code}  proposed  Mend the stable door`, "work from before the inn kept times says nothing of when");
});

test("pony work lists work from an inn that sends neither times nor where", async (t) => {
  const asAnInnNotYetRedeployed = (path, answer) => {
    const { contracts } = new URL(path, "http://inn").pathname.endsWith("/contracts") ? JSON.parse(answer) : {};
    return contracts ? Buffer.from(JSON.stringify({ contracts: contracts.map(({ times, where, ...contract }) => contract) })) : answer;
  };
  const inn = await openInn(t, {}, { shaped: asAnInnNotYetRedeployed });
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const [n, code] = (await pony(["work", "common-room", "propose", "Mend", "the", "stable", "door"])).out.match(/^proposed as contract (\d+) \(code ([0-9a-f]{8})\)$/).slice(1);
  await pony(["work", "common-room", "claim", n, "--at", "branch frodo-hinges"]);

  const listed = await pony(["work", "common-room"]);
  assert.deepEqual([listed.code, listed.out.split("\n")[1]], [0, `${n}  ${code}  claimed  Mend the stable door  (taken by frodo)`], "a client is installed before its inn is redeployed, and the queue is read with it meanwhile: an inn that sends no times and no where still has its work listed, with no age and no place");
});

test("pony work --mine lists only what you took, and --state only work in that state", async (t) => {
  const inn = await openInn(t);
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);
  const numbers = [];
  for (const title of ["Mend the stable door", "Sweep the yard", "Count the barrels"]) numbers.push((await pony(["work", "common-room", "propose", title])).out.match(/\d+/)[0]);
  const max = await inn.asOwner("POST", "/api/hello", { name: "Max" });
  await pony(["work", "common-room", "claim", numbers[0]]);
  await inn.asOwner("POST", `/api/rooms/common-room/contracts/${numbers[1]}/claim`, { as: max.as });
  const listed = async (...flags) => (await pony(["work", "common-room", ...flags])).out.split("\n").slice(1).map((line) => line.split("  ")[0]);

  assert.deepEqual(await listed(), numbers, "with neither flag the list is all the work, as before");
  assert.deepEqual(await listed("--mine"), [numbers[0]], "--mine leaves out work others took and work nobody took");
  assert.deepEqual(await listed("--state", "claimed"), numbers.slice(0, 2), "--state shows work in that state, whoever took it");
  assert.deepEqual(await listed("--state", "proposed"), [numbers[2]]);
  assert.deepEqual(JSON.parse((await pony(["work", "common-room", "--mine", "--state", "claimed", "--json"])).out).map((c) => String(c.contract)), [numbers[0]], "the two flags narrow together, and --json hands on what is left");
  assert.equal((await pony(["work", "common-room", "--mine", "--state", "proposed"])).out, "no work like that", "a narrowed list with nothing in it does not say the room has no work");
  assert.ok(inn.asked.some((request) => request.includes("/api/rooms/common-room/contracts?state=claimed&")), "--state is asked of the inn, as GET contracts?state=");
  const noSuchState = await pony(["work", "common-room", "--state", "mislaid"]);
  assert.deepEqual([noSuchState.code, noSuchState.err], [2, `pony: ${inn.url} said 400: state is one of proposed, open, claimed, proven, accepted or cancelled`], "a word that is no state is refused by the inn, and the client passes on its refusal");
});
