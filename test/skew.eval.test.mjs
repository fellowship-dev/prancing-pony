import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { OWNER, makeEnv, readThroughTheFence, seatsAt, serverOn, settle, worker } from "./inn.mjs";
import { Directory, Room } from "../src/index.ts";
import { approve, CALLBACK, CLAUDE, exchange, innThatSignsIn, pkce, refresh } from "./sign-in.mjs";

const WORKS = "works";
const REFUSALS_ALLOWED = [];

const OLDER = process.env.PONY_OLDER || "";
const olderDoors = OLDER && resolve(OLDER, "src/index.ts");
if (OLDER && !existsSync(olderDoors)) throw new Error(`PONY_OLDER is ${OLDER} and there is no src/index.ts in it: check an older commit out there`);
const older = OLDER ? await import(pathToFileURL(olderDoors).href) : null;
const withoutOlder = older ? false : "NOT RUN: PONY_OLDER names no checkout of an older commit, so no door here was tried against the rooms and the directory of older code";
const NEWER = { Room, Directory };

test("ordinary invitations work during an agent-first rollout and keep their scope across the upgrade", { skip: withoutOlder }, async () => {
  const env = makeEnv({ AGENT_FIRST_INVITES: "true" }, { Directory: older.Directory });
  const call = serverOn(env);
  const invite = (body) => call("POST", "/api/invites", OWNER, body);
  const redeem = (code, name, participant) => call("POST", "/api/invites/redeem", null, { code, name, participant });
  const ordinary = await invite({ uses: 2 });
  const first = await redeem(ordinary.data.code, "sam", "agent");
  assert.equal(first.status, 201);
  if (!older.Directory.prototype.createPairedInvite) {
    const refused = await invite({ agent_first: true });
    assert.equal(refused.status, 503);
    assert.equal(refused.data.link, undefined);
  }
  env.DIRECTORY.wakesAs(Directory);
  const second = await redeem(ordinary.data.code, "pip", "person");
  assert.equal(second.status, 201);
  const roster = await call("GET", "/api/workspace/members", first.data.key);
  assert.deepEqual(roster.data.members.map(({ nick }) => nick), ["pip", "sam"]);
  const pair = await invite({ agent_first: true });
  assert.equal(pair.status, 201);
  assert.equal((await redeem(pair.data.code, "robin", "agent")).status, 201);
});

test("an existing seat survives an OAuth rollout in either order", { skip: withoutOlder }, async () => {
  const label = "linked-fixture";
  const inn = await innThatSignsIn({ OAUTH_EXISTING_SEAT: [CLAUDE, CALLBACK, label, "reader", "lobby", "host"].join(",") }, { Directory: older.Directory });
  const { env, call } = inn;
  const olderCall = serverOn(env, older.default);
  await call("POST", "/api/rooms", OWNER, { name: "lobby" });
  const reader = await seatsAt(call)(label, "reader", [], ["stable"]);
  const { verifier, challenge } = pkce();
  const request = await inn.begin({ code_challenge: challenge });
  const preview = () => approve(env, { request, key: OWNER, previewSeatLink: true });
  const hadLinks = typeof older.Directory.prototype.approveSeatLink === "function";
  if (!hadLinks) assert.equal((await preview()).status, 503);
  env.DIRECTORY.wakesAs(Directory);
  const { data: { consent } } = await preview();
  const { code } = await approve(env, { request, key: OWNER, seatLink: consent });
  const { data: tokens, status } = await exchange(env, { code, code_verifier: verifier });
  assert.equal(status, 200);
  const mcpInit = { jsonrpc: "2.0", id: 1, method: "initialize" };
  assert.equal((await olderCall("POST", "/mcp", tokens.access_token, mcpInit)).status, hadLinks ? 200 : 401);
  assert.equal((await olderCall("GET", "/api/rooms/stable/messages", reader.key)).status, 200);

  env.DIRECTORY.wakesAs(older.Directory);
  assert.equal((await call("POST", "/mcp", tokens.access_token, mcpInit)).status, hadLinks ? 200 : 401);
  assert.equal((await call("GET", "/api/rooms/stable/messages", reader.key)).status, 200);
  if (!hadLinks) {
    const olderRotation = await refresh(env, { refresh_token: tokens.refresh_token });
    if (olderRotation.status === 200) assert.equal((await call("POST", "/mcp", olderRotation.data.access_token, mcpInit)).status, 401);
    assert.equal((await call("GET", "/api/rooms/stable/messages", reader.key)).status, 200);
  }
});

