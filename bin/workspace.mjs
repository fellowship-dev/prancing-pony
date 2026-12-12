#!/usr/bin/env node
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

export const USAGE = [
  "usage: PONY_WORKSPACES_DIR=<folder outside the repository> workspace <verb>",
  "  open <slug> --name \"<Inn name>\" [--plan <word>] [--commit <sha>] [--address <https://...>] [--files <bucket>] [--dry-run]",
  "  list",
  "  pause <slug> [--dry-run]",
  "  resume <slug> [--dry-run]",
  "  upgrade <slug>|--all [--commit <sha>] [--dry-run]",
  "  usage [--month YYYY-MM] [--dry-run]",
  "wrangler runs at one exact version: PONY_WRANGLER_VERSION, or the one package-lock.json resolved, or the one this script names.",
  "open prints the keeper's invitation first: whoever redeems it holds the moderator and human tags. A workspace it opens has pints on and direct messages open; one opened before keeps the settings in the register.",
  "--files binds an R2 bucket that is already there, checked with CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, and never makes one.",
  "upgrade and open learn a workspace's Durable Object namespaces, and usage reads Cloudflare's analytics, with CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.",
].join("\n");

export const GRAPHQL_ADDRESS = "https://api.cloudflare.com/client/v4/graphql";
export const ROWS_ONE_QUERY_RETURNS = 10000;
export const REQUESTS_QUERY = `query ($account: string!, $from: Time!, $to: Time!, $scripts: [string!]) { viewer { accounts(filter: { accountTag: $account }) { durableObjectsInvocationsAdaptiveGroups(limit: ${ROWS_ONE_QUERY_RETURNS}, filter: { datetime_geq: $from, datetime_leq: $to, scriptName_in: $scripts }) { sum { requests } dimensions { scriptName } } } } }`;
export const DURATION_QUERY = `query ($account: string!, $from: Time!, $to: Time!, $namespaces: [string!]) { viewer { accounts(filter: { accountTag: $account }) { durableObjectsPeriodicGroups(limit: ${ROWS_ONE_QUERY_RETURNS}, filter: { datetime_geq: $from, datetime_leq: $to, namespaceId_in: $namespaces }) { sum { duration activeTime } dimensions { namespaceId objectId datetimeHour } } } } }`;
export const NAMESPACES_ON_A_PAGE = 100;
export const bucketAddress = (account, bucket) => `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}`;
export const namespacesAddress = (account, page) => `https://api.cloudflare.com/client/v4/accounts/${account}/workers/durable_objects/namespaces?per_page=${NAMESPACES_ON_A_PAGE}&page=${page}`;

export const WAITS_FOR_A_NEW_INN_MS = [1000, 2000, 4000, 8000, 15000];

export const WRANGLER_VERSION_WITHOUT_A_LOCKFILE = "4.151.1";
const AN_EXACT_VERSION = /^\d+\.\d+\.\d+$/;
const SLUG = /^[a-z0-9-]{3,32}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const FAILED_AT = "failed at ";
export const isGone = (state) => state === "deleted" || state.startsWith("deleting");
const OPEN_STEPS = ["deploy", "secret INN_KEY", "secret OWNER_TOKEN", "info", "invitation"];
const SECRET_NAMES = ["INN_KEY", "OWNER_TOKEN"];
const FLAGS_WITH_A_VALUE = new Set(["name", "plan", "commit", "address", "month", "files"]);
export const KEEPER_TAGS = ["moderator", "human"];
export const SETTINGS_OF_A_NEW_WORKSPACE = { PINTS: "true", DM_DEFAULT: "open" };
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const MAIN_LINE = /^  "main": "src\/index\.ts",$/m;
const NEVER_MAKES_A_BUCKET = "This script binds a bucket that is already there and never makes one.";
const FLAGS_WITHOUT = new Set(["dry-run", "all"]);
const HIDDEN = "<hidden>";
const NOT_READY_YET = [500, 503];
const INVITATION_MINUTES = 7 * 24 * 60;
const ONLY_THE_OWNER = 0o600;
const OPEN_TO_OTHERS = 0o077;
const MOST_PAGES_OF_NAMESPACES = 100;
const A_SECOND_MS = 1000;
const A_DAY_MS = 24 * 60 * 60 * A_SECOND_MS;
const REPOSITORY = realpathSync(dirname(dirname(fileURLToPath(import.meta.url))));

export class Refusal extends Error {}

