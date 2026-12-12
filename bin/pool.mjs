#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { FAILED_AT, Refusal, bucketAddress, keysOf, keysPathOf, open, parse, readRegister, record, registerPathOf, sayWranglerVersion, shown, theRealWorld, voiceOf, workerOf, workspacesDir, wrangler, wranglerVersion } from "./workspace.mjs";

export const POOL_USAGE = [
  "usage: PONY_WORKSPACES_DIR=<folder outside the repository> PONY_POOL_TOKEN=<the claim Worker's POOL_TOKEN> pool <verb>",
  "  status",
  "  fill <n> [--dry-run]",
  "  sweep [--dry-run]",
  "  keep <address>",
  "  unkeep <address>",
  "The claim Worker is asked at PONY_START_ADDRESS, or https://prancingpony.chat/api/start, where the site hands /api/start/* on to it.",
  "fill makes a files bucket for each table, opens it with bin/workspace.mjs, opens its rooms lobby (the main room), taproom and workbench, and hands its owner token to the claim Worker.",
  "sweep pauses trials on day 14 and writes to their keeper, deletes them 16 days after that letter (Worker, files bucket, keys, address) and frees their address on day 60.",
  "keep marks the trial at <address>.<zone> as kept: the sweep never pauses or deletes it again, and if it was paused it can talk again. unkeep makes it a trial again.",
  "status ends with LOW and leaves with 1 when fewer than three tables are ready or anyone is waiting.",
].join("\n");

export const START_ADDRESS = "https://prancingpony.chat/api/start";
export const POOL_PLAN = "pool";
export const NEUTRAL_NAME = "The Prancing Pony";
export const MOST_AT_ONCE = 20;
export const DELETE_STEPS = ["worker", "bucket", "keys"];
export const DELETING = "deleting after ";
export const FIRST_ROOMS = [
  { name: "lobby", topic: "Where everyone comes in." },
  { name: "taproom", topic: "Anything goes." },
  { name: "workbench", topic: "Where jobs are pinned up and talked through." },
];
export const MAIN_ROOM = "lobby";
const HIDDEN = "<hidden>";
const MOST_ROUNDS_OF_FILES = 1000;
const OBJECTS_ON_A_PAGE = 1000;

export const bucketOf = (slug) => `pony-${slug}-files`;
export const tableSlug = (world) => "table-" + world.randomBytes(4).toString("hex");
export const objectsAddress = (account, bucket) => `${bucketAddress(account, bucket)}/objects?per_page=${OBJECTS_ON_A_PAGE}`;
export const objectAddress = (account, bucket, key) => `${bucketAddress(account, bucket)}/objects/${encodeURIComponent(key)}`;
const isPoolEntry = (entry) => entry.plan === POOL_PLAN;
const asOperator = (at) => ({ authorization: "Bearer " + at.token, "content-type": "application/json" });

function startOf(world, voice) {
  const token = world.env.PONY_POOL_TOKEN;
  if (!token) throw new Refusal("PONY_POOL_TOKEN is not set: it is the token the claim Worker keeps as its secret POOL_TOKEN.");
  voice.hide(token);
  return { address: String(world.env.PONY_START_ADDRESS || START_ADDRESS).replace(/\/+$/, ""), token };
}

async function ask(world, at, method, path, body) {
  let answer;
  try {
    answer = await world.fetch(at.address + path, { method, headers: asOperator(at), ...(body ? { body: JSON.stringify(body) } : {}) });
  } catch (unreached) {
    throw new Error(`${at.address}${path} could not be reached (${unreached.message})`);
  }
  return { status: answer.status, data: await answer.json().catch(() => ({})) };
}

const sayAsked = (voice, at, method, path, what) => voice.say(`${method} ${at.address}${path}   (authorization: Bearer ${HIDDEN})${what ? "   " + what : ""}`);