function innOf({ classes = NEWER, doors = worker, side = "" } = {}) {
  const env = makeEnv({ PINTS: "true" }, classes);
  const inn = { env, doors, side, answers: [], seats: {}, jobs: {} };
  inn.call = async (method, path, key, body) => {
    const answered = await serverOn(env, inn.doors)(method, path, key, body);
    await settle();
    inn.answers.push({ door: `${method} ${path.replace(/\?.*/, "")}`, status: answered.status, said: answered.data?.error ?? "" });
    return answered;
  };
  inn.tool = async (who, name, given = {}) => {
    const answered = await serverOn(env, inn.doors)("POST", "/mcp", who.key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { room: WORKS, as: who.as, ...given } } });
    await settle();
    const result = answered.data?.result;
    const text = result?.content?.[0]?.text ?? "";
    const refused = !result || result.isError;
    inn.answers.push({ door: `tool ${name}`, status: refused ? `refused over ${answered.status}` : answered.status, said: refused ? text || answered.data?.error?.message || "" : "" });
    return refused ? {} : factsIn(text);
  };
  inn.at = (who, path, body = {}) => inn.call("POST", `/api/rooms/${WORKS}/contracts${path}`, who.key, { as: who.as, ...body });
  inn.says = (who, body) => inn.call("POST", `/api/rooms/${WORKS}/messages`, who.key, { as: who.as, body });
  inn.fault = (door, said) => inn.answers.push({ door, status: "fault", said });
  inn.named = (job) => (inn.doors === worker ? job.contract : job.contract ?? job.code);
  return inn;
}

function factsIn(text) {
  for (const read of [readThroughTheFence, JSON.parse]) {
    try { return read(text); } catch {}
  }
  return {};
}

const faultsOf = (inn) => inn.answers.filter((answer) => !(typeof answer.status === "number" && answer.status < 300) && !REFUSALS_ALLOWED.some((allowed) => allowed.door === answer.door && allowed.status === answer.status));

async function firstHalf(inn) {
  const { call, tool, at, says, side, named } = inn;
  await call("POST", "/api/rooms", OWNER, { name: WORKS });
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label: label + side })).data.key;
    const me = (await call("POST", "/api/hello", key, { name: name + side })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name: me.nick, tag });
    return { key, as: me.as, nick: me.nick };
  };
  const nob = await seat("nob", "nob", ["moderator"]);
  const butterbur = await seat("barliman", "butterbur", ["human"]);
  const sam = await seat("sam", "samwise");
  const pip = await seat("pip", "pippin");
  Object.assign(inn.seats, { nob, butterbur, sam, pip });
  await call("POST", "/api/pints/brew", OWNER, { pints: 40 });
  await call("POST", `/api/rooms/${WORKS}/taking`, OWNER, { one_taker: false });

  const first = (await says(sam, `the stable door hangs loose${side}`)).data;
  const slip = (await says(sam, `the key is under the mat${side}`)).data;
  await call("GET", `/api/rooms/${WORKS}/messages?after=0&limit=50&as=${encodeURIComponent(pip.as)}`, pip.key);
  await call("POST", `/api/rooms/${WORKS}/reactions`, pip.key, { as: pip.as, to: first.seq, emoji: "👍" });
  await call("POST", `/api/rooms/${WORKS}/messages/${slip.seq}/hide`, sam.key, { as: sam.as });
  await call("POST", `/api/rooms/${WORKS}/messages/${slip.seq}/show`, sam.key, { as: sam.as });
  await call("POST", `/api/rooms/${WORKS}/messages/${slip.seq}/hide`, nob.key, { as: nob.as });
  await call("GET", `/api/rooms/${WORKS}/search?q=stable`, sam.key);
  await call("POST", `/api/rooms/${WORKS}/note`, nob.key, { as: nob.as, body: "Mind the ponies." });
  await call("POST", "/api/status", sam.key, { as: sam.as, status: "at the stable" });

  const door = (await at(sam, "", { title: `Mend the stable door${side}` })).data;
  await at(nob, `/${named(door)}/value`, { pints: 4 });
  await at(sam, `/${named(door)}/claim`, { at: "branch stable-door" });
  await at(sam, `/${named(door)}/release`);
  await at(sam, `/${named(door)}/claim`);
  await at(pip, `/${named(door)}/claim`);
  await at(sam, `/${named(door)}/proof`, { body: "new hinges" });

  const well = (await at(sam, "", { title: `Dig a second well${side}` })).data;
  await at(nob, `/${named(well)}/value`, { pints: 3 });
  await at(pip, `/${named(well)}/claim`);

  const yard = await tool(sam, "propose", { title: `Sweep the yard${side}` });
  await tool(nob, "value", { contract: named(yard), pints: 2 });
  await tool(pip, "claim", { contract: named(yard) });
  await tool(pip, "prove", { contract: named(yard), body: "swept, see the yard" });
  await tool(butterbur, "accept", { contract: named(yard) });
  Object.assign(inn.jobs, { door, well, yard });
}