export const workerOf = (slug) => "pony-" + slug;
export const keysPathOf = (dir, slug) => join(dir, slug + ".keys.json");
const configPathOf = (dir, slug) => join(dir, slug + ".wrangler.jsonc");
export const registerPathOf = (dir) => join(dir, "register.json");
const lastLines = (text) => String(text || "").trim().split("\n").slice(-3).join(" | ");

export function voiceOf(world) {
  const secrets = world.env.CLOUDFLARE_API_TOKEN ? [String(world.env.CLOUDFLARE_API_TOKEN)] : [];
  const scrubbed = (text) => secrets.reduce((kept, secret) => kept.split(secret).join(HIDDEN), String(text));
  return {
    hide: (secret) => { if (secret) secrets.push(String(secret)); },
    say: (text) => world.print(scrubbed(text)),
    complain: (text) => world.complain(scrubbed(text)),
  };
}

export function parse(argv, withAValue = FLAGS_WITH_A_VALUE, without = FLAGS_WITHOUT, usage = USAGE) {
  const words = [];
  const flags = {};
  for (let at = 0; at < argv.length; at++) {
    const word = argv[at];
    if (!word.startsWith("--")) words.push(word);
    else if (withAValue.has(word.slice(2)) && argv[at + 1] === undefined) throw new Refusal(`${word} needs a value after it.\n${usage}`);
    else if (withAValue.has(word.slice(2))) flags[word.slice(2)] = argv[++at];
    else if (without.has(word.slice(2))) flags[word.slice(2)] = true;
    else throw new Refusal(`${word} is not a flag this script knows.\n${usage}`);
  }
  return { words, flags };
}

function whereItReallyIs(path) {
  let known = resolve(path);
  const notMadeYet = [];
  while (!existsSync(known) && dirname(known) !== known) {
    notMadeYet.unshift(basename(known));
    known = dirname(known);
  }
  return join(realpathSync(known), ...notMadeYet);
}