export async function status(world) {
  const voice = voiceOf(world);
  const start = startOf(world, voice);
  const dir = workspacesDir(world.env);
  const { status: answered, data } = await ask(world, start, "GET", "/pool");
  if (answered !== 200) {
    voice.complain(`the pool answered ${answered}: ${data.error || "no reason given"}`);
    return 1;
  }
  voice.say(`ready ${data.ready}, waiting for a table ${data.queued}`);
  for (const table of data.tables) voice.say([table.worker, table.state, table.slug || "-", table.claimed_at || table.filled_at, table.fault || ""].join("\t").trimEnd());
  const known = new Set(data.tables.map((table) => table.worker));
  for (const entry of readRegister(dir).filter(isPoolEntry)) if (!known.has(entry.worker)) voice.say(`${entry.worker}\t${entry.state}\tnot in the pool yet: pool fill 0 hands it over`);
  if (!data.few && !data.queued) return 0;
  voice.say(`LOW: ${data.ready} ready, ${data.queued} queued`);
  return 1;
}

async function openTheFirstRooms(world, inn) {
  for (const { name, topic } of FIRST_ROOMS) {
    const { status: answered, data } = await ask(world, inn, "POST", "/api/rooms", { name, topic, visibility: "public" });
    if (answered !== 201 && answered !== 409) return `${inn.address}/api/rooms answered ${answered} for ${name}: ${data.error || "no reason given"}`;
  }
  const { status: answered, data } = await ask(world, inn, "POST", "/api/main-room", { room: MAIN_ROOM });
  return answered === 200 ? "" : `${inn.address}/api/main-room answered ${answered}: ${data.error || "no reason given"}`;
}

const sayTheQueue = (voice, data) => {
  for (const waiting of data.not_served || []) voice.complain(`waiting and not served, ${waiting}`);
};

async function handOver(world, voice, start, dir, slug, dryRun) {
  if (dryRun) {
    const inn = { address: "<its address>" };
    for (const { name, topic } of FIRST_ROOMS) sayAsked(voice, inn, "POST", "/api/rooms", `${name}, public: ${topic}`);
    sayAsked(voice, inn, "POST", "/api/main-room", MAIN_ROOM);
    sayAsked(voice, start, "POST", "/pool/tables", `${workerOf(slug)}: its address, inn id, files bucket and owner token ${HIDDEN}`);
    voice.say(`write ${registerPathOf(dir)} (mode 600): ${slug}, ready`);
    return 0;
  }
  const entry = readRegister(dir).find((held) => held.slug === slug);
  const { OWNER_TOKEN } = keysOf(dir, slug);
  voice.hide(OWNER_TOKEN);
  const unopened = await openTheFirstRooms(world, { address: entry.address, token: OWNER_TOKEN });
  if (unopened) {
    voice.complain(`${slug} is open but its first rooms are not: ${unopened}. Run pool fill 0 to open them and hand it over.`);
    return 1;
  }
  const { status: answered, data } = await ask(world, start, "POST", "/pool/tables", { worker: entry.worker, address: entry.address, inn: entry.inn, owner_token: OWNER_TOKEN, files: entry.files || "" });
  if (answered !== 201 && answered !== 409) {
    voice.complain(`${slug} is open but the pool answered ${answered}: ${data.error || "no reason given"}. Run pool fill 0 to hand it over again.`);
    return 1;
  }
  record(dir, { ...entry, state: "ready" });
  const served = Array.isArray(data.served) && data.served.length ? `; it opened ${data.served.join(", ")} for someone waiting` : "";
  voice.say(`${slug} is ready in the pool${served}`);
  sayTheQueue(voice, data);
  return 0;
}

async function setATable(world, voice, start, dir, slug, { resume, dryRun }) {
  const bucket = bucketOf(slug);
  if (!resume) {
    const makeBucket = ["wrangler", "r2", "bucket", "create", bucket];
    if (dryRun) voice.say(shown(world, makeBucket));
    else {
      try {
        await wrangler(world, makeBucket);
      } catch (trouble) {
        voice.complain(`the files bucket ${bucket} was not made: ${trouble.message}\nNothing else was done for ${slug}.`);
        return 1;
      }
    }
  }
  const opened = await open(world, { slug, name: NEUTRAL_NAME, plan: POOL_PLAN, files: resume ? undefined : bucket, keeper: false, dryRun });
  if (opened !== 0) return opened;
  return handOver(world, voice, start, dir, slug, dryRun);
}