async function secondHalf(inn, carried) {
  const { call, tool, at, says, side, named } = inn;
  const { nob, butterbur, sam, pip } = inn.seats;
  const { door, well } = inn.jobs;
  await at(butterbur, `/${named(door)}/reject`, { body: "the latch" });
  await at(sam, `/${named(door)}/proof`, { body: "latch and hinges" });
  await at(butterbur, `/${named(door)}/accept`);
  await at(pip, `/${named(well)}/release`);
  await at(nob, `/${named(well)}/cancel`, { body: "no water there" });

  const gate = (await at(pip, "", { title: `Oil the gate${side}` })).data;
  await at(nob, `/${named(gate)}/value`, { pints: 5 });
  await at(sam, `/${named(gate)}/claim`);
  await at(sam, `/${named(gate)}/proof`, { body: "it swings quietly" });
  await at(butterbur, `/${named(gate)}/accept`);

  const roof = await tool(sam, "propose", { title: `Patch the roof${side}` });
  await tool(nob, "value", { contract: named(roof), pints: 1 });
  await tool(sam, "claim", { contract: named(roof) });
  await tool(sam, "release", { contract: named(roof) });
  await tool(sam, "claim", { contract: named(roof) });
  await tool(sam, "prove", { contract: named(roof), body: "one slate" });
  await tool(butterbur, "reject", { contract: named(roof), body: "it still drips" });
  await tool(nob, "cancel", { contract: named(roof), body: "the thatcher comes" });
  await tool(sam, "contracts");
  await tool(sam, "read", { after: 0, limit: 20 });
  const said = await tool(sam, "say", { body: `the gate is oiled${side}` });
  await tool(pip, "react", { to: said.seq, emoji: "🍺" });
  await tool(sam, "hide_line", { line: said.seq });
  await tool(sam, "show_line", { line: said.seq });
  await tool(sam, "who");
  await tool(sam, "pints");

  await call("POST", "/api/pints/give", sam.key, { as: sam.as, to: nob.nick, pints: 1 });
  await says(pip, `good work${side}`);
  if (carried.length) {
    const taken = await call("POST", `/api/rooms/${WORKS}/import`, OWNER, { records: carried });
    if (taken.data?.rejected !== 0 || taken.data?.added !== carried.length) inn.fault("import", `of ${carried.length} records carried in, ${taken.data?.added} were added and ${taken.data?.rejected} rejected`);
    const again = await call("POST", `/api/rooms/${WORKS}/import`, OWNER, { records: carried });
    if (again.data?.added !== 0) inn.fault("import", `the same records carried in again added ${again.data?.added}`);
  }
  await call("POST", `/api/rooms/${WORKS}/leave`, pip.key, { as: pip.as });
  await call("POST", "/api/hello", pip.key, { name: pip.nick });
}