export function workspacesDir(env, { dryRun = false } = {}) {
  const dir = env.PONY_WORKSPACES_DIR;
  if (!dir) throw new Refusal("PONY_WORKSPACES_DIR is not set: name the folder, outside this repository, that keeps the workspaces' keys and the register.");
  const really = whereItReallyIs(dir);
  if (really === REPOSITORY || really.startsWith(REPOSITORY + sep)) throw new Refusal(`PONY_WORKSPACES_DIR names ${dir}, which is inside this repository: keys and the register are kept outside it.`);
  if (!existsSync(dir)) {
    if (dryRun) return dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  if (statSync(dir).mode & OPEN_TO_OTHERS) throw new Refusal(`${dir} can be read by others on this machine: run chmod 700 on it first.`);
  return dir;
}

export function writeForTheOwnerOnly(path, text, { mustBeNew = false } = {}) {
  if (mustBeNew) {
    writeFileSync(path, text, { mode: ONLY_THE_OWNER, flag: "wx" });
    chmodSync(path, ONLY_THE_OWNER);
    return;
  }
  const beside = path + ".writing";
  writeFileSync(beside, text, { mode: ONLY_THE_OWNER });
  chmodSync(beside, ONLY_THE_OWNER);
  renameSync(beside, path);
}

export function readRegister(dir) {
  return existsSync(registerPathOf(dir)) ? JSON.parse(readFileSync(registerPathOf(dir), "utf8")) : [];
}

export function record(dir, { slug, worker, name, address, inn, namespaces = [], commit, plan, opened, state, usage, settings, files }) {
  const entry = { slug, worker, name, address, inn, namespaces, commit, plan, opened, state, usage, settings, files };
  const others = readRegister(dir);
  const at = others.findIndex((held) => held.slug === slug);
  if (at < 0) others.push(entry);
  else others[at] = entry;
  writeForTheOwnerOnly(registerPathOf(dir), JSON.stringify(others, null, 2) + "\n");
}

export function keysOf(dir, slug) {
  const { INN_KEY, OWNER_TOKEN } = JSON.parse(readFileSync(keysPathOf(dir, slug), "utf8"));
  return { INN_KEY, OWNER_TOKEN };
}

export const settingsOf = ({ name, state, settings = {} }) => [
  "INN_NAME:" + name,
  "OPEN_DOOR:false",
  "ROOM_INVITES:true",
  "PINTS:" + (settings.PINTS || "false"),
  ...(settings.DM_DEFAULT ? ["DM_DEFAULT:" + settings.DM_DEFAULT] : []),
  ...(state === "paused" ? ["PAUSED:true"] : []),
];

export const deployArgs = (entry, dir) => ["wrangler", "deploy", ...(entry.files ? ["--config", configPathOf(dir, entry.slug)] : []), "--name", entry.worker, ...settingsOf(entry).flatMap((pair) => ["--var", pair])];
export const secretArgs = (entry, secretName) => ["wrangler", "secret", "put", secretName, "--name", entry.worker];

export function configWithFiles(config, bucket) {
  if (!MAIN_LINE.test(config)) throw new Refusal(`wrangler.jsonc has no line that reads   "main": "src/index.ts",   so this script cannot write the copy of it that binds the bucket ${bucket}.`);
  return config.replace(MAIN_LINE, () => `  "main": ${JSON.stringify(join(REPOSITORY, "src", "index.ts"))},\n  "r2_buckets": [{ "binding": "FILES", "bucket_name": "${bucket}" }],`);
}

function bucketNamed(files) {
  if (files !== undefined && !BUCKET.test(String(files))) throw new Refusal("--files names an R2 bucket: 3 to 63 lowercase letters, digits and hyphens, beginning and ending with a letter or a digit.");
  return files;
}

async function filesCanBeBound(world, { files }) {
  if (!files) return;
  configWithFiles(world.config(), files);
  const cannotCheck = `Whether the R2 bucket ${files} exists could not be checked`;
  if (!world.env.CLOUDFLARE_API_TOKEN || !world.env.CLOUDFLARE_ACCOUNT_ID) throw new Refusal(`${cannotCheck}: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are not both set. ${NEVER_MAKES_A_BUCKET}`);
  let status;
  try {
    status = (await world.fetch(bucketAddress(world.env.CLOUDFLARE_ACCOUNT_ID, files), { headers: { authorization: "Bearer " + world.env.CLOUDFLARE_API_TOKEN } })).status;
  } catch {
    throw new Refusal(`${cannotCheck}: Cloudflare could not be reached. ${NEVER_MAKES_A_BUCKET}`);
  }
  if (status === 404) throw new Refusal(`There is no R2 bucket named ${files} on this account. ${NEVER_MAKES_A_BUCKET} Make the bucket yourself, or name one that exists.`);
  if (status !== 200) throw new Refusal(`${cannotCheck}: Cloudflare answered ${status}. ${NEVER_MAKES_A_BUCKET}`);
}

function lockedWranglerVersion(world) {
  try {
    return JSON.parse(world.lockfile()).packages["node_modules/wrangler"].version;
  } catch {
    return undefined;
  }
}

export function wranglerVersion(world) {
  const named = world.env.PONY_WRANGLER_VERSION;
  const locked = named ? undefined : lockedWranglerVersion(world);
  const version = named || locked || WRANGLER_VERSION_WITHOUT_A_LOCKFILE;
  if (!AN_EXACT_VERSION.test(version)) throw new Refusal(`wrangler runs at one exact version, three numbers with dots between, and ${named ? "PONY_WRANGLER_VERSION" : "package-lock.json"} names ${version}.`);
  return { version, from: named ? "PONY_WRANGLER_VERSION" : locked ? "package-lock.json" : "this script's own pin, there being no package-lock.json that names one" };
}

const pinned = (world, args) => ["wrangler@" + wranglerVersion(world).version, ...args.slice(1)];

export function sayWranglerVersion(world, voice) {
  const { version, from } = wranglerVersion(world);
  voice.say(`wrangler ${version} (from ${from})`);
}

export async function wrangler(world, unpinned, stdin) {
  const args = pinned(world, unpinned);
  const result = await world.run("npx", args, { stdin });
  if (result.status !== 0) throw new Error(`npx ${args.slice(0, 3).join(" ")} left with ${result.status}: ${lastLines(result.stderr)}`);
  return String(result.stdout || "");
}

async function checkoutCommit(world, wanted) {
  const answered = await world.run("git", ["rev-parse", "HEAD"], {});
  const head = String(answered.stdout || "").trim();
  if (answered.status !== 0 || !head) throw new Refusal("git could not name the commit this checkout is at.");
  if (wanted && !head.startsWith(wanted)) throw new Refusal(`this checkout is at ${head}, not at ${wanted}: check that commit out first, since what is deployed is the checkout.`);
  return head;
}

async function askedOfTheNewInn(world, address, options, { anyAnswerWillDo = false } = {}) {
  let trouble = "";
  for (const wait of [...WAITS_FOR_A_NEW_INN_MS, 0]) {
    try {
      const answer = await world.fetch(address, options);
      if (anyAnswerWillDo || !NOT_READY_YET.includes(answer.status)) return answer;
      trouble = "answered " + answer.status;
    } catch (unreached) {
      trouble = "could not be reached (" + unreached.message + ")";
    }
    if (wait) await world.sleep(wait);
  }
  const waited = WAITS_FOR_A_NEW_INN_MS.reduce((sum, wait) => sum + wait, 0) / A_SECOND_MS;
  throw new Error(`${address} ${trouble} on the last of ${WAITS_FOR_A_NEW_INN_MS.length + 1} tries over ${waited} seconds, and the script gave up: a secret just put can take a moment to reach the Worker.`);
}

async function innAnswering(world, address, { anyAnswerWillDo = false } = {}) {
  const answer = await askedOfTheNewInn(world, address + "/api/info", undefined, { anyAnswerWillDo });
  if (answer.status === 200) return JSON.parse((await answer.json()).manifest).inn;
  if (anyAnswerWillDo) return null;
  throw new Error(`${address}/api/info answered ${answer.status}`);
}

async function keepersInvitationFrom(world, address, ownerToken) {
  const answer = await askedOfTheNewInn(world, address + "/api/invites", {
    method: "POST",
    headers: { authorization: "Bearer " + ownerToken, "content-type": "application/json" },
    body: JSON.stringify({ label: "first", minutes: INVITATION_MINUTES, uses: 1, tags: KEEPER_TAGS }),
  });
  const data = await answer.json().catch(() => ({}));
  if (answer.status !== 201 || !data.link) throw new Error(`${address}/api/invites answered ${answer.status}`);
  const carried = Array.isArray(data.tags) ? data.tags : [];
  if (!KEEPER_TAGS.every((tag) => carried.includes(tag))) throw new Error(`${address}/api/invites made an invitation that does not carry the ${KEEPER_TAGS.join(" and ")} tags, so the inn there runs code from before invitations carried tags. That link was not printed: it would give an ordinary key.`);
  return data.link;
}

async function namespacesOf(world, worker) {
  const ids = [];
  for (let page = 1; page <= MOST_PAGES_OF_NAMESPACES; page++) {
    const answer = await world.fetch(namespacesAddress(world.env.CLOUDFLARE_ACCOUNT_ID, page), { headers: { authorization: "Bearer " + world.env.CLOUDFLARE_API_TOKEN } });
    const data = await answer.json().catch(() => ({}));
    if (answer.status !== 200 || !Array.isArray(data.result)) throw new Error(`Cloudflare answered ${answer.status} to the list of Durable Object namespaces`);
    ids.push(...data.result.filter((namespace) => namespace.script === worker).map((namespace) => namespace.id));
    if (data.result.length < NAMESPACES_ON_A_PAGE) break;
  }
  if (!ids.length) throw new Error(`Cloudflare lists no Durable Object namespace of ${worker}`);
  return ids;
}

async function namespacesLearned(world, voice, entry) {
  try {
    if (!world.env.CLOUDFLARE_API_TOKEN || !world.env.CLOUDFLARE_ACCOUNT_ID) throw new Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are not both set");
    return await namespacesOf(world, entry.worker);
  } catch (trouble) {
    voice.complain(`${entry.slug}: its Durable Object namespaces were not learned (${trouble.message}), so usage cannot read its awake time. upgrade ${entry.slug} learns them.`);
    return entry.namespaces || [];
  }
}

const sayNamespaces = (world, voice) => voice.say(`GET ${namespacesAddress(world.env.CLOUDFLARE_ACCOUNT_ID || "<CLOUDFLARE_ACCOUNT_ID>", 1)}   (authorization: Bearer ${HIDDEN})`);

export const shown = (world, unpinned) => "npx " + pinned(world, unpinned).map((word) => (/\s/.test(word) ? JSON.stringify(word) : word)).join(" ");

function sayDeploy(world, voice, dir, entry) {
  if (entry.files) {
    voice.say(`GET ${bucketAddress(world.env.CLOUDFLARE_ACCOUNT_ID || "<CLOUDFLARE_ACCOUNT_ID>", entry.files)}   (authorization: Bearer ${HIDDEN})   the bucket must be there already: none is made`);
    voice.say(`write ${configPathOf(dir, entry.slug)} (mode 600): wrangler.jsonc with FILES bound to the bucket ${entry.files}`);
  }
  voice.say(shown(world, deployArgs(entry, dir)));
}

function deploy(world, dir, entry) {
  if (entry.files) writeForTheOwnerOnly(configPathOf(dir, entry.slug), configWithFiles(world.config(), entry.files));
  return wrangler(world, deployArgs(entry, dir));
}

function sayDeployAndSecrets(world, voice, dir, entry) {
  sayDeploy(world, voice, dir, entry);
  for (const secretName of SECRET_NAMES) voice.say(`${shown(world, secretArgs(entry, secretName))}   (value on stdin: ${HIDDEN})`);
}

async function deployAndSecrets(world, dir, entry, keys, onStep = () => {}) {
  onStep("deploy");
  const said = await deploy(world, dir, entry);
  for (const secretName of SECRET_NAMES) {
    onStep("secret " + secretName);
    await wrangler(world, secretArgs(entry, secretName), keys[secretName]);
  }
  return said;
}

export async function open(world, { slug, name, plan, commit, address, files, keeper = true, dryRun = false }) {
  const voice = voiceOf(world);
  if (!SLUG.test(String(slug || ""))) throw new Refusal("a slug is 3 to 32 lowercase letters, digits and hyphens.");
  const dir = workspacesDir(world.env, { dryRun });
  const before = existsSync(dir) ? readRegister(dir).find((held) => held.slug === slug) : undefined;
  const failedAt = before && before.state.startsWith(FAILED_AT) ? before.state.slice(FAILED_AT.length) : null;
  if (before && !failedAt) throw new Refusal(`${slug} is already in the register, ${before.state}.`);
  const innName = name || (before && before.name);
  if (!innName) throw new Refusal("open needs --name \"<Inn name>\".");
  bucketNamed(files);
  if (before && files && files !== before.files) throw new Refusal(`${slug} began opening ${before.files ? "with the files bucket " + before.files : "with no files bucket"}, and opening it again goes on with what it began with: leave --files out.`);
  const entry = {
    slug,
    worker: workerOf(slug),
    name: innName,
    address: String(address || (before && before.address) || "").replace(/\/+$/, ""),
    inn: (before && before.inn) || "",
    namespaces: (before && before.namespaces) || [],
    commit: commit || "",
    plan: plan || (before && before.plan) || "",
    opened: "",
    state: "open",
    usage: before && before.usage,
    settings: before ? before.settings : SETTINGS_OF_A_NEW_WORKSPACE,
    files: before ? before.files : files,
  };
  const keysPath = keysPathOf(dir, slug);
  const stepsLeft = OPEN_STEPS.slice(Math.max(OPEN_STEPS.indexOf(failedAt), 0)).filter((step) => keeper || step !== "invitation");

  if (dryRun) sayWranglerVersion(world, voice);
  else wranglerVersion(world);
  if (dryRun) {
    voice.say(existsSync(keysPath) ? `use the keys already in ${keysPath}` : `write ${keysPath} (mode 600): INN_KEY ${HIDDEN}, OWNER_TOKEN ${HIDDEN}`);
    if (stepsLeft.includes("deploy")) sayDeploy(world, voice, dir, entry);
    for (const secretName of SECRET_NAMES) if (stepsLeft.includes("secret " + secretName)) voice.say(`${shown(world, secretArgs(entry, secretName))}   (value on stdin: ${HIDDEN})`);
    const where = entry.address || "<the address wrangler prints>";
    voice.say(`GET ${where}/api/info`);
    if (keeper) voice.say(`POST ${where}/api/invites   (authorization: Bearer ${HIDDEN})   the keeper's invitation: one use, seven days, tags ${KEEPER_TAGS.join(" and ")}`);
    sayNamespaces(world, voice);
    voice.say(`write ${registerPathOf(dir)} (mode 600): ${slug}, open`);
    return 0;
  }

  entry.commit = await checkoutCommit(world, commit);
  if (stepsLeft.includes("deploy")) await filesCanBeBound(world, entry);
  if (!existsSync(keysPath)) {
    const made = { INN_KEY: world.randomBytes(32).toString("hex"), OWNER_TOKEN: world.randomBytes(32).toString("hex") };
    writeForTheOwnerOnly(keysPath, JSON.stringify({ slug, ...made }, null, 2) + "\n", { mustBeNew: true });
  } else if (!failedAt) {
    voice.say(`${keysPath} is there from an earlier try: using those keys.`);
  }
  const keys = keysOf(dir, slug);
  SECRET_NAMES.forEach((secretName) => voice.hide(keys[secretName]));

  let invitation = "";
  const steps = {
    "deploy": async () => {
      const said = await deploy(world, dir, entry);
      const printed = said.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/);
      if (!entry.address && printed) entry.address = printed[0];
    },
    "secret INN_KEY": () => wrangler(world, secretArgs(entry, "INN_KEY"), keys.INN_KEY),
    "secret OWNER_TOKEN": () => wrangler(world, secretArgs(entry, "OWNER_TOKEN"), keys.OWNER_TOKEN),
    "info": async () => {
      if (!entry.address) throw new Error("wrangler's output named no address: run open again with --address <https://...>");
      entry.inn = await innAnswering(world, entry.address);
    },
    "invitation": async () => { invitation = await keepersInvitationFrom(world, entry.address, keys.OWNER_TOKEN); },
  };
  for (const step of stepsLeft) {
    try {
      await steps[step]();
    } catch (trouble) {
      record(dir, { ...entry, state: FAILED_AT + step });
      voice.complain(`open ${slug} failed at ${step}: ${trouble.message}\nThe keys are kept in ${keysPath}. Run open ${slug} again to go on from this step with the same keys.`);
      return 1;
    }
  }
  entry.namespaces = await namespacesLearned(world, voice, entry);
  try {
    record(dir, { ...entry, opened: world.now().toISOString() });
  } catch (trouble) {
    voice.complain(`open ${slug} failed at register: ${trouble.message}\nThe inn is up at ${entry.address} and the keys are kept in ${keysPath}.`);
    return 1;
  }
  if (!keeper) {
    voice.say(`address: ${entry.address}`);
    return 0;
  }
  voice.say(`keeper's invitation: ${invitation}`);
  voice.say(`address: ${entry.address}`);
  voice.say(`The keeper's invitation works once, within seven days. Whoever redeems it holds the ${KEEPER_TAGS.join(" and ")} tags and keeps the inn day to day; the innkeeper's token stays in ${keysPath}.`);
  return 0;
}