export async function fill(world, { count, dryRun = false }) {
  if (!/^\d+$/.test(String(count ?? "")) || Number(count) > MOST_AT_ONCE) throw new Refusal(`fill takes how many tables to set, from 0 to ${MOST_AT_ONCE}.`);
  const voice = voiceOf(world);
  const start = startOf(world, voice);
  const dir = workspacesDir(world.env, { dryRun });
  if (dryRun) sayWranglerVersion(world, voice);
  else wranglerVersion(world);
  const held = existsSync(dir) ? readRegister(dir).filter(isPoolEntry) : [];
  for (const entry of held.filter((each) => each.state.startsWith(FAILED_AT))) {
    const result = await setATable(world, voice, start, dir, entry.slug, { resume: true, dryRun });
    if (result !== 0) return result;
  }
  for (const entry of held.filter((each) => each.state === "open")) {
    const result = await handOver(world, voice, start, dir, entry.slug, dryRun);
    if (result !== 0) return result;
  }
  for (let made = 0; made < Number(count); made++) {
    const result = await setATable(world, voice, start, dir, tableSlug(world), { resume: false, dryRun });
    if (result !== 0) return result;
  }
  return 0;
}

async function emptyAndDelete(world, bucket) {
  const account = world.env.CLOUDFLARE_ACCOUNT_ID;
  const headers = { authorization: "Bearer " + world.env.CLOUDFLARE_API_TOKEN };
  for (let round = 0; round < MOST_ROUNDS_OF_FILES; round++) {
    const listed = await world.fetch(objectsAddress(account, bucket), { headers });
    if (listed.status === 404) return;
    const data = await listed.json().catch(() => ({}));
    if (listed.status !== 200 || !Array.isArray(data.result)) throw new Error(`Cloudflare answered ${listed.status} to the list of ${bucket}'s files`);
    if (!data.result.length) break;
    for (const { key } of data.result) {
      const gone = await world.fetch(objectAddress(account, bucket, key), { method: "DELETE", headers });
      if (gone.status !== 200 && gone.status !== 404) throw new Error(`Cloudflare answered ${gone.status} to deleting a file of ${bucket}`);
    }
  }
  await wrangler(world, ["wrangler", "r2", "bucket", "delete", bucket]);
}

function sayDeletion(world, voice, start, dir, due, slug, bucket) {
  voice.say(shown(world, ["wrangler", "delete", "--name", workerOf(slug)]));
  if (bucket) {
    voice.say(`GET ${objectsAddress(world.env.CLOUDFLARE_ACCOUNT_ID || "<CLOUDFLARE_ACCOUNT_ID>", bucket)}   (authorization: Bearer ${HIDDEN})   then DELETE each file it lists`);
    voice.say(shown(world, ["wrangler", "r2", "bucket", "delete", bucket]));
  }
  voice.say(`remove ${keysPathOf(dir, slug)}`);
  voice.say(`write ${registerPathOf(dir)} (mode 600): ${slug}, deleted`);
  sayAsked(voice, start, "POST", "/pool/deleted", `${workerOf(slug)}: its address ${due.slug || "-"} is removed`);
}

async function deleteTable(world, voice, start, dir, due, dryRun) {
  const slug = due.worker.replace(/^pony-/, "");
  let entry = existsSync(dir) ? readRegister(dir).find((held) => held.slug === slug) : undefined;
  if (!entry || !isPoolEntry(entry)) {
    voice.complain(`${due.worker} is not a pool workspace in ${registerPathOf(dir)}: only trials are swept. Nothing of it was deleted.`);
    return 1;
  }
  const bucket = entry.files || "";
  if (entry.worker !== due.worker || bucket !== (due.files || "")) {
    voice.complain(`${due.worker}: the claim Worker names the Worker ${due.worker} with the files bucket ${due.files || "none"}, and ${registerPathOf(dir)} holds ${entry.worker} with ${bucket || "none"}. Nothing of it was deleted.`);
    return 1;
  }
  if (dryRun) {
    sayDeletion(world, voice, start, dir, due, slug, bucket);
    return 0;
  }
  const reached = entry.state.startsWith(DELETING) ? DELETE_STEPS.indexOf(entry.state.slice(DELETING.length)) + 1 : 0;
  const steps = {
    worker: () => wrangler(world, ["wrangler", "delete", "--name", entry.worker]),
    bucket: () => (bucket ? emptyAndDelete(world, bucket) : undefined),
    keys: () => world.remove(keysPathOf(dir, slug)),
  };
  for (const step of DELETE_STEPS.slice(reached)) {
    try {
      await steps[step]();
    } catch (trouble) {
      voice.complain(`${due.slug || slug} stopped at deleting its ${step}: ${trouble.message}\nRun pool sweep again to go on from there.`);
      return 1;
    }
    record(dir, (entry = { ...entry, state: DELETING + step }));
  }
  const { status: answered, data } = await ask(world, start, "POST", "/pool/deleted", { worker: entry.worker });
  if (answered !== 200) {
    voice.complain(`${due.slug || slug} is gone from Cloudflare but the pool answered ${answered}: ${data.error || "no reason given"}. Run pool sweep again.`);
    return 1;
  }
  record(dir, { ...entry, state: "deleted" });
  voice.say(`deleted ${due.slug || slug} (${entry.worker}): its Worker, ${bucket ? "its files bucket " + bucket + ", " : ""}its keys and its address`);
  return 0;
}

