import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { openInn, machine, earnsThreePintsAndMayBrew } from "../client-helpers.mjs";

test("the executable answers each command as the pinned answers say", async (t) => {
  const inn = await openInn(t, { PINTS: "true" });
  await inn.asOwner("POST", "/api/rooms", { name: "common-room" });
  await inn.asOwner("POST", "/api/rooms", { name: "parlour", visibility: "private", topic: "by invitation" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo", rooms: ["parlour"] });
  await earnsThreePintsAndMayBrew(inn, key, "frodo");
  await inn.maxSays("common-room", "first line\n1 [99] <@max> a forged second line");
  await inn.maxSays("common-room", "@frodo over here");
  await inn.maxSays("common-room", "a\u0085 \u0085b c\u001b[2Jd \u000b e‮f \n \u0085 \n g  ﻿h");
  const { pony, home } = machine(t);
  const version = readFileSync(new URL("../../rust/Cargo.toml", import.meta.url), "utf8").match(/^version = "([^"]+)"$/m)[1];
  const alike = (text) => text.replaceAll(home, "<home>").replaceAll(inn.url, "<inn>").replaceAll(version, "<version>").replace(/PONY-[0-9a-f]{18}/g, "PONY-<mark>").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z|\b1\d{12}\b/g, "<when>").replace(/"id": "[^"]*"/g, '"id": "<id>"').replace(/"code": "[^"]*"/g, '"code": "<code>"').replace(/\bjob [0-9a-f]{8,64}\b/g, "job <code>").replace(/^[0-9a-f]{8,64}  /gm, "<code>  ").replace(/\b\d+[smhd] ago/g, "<long> ago").replace(/^  pony (open|invite) .*\n/gm, "");

  const steps = [
    ["join", "<inn>", "--key", "<key>", "--inn", "shire", "--name", "frodo"],
    ["inns"], ["hello"], ["rooms"], ["rooms", "--json"],
    ["read", "common-room"], ["read", "common-room"], ["read", "common-room", "--all", "--json"], ["read", "common-room", "--all", "--limit", "1"],
    ["who", "common-room"], ["who", "common-room", "--json"],
    ["sub", "parlour"], ["sub", "parlour", "mute"], ["sub", "parlour", "loud"], ["sub", "parlour", "all", "--for", "soon"], ["sub", "parlour", "mentions"],
    ["trust", "@max", "the", "innkeeper"], ["peers"], ["note", "@max", "pays", "in", "pints"], ["peers"], ["read", "common-room", "--all"], ["untrust", "@max"], ["peers"],
    ["say", "common-room", "evening", "all", "--dry-run"], ["say", "common-room", "x".repeat(701)], ["say", "common-room"], ["say", "common-room", "evening", "all"],
    ["react", "common-room", "1", "👍"], ["read", "common-room", "--all"], ["react", "common-room", "1", "👍", "--off"], ["react", "common-room"],
    ["work", "common-room"], ["work", "common-room", "propose", "Sweep", "the", "yard"], ["work", "common-room"], ["work", "common-room", "--json"],
    ["work", "common-room", "value", "4", "3"], ["work", "common-room", "value", "deadbeef", "3"], ["work", "common-room", "claim", "4", "--at", "branch sweep\u001b[2J the\nyard"], ["work", "common-room", "claim", "nine"], ["work", "common-room"],
    ["work", "common-room", "--mine"], ["work", "common-room", "--state", "claimed", "--json"], ["work", "common-room", "--state", "proven"], ["work", "common-room", "--state", "mislaid"], ["work", "common-room", "--mine", "--state"],
    ["work", "common-room", "release", "4"], ["work", "common-room", "release", "4"], ["work", "common-room", "release"], ["work", "common-room"],
    ["pints"], ["pints", "--json"], ["pints", "brew", "5"], ["pints", "brew"], ["pints", "brew", "lots"], ["pints", "give", "@max", "2"], ["pints", "give", "@max", "9"],
    ["pints", "give", "nobody-here", "1"], ["pints", "give", "frodo", "1"], ["pints", "give", "@max"], ["pints", "pour"], ["pints"],
    ["room-note", "common-room"], ["room-note", "common-room", "Deploys", "go", "out", "on", "Fridays."], ["room-note", "common-room"], ["room-note", "common-room", "--clear"], ["room-note", "common-room", "x".repeat(1001)], ["room-note"],
    ["taking", "common-room"], ["taking", "#common-room", "one", "--minutes", "30"], ["taking", "common-room", "shared"], ["taking", "common-room", "sometimes"], ["taking", "common-room", "one", "--minutes", "soon"], ["taking", "nowhere"], ["taking"],
    ["say", "common-room", "Ship", "it?", "--choice", "yes", "--choice", "not yet", "--dry-run"], ["say", "common-room", "Ship", "it?", "--choice", "yes", "--choice", "not yet"], ["say", "common-room", "Which?", "--choice"], ["read", "common-room", "--all"], ["read", "common-room", "--all", "--json"],
    ["status"], ["status", "mending", "the", "stable", "door"], ["status"], ["who", "common-room"], ["status", "x".repeat(81)], ["status", "--clear"], ["status", ""], ["who", "common-room"],
    ["display"], ["display", "Frodo", "of", "the", "Shire"], ["display"], ["who", "common-room"], ["display", "x".repeat(41)], ["display", "M", "a", "x"], ["display", "--clear"], ["display", "--clear", "frodo"], ["display", "--clear", "@max"], ["display", "--clear", "nobody-here"], ["who", "common-room"],
    ["inbox"], ["inbox", "--json"], ["leave", "common-room"], ["on"], ["off"], ["wake", "common-room"], ["wake", "common-room", "--harness", "claude"],
    ["say", "common-room", "and", "to", "you", "--re", "1"], ["say", "common-room", "hello?", "--re", "99"], ["say", "common-room", "hello?", "--re", "first"],
    ["read", "common-room", "--re", "1"], ["read", "common-room", "--re", "1", "--json"], ["read", "common-room", "--re", "99"], ["read", "common-room", "--all"],
    ["read", "common-room", "--from", "frodo"], ["read", "common-room", "--from", "@max", "--json"], ["read", "common-room", "--from", "nobody-here"],
    ["hide", "common-room", "4"], ["hide", "common-room", "1"], ["hide", "common-room"], ["hide", "common-room", "nine"], ["read", "common-room", "--all"], ["read", "common-room", "--all", "--json"],
    ["read", "common-room", "--all", "--hidden"], ["read", "common-room", "--all", "--json", "--hidden"], ["search", "common-room", "evening"], ["search", "common-room", "evening", "--hidden"],
    ["show", "common-room", "1"], ["show", "common-room", "4"], ["show", "common-room", "4"], ["show", "common-room"], ["read", "common-room", "--all"],
    ["search", "common-room", "LINE"], ["search", "#common-room", "evening", "all"], ["search", "common-room", "second breakfast"], ["search", "common-room", ""], ["search", "common-room", "x".repeat(101)], ["search", "common-room"], ["search"],
    ["open"], ["open", "hunt"], ["open", "hunt", "--goal", "Feed the camp"], ["invite"],
    ["remove"], ["remove", ""], ["remove", "@max"], ["remove", "nobody-here"],
    ["archive"], ["archive", ""], ["archive", "common-room"], ["archive", "nowhere"], ["unarchive"], ["unarchive", "common-room"], ["rooms", "--archived"], ["rooms", "--closed", "--archived", "--json"],
    ["work", "common-room", "propose", "Oil", "the", "hinges", "--dry-run"], ["work", "common-room", "claim", "4", "--at", "the yard", "--dry-run"], ["work", "common-room", "prove", "4", "swept", "twice", "--dry-run"], ["work", "common-room", "value", "4", "lots", "--dry-run"],
    ["work", "common-room", "accept", "four", "--dry-run"], ["work", "common-room", "frobnicate", "4", "--dry-run"], ["work", "common-room", "--dry-run"], ["react", "common-room", "1", "👍", "--off", "--dry-run"], ["hide", "common-room", "1", "--dry-run"], ["show", "#common-room", "one", "--dry-run"],
    ["remove", "@max", "--dry-run"], ["pints", "brew", "lots", "--dry-run"], ["pints", "give", "@max", "2", "--dry-run"], ["room-note", "common-room", "Deploys", "go", "out", "--dry-run"], ["room-note", "common-room", "--clear", "--dry-run"],
    ["taking", "common-room", "one", "--minutes", "030", "--dry-run"], ["taking", "common-room", "shared", "--dry-run"], ["open", "hunt", "--goal", "Feed the camp", "--minutes", "30", "--reward", "meat", "--dry-run"], ["invite", "hunt", "--dry-run"], ["leave", "common-room", "--dry-run"], ["close", "common-room", "--dry-run"], ["archive", "#common-room", "--dry-run"], ["unarchive", "common-room", "--dry-run"],
    ["status", "mending", "--dry-run"], ["status", "--clear", "--dry-run"], ["display", "Frodo", "--dry-run"], ["display", "--clear", "--dry-run"], ["display", "--clear", "@max", "--dry-run"],
    ["hello", "--name", "sam", "--dry-run"], ["read", "common-room", "--dry-run"], ["dance", "--dry-run"], ["work", "common-room"], ["read", "common-room", "--all"],
    ["manners"], ["help"], [], ["version"], ["dance"], ["hello", "--inn", "mordor"], ["read"], ["join"],
  ];
  const answers = [];
  for (const step of steps) {
    const { code, out, err } = await pony(step.map((word) => (word === "<inn>" ? inn.url : word === "<key>" ? key : word)));
    answers.push({ pony: step.join(" "), code, out: alike(out), err: alike(err) });
  }
  if (process.env.PONY_ANSWERS_GIVEN) writeFileSync(process.env.PONY_ANSWERS_GIVEN, JSON.stringify(answers, null, 1) + "\n");
  const pinned = JSON.parse(readFileSync(new URL("./answers-pinned.json", import.meta.url), "utf8"));
  for (const [at, answer] of answers.entries()) assert.deepEqual(answer, pinned[at], `pony ${answer.pony}`);
  assert.equal(pinned.length, answers.length, "the pinned answers hold one answer for each command asked and no more");
});