export function list(world) {
  const entries = readRegister(workspacesDir(world.env));
  if (!entries.length) world.print("no workspaces yet");
  for (const { slug, worker, state, commit, opened, address, plan } of entries) world.print([slug, worker, state, commit, opened, address, plan].join("\t"));
  return 0;
}

function heldWorkspace(dir, slug) {
  const entry = existsSync(dir) ? readRegister(dir).find((held) => held.slug === slug) : undefined;
  if (!entry) throw new Refusal(`${slug} is not in the register.`);
  if (entry.state.startsWith(FAILED_AT)) throw new Refusal(`${slug} never finished opening (${entry.state}): run open ${slug} again first.`);
  if (isGone(entry.state)) throw new Refusal(`${slug} is ${entry.state}: its Worker is gone or going.`);
  return entry;
}

export async function setPaused(world, { slug, paused, dryRun = false }) {
  const voice = voiceOf(world);
  const dir = workspacesDir(world.env, { dryRun });
  const entry = { ...heldWorkspace(dir, slug), state: paused ? "paused" : "open" };
  if (dryRun) sayWranglerVersion(world, voice);
  else wranglerVersion(world);
  if (dryRun) {
    sayDeployAndSecrets(world, voice, dir, entry);
    voice.say(`write ${registerPathOf(dir)} (mode 600): ${slug}, ${entry.state}`);
    return 0;
  }
  const head = await checkoutCommit(world);
  if (head !== entry.commit) throw new Refusal(`${slug} runs ${entry.commit} and this checkout is at ${head}: changing a setting deploys the checkout, so check that commit out, or upgrade ${slug} first.`);
  await filesCanBeBound(world, entry);
  const keys = keysOf(dir, slug);
  SECRET_NAMES.forEach((secretName) => voice.hide(keys[secretName]));
  let step = "";
  try {
    await deployAndSecrets(world, dir, entry, keys, (reached) => { step = reached; });
  } catch (trouble) {
    voice.complain(`${paused ? "pause" : "resume"} ${slug} failed at ${step}: ${trouble.message}\nThe register still says what it said. Run it again: it is safe to repeat.`);
    return 1;
  }
  record(dir, entry);
  voice.say(`${slug} is ${entry.state}`);
  return 0;
}