async function reads(inn) {
  const { call } = inn;
  const { sam } = inn.seats;
  const jobs = (await call("GET", `/api/rooms/${WORKS}/contracts`, OWNER)).data?.contracts ?? [];
  const tally = (await call("GET", "/api/pints", OWNER)).data;
  const lines = (await call("GET", `/api/rooms/${WORKS}/messages?after=0&limit=200`, OWNER)).data?.messages ?? [];
  const asSam = `?as=${encodeURIComponent(sam.as)}`;
  for (const path of [`/api/rooms/${WORKS}/who`, `/api/rooms/${WORKS}/note`, `/api/rooms/${WORKS}/taking`, `/api/rooms/${WORKS}/contracts?state=accepted`, "/api/rooms", "/api/names", "/api/gravestones", "/api/status" + asSam, "/api/pints"]) {
    await call("GET", path, sam.key);
  }
  for (const path of ["/api/tags", "/api/keys"]) await call("GET", path, OWNER);
  return { jobs, tally, lines };
}

const asItEnds = ({ jobs, tally, lines }) => ({
  jobs: jobs.map(({ title, state, validated, pints, valued_by, proposed_by, claimed_by, split }) => ({ title, state, validated, pints, valued_by, proposed_by, claimed_by, split })).sort((a, b) => (a.title < b.title ? -1 : 1)),
  tally,
  lines: lines.length,
});

const recordsOf = ({ lines }) => lines.map(({ id, ts, nick, body, sig, kind, ref }) => ({ id, ts, nick, body, sig, kind, ref }));

async function walked(inn, carried, halves = [firstHalf, secondHalf]) {
  try {
    for (const half of halves) await half(inn, carried);
    inn.read = await reads(inn);
  } catch (error) {
    inn.fault("the walk stopped", String(error?.stack || error).split("\n").slice(0, 3).join(" | "));
    inn.read ??= { jobs: [], tally: null, lines: [] };
  }
  return inn;
}

const farHost = await walked(innOf({ side: "-far" }), []);
const CARRIED = recordsOf(farHost.read);
const allNew = await walked(innOf(), CARRIED);

test("the walk this eval takes is answered at every door by an inn that is all of this commit", () => {
  assert.deepEqual(faultsOf(farHost), []);
  assert.deepEqual(faultsOf(allNew), []);
  const ended = asItEnds(allNew.read);
  assert.deepEqual(ended.jobs.map((job) => [job.title, job.state]), [
    ["Dig a second well", "cancelled"], ["Dig a second well-far", "cancelled"],
    ["Mend the stable door", "accepted"], ["Mend the stable door-far", "accepted"],
    ["Oil the gate", "accepted"], ["Oil the gate-far", "accepted"],
    ["Patch the roof", "cancelled"], ["Patch the roof-far", "cancelled"],
    ["Sweep the yard", "accepted"], ["Sweep the yard-far", "accepted"],
  ], "every job was walked to its end, and so was every job carried in from another host");
  assert.deepEqual([ended.tally.set_aside, ended.tally.cellar], [0, 29], "nothing stays set aside once every job is finished, and the cellar gave the 4, 2 and 5 pints of the three jobs accepted here");
  assert.equal(Object.values(ended.tally.balances).reduce((sum, pints) => sum + pints, 0), 11, "which their takers hold");
});

const SKEWS = [
  ["the room and the directory are both of the older commit", () => ({ Room: older.Room, Directory: older.Directory })],
  ["the room is of the older commit and the directory of this one", () => ({ Room: older.Room, Directory })],
  ["the directory is of the older commit and the room of this one", () => ({ Room, Directory: older.Directory })],
];

for (const [when, classes] of SKEWS) {
  test(`this commit's doors answer every step with no 500 and no refusal while ${when}, and the inn ends as one that is all of this commit`, { skip: withoutOlder }, async () => {
    const inn = await walked(innOf({ classes: classes() }), CARRIED);
    assert.deepEqual(faultsOf(inn), []);
    assert.deepEqual(asItEnds(inn.read), asItEnds(allNew.read));
  });
}

const OLDER_DOORS_OVER = [["the room and the directory are both of this commit", () => NEWER], ...SKEWS.slice(1)];

for (const [when, classes] of OLDER_DOORS_OVER) {
  test(`the older commit's doors answer every step with no 500 and no refusal while ${when}, and the inn's jobs with their state, worth, takers and split, its tally of pints and the number of its lines end as in one that is all of this commit`, { skip: withoutOlder }, async () => {
    const inn = await walked(innOf({ classes: classes(), doors: older.default }), CARRIED);
    assert.deepEqual(faultsOf(inn), []);
    assert.deepEqual(asItEnds(inn.read), asItEnds(allNew.read));
  });
}