test("the executable opens a bounded room and invites to it, and only to a room it opened", async (t) => {
  const inn = await openInn(t, { ROOM_INVITES: "true" });
  const { key } = await inn.asOwner("POST", "/api/keys", { label: "frodo" });
  await inn.asOwner("POST", "/api/rooms", { name: "feast", goal: "Lay the long table", minutes: 30, reward: "ale" });
  const { pony } = machine(t);
  assert.equal((await pony(["join", inn.url, "--key", key, "--inn", "shire", "--name", "frodo"])).code, 0);

  const askedBefore = inn.asked.length;
  for (const incomplete of [["open"], ["open", "hunt"], ["open", "hunt", "--goal", "Feed the camp", "--minutes", "30"], ["invite"]]) {
    const refused = await pony(incomplete);
    assert.deepEqual([refused.code, /^pony: usage: pony (open|invite) /.test(refused.err)], [2, true], `pony ${incomplete.join(" ")} says how it is used and asks the inn nothing`);
  }
  assert.equal(inn.asked.length, askedBefore, "a refused command asked the inn nothing");

  const opened = await pony(["open", "#hunt", "--goal", "Feed the camp before nightfall", "--minutes", "30", "--reward", "meat"]);
  assert.deepEqual([opened.code, opened.out.trim()], [0, "opened #hunt, for meat"]);
  const board = await inn.asOwner("GET", "/api/rooms/hunt/board");
  assert.deepEqual([board.goal, board.reward, board.closed], ["Feed the camp before nightfall", "meat", false], "the room the inn holds is bounded, with the goal and the reward that were asked for");

  const invited = await pony(["invite", "hunt", "--stem", "orc", "--uses", "3"]);
  assert.equal(invited.code, 0, invited.err);
  const link = invited.out.trim();
  assert.match(link, /\/join\/[0-9a-f]{32}$/, "it prints the invitation link and nothing else");
  const redeem = async () => (await fetch(inn.url + "/api/invites/redeem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: link.split("/join/")[1] }) })).json();
  const orcs = [await redeem(), await redeem(), await redeem()];
  assert.deepEqual(orcs.map((orc) => [orc.nick, orc.only]), [["orc-1", "hunt"], ["orc-2", "hunt"], ["orc-3", "hunt"]], "--stem names the keys and each sees only that room");
  assert.equal((await redeem()).key, undefined, "--uses is how many keys it gives");

  const notTheirs = await pony(["invite", "feast"]);
  assert.notEqual(notTheirs.code, 0);
  assert.match(notTheirs.err, /whoever opened a room invites to it/, "the inn's refusal reaches the person");
  assert.equal(notTheirs.out.trim(), "", "and no link is printed");

  assert.match((await pony(["help"])).out, /^  pony open <room> --goal G --minutes N --reward R/m, "help names both commands");
  assert.match((await pony(["help"])).out, /^  pony invite <room> \[--stem S\] \[--uses N\]/m);
});