export async function upgrade(world, { slug, all = false, commit, dryRun = false }) {
  const voice = voiceOf(world);
  if (!slug === !all) throw new Refusal("upgrade takes one slug, or --all.");
  const dir = workspacesDir(world.env, { dryRun });
  const held = existsSync(dir) ? readRegister(dir) : [];
  const chosen = all ? held.filter((entry) => !entry.state.startsWith(FAILED_AT) && !isGone(entry.state)) : [heldWorkspace(dir, slug)];
  if (dryRun) sayWranglerVersion(world, voice);
  else wranglerVersion(world);
  if (dryRun) {
    for (const entry of chosen) {
      sayDeployAndSecrets(world, voice, dir, entry);
      voice.say(`GET ${entry.address}/api/info`);
      sayNamespaces(world, voice);
      voice.say(`write ${registerPathOf(dir)} (mode 600): ${entry.slug}, commit ${commit || "<the checkout's commit>"}`);
    }
    return 0;
  }
  const head = await checkoutCommit(world, commit);
  for (const entry of chosen) await filesCanBeBound(world, entry);
  for (const [at, entry] of chosen.entries()) {
    const keys = keysOf(dir, entry.slug);
    SECRET_NAMES.forEach((secretName) => voice.hide(keys[secretName]));
    let step = "";
    try {
      await deployAndSecrets(world, dir, entry, keys, (reached) => { step = reached; });
      step = "info";
      await innAnswering(world, entry.address, { anyAnswerWillDo: entry.state === "paused" });
    } catch (trouble) {
      const notReached = chosen.slice(at + 1).map((left) => left.slug);
      voice.complain(`upgrade ${entry.slug} failed at ${step}: ${trouble.message}\nStopped there.${notReached.length ? " Not reached: " + notReached.join(", ") + "." : ""} Run it again: it is safe to repeat.`);
      return 1;
    }
    record(dir, { ...entry, namespaces: await namespacesLearned(world, voice, entry), commit: head });
    voice.say(`${entry.slug} runs ${head}`);
  }
  return 0;
}