export async function sweep(world, { dryRun = false }) {
  const voice = voiceOf(world);
  const start = startOf(world, voice);
  const dir = workspacesDir(world.env, { dryRun });
  if (dryRun) sayWranglerVersion(world, voice);
  else wranglerVersion(world);
  const { status: answered, data } = await ask(world, start, "POST", "/pool/sweep", { dry_run: dryRun });
  if (answered !== 200) {
    voice.complain(`the pool answered ${answered} to the sweep: ${data.error || "no reason given"}`);
    return 1;
  }
  const done = dryRun ? "would be " : "";
  for (const slug of data.paused) voice.say(`${slug} ${done}paused: its 14 days are over, and its keeper is written to`);
  for (const worker of data.reclaimed) voice.say(`${worker} ${done}taken back: a claim of it was left unfinished`);
  for (const slug of data.freed) voice.say(`${slug} ${done}freed: its address may be taken again`);
  for (const fault of data.faults) voice.complain(fault);
  for (const slug of data.served || []) voice.say(`${slug} ${done}opened for someone waiting`);
  sayTheQueue(voice, data);
  if (!dryRun && data.to_delete.some((due) => due.files) && (!world.env.CLOUDFLARE_API_TOKEN || !world.env.CLOUDFLARE_ACCOUNT_ID)) {
    voice.complain("Trials are due for deletion with files buckets to empty, and CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are not both set. Nothing was deleted.");
    return 1;
  }
  let result = data.faults.length || (data.not_served || []).length ? 1 : 0;
  for (const due of data.to_delete) if ((await deleteTable(world, voice, start, dir, due, dryRun)) !== 0) result = 1;
  return result;
}

export async function keep(world, { slug, kept = true }) {
  if (!slug) throw new Refusal(POOL_USAGE);
  const voice = voiceOf(world);
  const start = startOf(world, voice);
  const { status: answered, data } = await ask(world, start, "POST", kept ? "/pool/keep" : "/pool/unkeep", { slug });
  if (answered !== 200) {
    voice.complain(`the pool answered ${answered}: ${data.error || "no reason given"}`);
    return 1;
  }
  if (kept) voice.say(`${slug} (${data.worker}) is kept: the sweep leaves it alone${data.resumed ? ", and it can talk again" : ""}`);
  else voice.say(`${slug} is a trial again: the sweep pauses it once its 14 days are over, writes to its keeper, and deletes it 16 days after that letter`);
  return 0;
}

export async function main(argv, world) {
  try {
    const { words: [verb, count], flags } = parse(argv, new Set(), new Set(["dry-run"]), POOL_USAGE);
    const dryRun = !!flags["dry-run"];
    if (verb === "status") return await status(world);
    if (verb === "fill") return await fill(world, { count, dryRun });
    if (verb === "sweep") return await sweep(world, { dryRun });
    if (verb === "keep" || verb === "unkeep") return await keep(world, { slug: count, kept: verb === "keep" });
    throw new Refusal(POOL_USAGE);
  } catch (trouble) {
    if (!(trouble instanceof Refusal)) throw trouble;
    world.complain(trouble.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exit(await main(process.argv.slice(2), theRealWorld()));
}