test("an inn of the older commit that wakes as this commit over what it stored reads its jobs, takers and pints the same, takes every later step and ends as one that was always of this commit", { skip: withoutOlder }, async () => {
  const inn = innOf({ classes: { Room: older.Room, Directory: older.Directory }, doors: older.default });
  await walked(inn, CARRIED, [firstHalf]);
  assert.deepEqual(faultsOf(inn), [], "the older commit takes the first half of the walk by itself");
  const before = inn.read;

  inn.env.DIRECTORY.wakesAs(Directory);
  inn.env.ROOMS.wakesAs(Room);
  inn.doors = worker;
  const after = await reads(inn);
  assert.deepEqual(faultsOf(inn), [], "every read is answered after the change");
  assert.equal(after.jobs.length, before.jobs.length);
  for (const [at, job] of before.jobs.entries()) {
    assert.deepEqual(Object.fromEntries(Object.keys(job).map((field) => [field, after.jobs[at][field]])), job, `job ${job.contract} reads as it did, takers and all`);
  }
  assert.deepEqual(after.tally, before.tally, "the cellar, what is set aside and every balance read as they did");
  assert.deepEqual(recordsOf(after), recordsOf(before), "and so does every line");

  await walked(inn, CARRIED, [secondHalf]);
  assert.deepEqual(faultsOf(inn), [], "every later step is taken");
  assert.deepEqual(asItEnds(inn.read), asItEnds(allNew.read), "work taken and proven before the change is paid after it as if there had been none");
});

test("an artifact is left, opened and removed while the directory is of the older commit, and one left then is recorded once the directory is of this commit", { skip: withoutOlder }, async () => {
  const env = makeEnv({ ARTIFACT_ADDRESS: "artifacts.pony.test" }, { Room, Directory: older.Directory });
  const kept = new Map();
  env.FILES = {
    put: async (key, bytes, options) => { kept.set(key, { bytes: new Uint8Array(bytes), uploaded: new Date(1_800_000_000_000 + kept.size), ...options }); },
    get: async (key) => (kept.has(key) ? { body: kept.get(key).bytes, httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata, uploaded: kept.get(key).uploaded } : null),
    head: async (key) => (kept.has(key) ? { httpMetadata: kept.get(key).httpMetadata, customMetadata: kept.get(key).customMetadata, uploaded: kept.get(key).uploaded } : null),
    delete: async (key) => { kept.delete(key); },
  };
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: WORKS });
  const key = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  await call("POST", "/api/hello", key, { name: "samwise" });
  const leave = async () => {
    const left = await worker.fetch(new Request(`https://pony.test/api/files?room=${WORKS}&name=notes.html`, { method: "POST", body: "<title>Notes</title>", headers: { "content-type": "text/html", authorization: "Bearer " + key } }), env);
    assert.equal(left.status, 201, "the artifact is left");
    return (await left.json()).url;
  };
  const versions = (url) => call("GET", "/api/files/versions?url=" + encodeURIComponent(url), key);
  const first = await leave();
  const second = await leave();
  const gone = await leave();
  assert.equal((await versions(first)).status, 200, "its card can be drawn");
  const made = await call("POST", "/api/files/view", key, { url: first });
  assert.equal(made.status, 200);
  assert.equal((await worker.fetch(new Request(made.data.view), env)).status, 200, "it opens");
  assert.equal((await call("POST", "/api/files/remove", key, { url: gone })).status, 200, "and one is removed");

  env.DIRECTORY.wakesAs(Directory);
  const later = await versions(second);
  assert.deepEqual([later.status, later.data.versions.some((copy) => copy.url === second && copy.title === "Notes")], [200, true], "listed after the change, a copy left before it is recorded");
  assert.equal((await versions(first)).status, 200);
  const both = (await versions(second)).data;
  assert.deepEqual(both.versions.filter((copy) => !copy.removed).map((copy) => copy.url), [second, first], "and the copies count in the order they were left, whichever was listed first");
});