async function graphql(world, query, variables) {
  const answer = await world.fetch(GRAPHQL_ADDRESS, {
    method: "POST",
    headers: { authorization: "Bearer " + world.env.CLOUDFLARE_API_TOKEN, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const { data, errors } = await answer.json().catch(() => ({}));
  if (errors && errors.length) throw new Error(errors.map((error) => error.message).join("; "));
  const account = answer.status === 200 && data && data.viewer && data.viewer.accounts && data.viewer.accounts[0];
  if (!account) throw new Error(`Cloudflare answered ${answer.status} and no account`);
  return account;
}

const toTheSecond = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

async function requestsByWorker(world, variables) {
  const sums = new Map();
  for (const row of (await graphql(world, REQUESTS_QUERY, variables)).durableObjectsInvocationsAdaptiveGroups || []) {
    sums.set(row.dimensions.scriptName, (sums.get(row.dimensions.scriptName) || 0) + (Number(row.sum.requests) || 0));
  }
  return sums;
}

async function awakeByNamespace(world, voice, { account, namespaces, from, until }) {
  const sums = new Map();
  for (let day = from; day < until; day += A_DAY_MS) {
    const rows = (await graphql(world, DURATION_QUERY, { account, from: toTheSecond(day), to: toTheSecond(day + A_DAY_MS - A_SECOND_MS), namespaces })).durableObjectsPeriodicGroups || [];
    if (rows.length >= ROWS_ONE_QUERY_RETURNS) voice.complain(`${toTheSecond(day).slice(0, 10)} came back with ${rows.length} rows, the most one query returns: the awake time shown is too low.`);
    for (const row of rows) {
      const held = sums.get(row.dimensions.namespaceId) || { duration: 0, activeTime: 0 };
      sums.set(row.dimensions.namespaceId, { duration: held.duration + (Number(row.sum.duration) || 0), activeTime: held.activeTime + (Number(row.sum.activeTime) || 0) });
    }
  }
  return sums;
}

function recordUsage(dir, month, figuresBySlug) {
  const entries = readRegister(dir).map((entry) => (figuresBySlug.has(entry.slug) ? { ...entry, usage: { ...entry.usage, [month]: figuresBySlug.get(entry.slug) } } : entry));
  writeForTheOwnerOnly(registerPathOf(dir), JSON.stringify(entries, null, 2) + "\n");
}

export async function usage(world, { month, dryRun = false }) {
  const voice = voiceOf(world);
  const of = month || world.now().toISOString().slice(0, 7);
  if (!MONTH.test(of)) throw new Refusal("--month is written YYYY-MM.");
  if (!world.env.CLOUDFLARE_API_TOKEN || !world.env.CLOUDFLARE_ACCOUNT_ID) throw new Refusal("usage needs CLOUDFLARE_API_TOKEN (Account Analytics: Read) and CLOUDFLARE_ACCOUNT_ID in the environment.");
  const dir = workspacesDir(world.env);
  const entries = readRegister(dir);
  const [year, monthNumber] = of.split("-").map(Number);
  const account = world.env.CLOUDFLARE_ACCOUNT_ID;
  const from = Date.UTC(year, monthNumber - 1, 1);
  const monthEnds = Date.UTC(year, monthNumber, 1);
  let requests;
  try {
    requests = await requestsByWorker(world, { account, from: toTheSecond(from), to: toTheSecond(monthEnds - A_SECOND_MS), scripts: entries.map((entry) => entry.worker) });
  } catch (trouble) {
    voice.complain(`usage could not read requests: ${trouble.message}`);
    return 1;
  }
  const namespaces = entries.flatMap((entry) => entry.namespaces || []);
  let awake = null;
  try {
    awake = namespaces.length ? await awakeByNamespace(world, voice, { account, namespaces, from, until: Math.min(monthEnds, world.now().getTime()) }) : new Map();
  } catch (trouble) {
    voice.complain(`usage could not read Durable Object duration: ${trouble.message}`);
  }
  voice.say(`usage in ${of}`);
  const figuresBySlug = new Map();
  for (const { slug, worker, namespaces: its = [] } of entries) {
    const summed = { duration: 0, activeTime: 0 };
    for (const id of awake ? its : []) {
      summed.duration += awake.has(id) ? awake.get(id).duration : 0;
      summed.activeTime += awake.has(id) ? awake.get(id).activeTime : 0;
    }
    const held = !its.length ? "duration: namespaces not known" : !awake ? "duration: not read" : `duration ${summed.duration}\tactiveTime ${summed.activeTime}`;
    voice.say([slug, `requests ${requests.get(worker) || 0}`, held].join("\t"));
    figuresBySlug.set(slug, { requests: requests.get(worker) || 0, ...(its.length && awake ? summed : {}), read: world.now().toISOString() });
  }
  if (dryRun) voice.say(`write ${registerPathOf(dir)} (mode 600): usage in ${of} for ${entries.length} workspaces`);
  else if (entries.length) recordUsage(dir, of, figuresBySlug);
  return 0;
}

export async function main(argv, world) {
  try {
    const { words: [verb, slug], flags } = parse(argv);
    const dryRun = !!flags["dry-run"];
    if (verb === "open") return await open(world, { slug, name: flags.name, plan: flags.plan, commit: flags.commit, address: flags.address, files: flags.files, dryRun });
    if (verb === "list") return list(world);
    if (verb === "pause" || verb === "resume") return await setPaused(world, { slug, paused: verb === "pause", dryRun });
    if (verb === "upgrade") return await upgrade(world, { slug, all: !!flags.all, commit: flags.commit, dryRun });
    if (verb === "usage") return await usage(world, { month: flags.month, dryRun });
    throw new Refusal(USAGE);
  } catch (trouble) {
    if (!(trouble instanceof Refusal)) throw trouble;
    world.complain(trouble.message);
    return 2;
  }
}

export const theRealWorld = () => ({
  env: process.env,
  run: (command, args, { stdin } = {}) => {
    const { status, stdout, stderr } = spawnSync(command, args, { cwd: REPOSITORY, input: stdin, encoding: "utf8" });
    return { status, stdout, stderr };
  },
  fetch: (address, options) => fetch(address, options),
  lockfile: () => readFileSync(join(REPOSITORY, "package-lock.json"), "utf8"),
  config: () => readFileSync(join(REPOSITORY, "wrangler.jsonc"), "utf8"),
  now: () => new Date(),
  randomBytes,
  sleep: (ms) => new Promise((resume) => setTimeout(resume, ms)),
  print: (text) => console.log(text),
  complain: (text) => console.error(text),
  remove: (path) => rmSync(path, { force: true }),
});

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exit(await main(process.argv.slice(2), theRealWorld()));
}
