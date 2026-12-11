import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DURATION_QUERY, GRAPHQL_ADDRESS, KEEPER_TAGS, REQUESTS_QUERY, ROWS_ONE_QUERY_RETURNS, SETTINGS_OF_A_NEW_WORKSPACE, WAITS_FOR_A_NEW_INN_MS, WRANGLER_VERSION_WITHOUT_A_LOCKFILE, bucketAddress, main, namespacesAddress } from "../bin/workspace.mjs";

const HEAD = "1111111111111111111111111111111111111111";
const LATER_HEAD = "2222222222222222222222222222222222222222";
const ADDRESS = "https://pony-acme.example-account.workers.dev";
const INN_ID = "inn_made_up_for_this_test";
const INVITATION = ADDRESS + "/join/00000000000000000000000000000000";
const FAKE_CLOUDFLARE_TOKEN = "made-up-cloudflare-token-for-this-test";
const NOON = new Date("2026-12-10T12:00:00.000Z");
const ACCOUNT = "made-up-account";
const CLOUDFLARE = { CLOUDFLARE_API_TOKEN: FAKE_CLOUDFLARE_TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
const NO_CLOUDFLARE = { CLOUDFLARE_API_TOKEN: undefined, CLOUDFLARE_ACCOUNT_ID: undefined };
const NAMESPACES = ["namespace-of-the-directory", "namespace-of-the-rooms", "namespace-of-the-watches"];
const NAMESPACES_CLOUDFLARE_LISTS = [
  { id: NAMESPACES[0], name: "pony-acme_Directory", script: "pony-acme", class: "Directory" },
  { id: "namespace-of-another-worker", name: "someone-elses-worker_Directory", script: "someone-elses-worker", class: "Directory" },
  { id: NAMESPACES[1], name: "pony-acme_Room", script: "pony-acme", class: "Room" },
  { id: NAMESPACES[2], name: "pony-acme_NameWatch", script: "pony-acme", class: "NameWatch" },
];

const WRANGLER = "wrangler@" + WRANGLER_VERSION_WITHOUT_A_LOCKFILE;
const SETTINGS_BEFORE_NEW_WORKSPACES_HAD_THEIR_OWN = ["--var", "INN_NAME:Acme Inn", "--var", "OPEN_DOOR:false", "--var", "ROOM_INVITES:true", "--var", "PINTS:false"];
const SETTINGS = ["--var", "INN_NAME:Acme Inn", "--var", "OPEN_DOOR:false", "--var", "ROOM_INVITES:true", "--var", "PINTS:true", "--var", "DM_DEFAULT:open"];
const DEPLOY = [WRANGLER, "deploy", "--name", "pony-acme", ...SETTINGS];
const BUCKET = "acme-files";
const REPOSITORY = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const WRANGLER_JSONC = readFileSync(join(REPOSITORY, "wrangler.jsonc"), "utf8");
const DEPLOY_PAUSED = [...DEPLOY, "--var", "PAUSED:true"];
const PUT_INN_KEY = [WRANGLER, "secret", "put", "INN_KEY", "--name", "pony-acme"];
const PUT_OWNER_TOKEN = [WRANGLER, "secret", "put", "OWNER_TOKEN", "--name", "pony-acme"];

const answering = (status, data) => ({ status, json: async () => data });

function worldIn(dir, { failing = () => false, head = HEAD, graphql = () => answering(200, { data: null }), inn = () => undefined, bucket = () => answering(200, { success: true }), config = () => WRANGLER_JSONC, extraEnv = {}, lockfile = () => { throw new Error("no such file"); } } = {}) {
  const world = {
    dir,
    ran: [],
    asked: [],
    printed: [],
    slept: [],
    modeOfKeysAtEachRun: [],
    randomCalls: 0,
    env: { ...(dir ? { PONY_WORKSPACES_DIR: dir } : {}), ...CLOUDFLARE, ...extraEnv },
    run: (command, args, { stdin } = {}) => {
      world.ran.push({ command, args, stdin });
      if (command === "git") return { status: 0, stdout: head + "\n", stderr: "" };
      const keysPath = join(dir, "acme.keys.json");
      world.modeOfKeysAtEachRun.push(existsSync(keysPath) ? statSync(keysPath).mode & 0o777 : null);
      if (failing(args)) return { status: 1, stdout: "", stderr: "made to fail, having been handed " + stdin };
      return { status: 0, stdout: args[1] === "deploy" ? `Uploaded pony-acme\n  ${ADDRESS}\n` : "", stderr: "" };
    },
    fetch: async (address, options = {}) => {
      world.asked.push({ address, options });
      if (address === GRAPHQL_ADDRESS) return graphql(JSON.parse(options.body));
      if (address.startsWith(bucketAddress(ACCOUNT, ""))) return bucket(address);
      if (address === namespacesAddress(ACCOUNT, 1)) return answering(200, { success: true, result: NAMESPACES_CLOUDFLARE_LISTS });
      const made = await inn(address, options);
      if (made) return made;
      if (address.endsWith("/api/info")) return answering(200, { manifest: JSON.stringify({ inn: INN_ID }) });
      if (address.endsWith("/api/invites")) return answering(201, { link: INVITATION, tags: JSON.parse(options.body).tags });
      return answering(404, {});
    },
    lockfile,
    config,
    now: () => NOON,
    randomBytes: (length) => Buffer.alloc(length, ++world.randomCalls),
    sleep: async (ms) => { world.slept.push(ms); },
    print: (text) => world.printed.push(text),
    complain: (text) => world.printed.push(text),
  };
  return world;
}

const aFolder = () => mkdtempSync(join(tmpdir(), "pony-workspaces-"));
const wranglerRuns = (world) => world.ran.filter(({ command }) => command === "npx").map(({ args }) => args);
const keysIn = (dir) => JSON.parse(readFileSync(join(dir, "acme.keys.json"), "utf8"));
const registerIn = (dir) => JSON.parse(readFileSync(join(dir, "register.json"), "utf8"));
const openedSays = (dir) => ["keeper's invitation: " + INVITATION, "address: " + ADDRESS, `The keeper's invitation works once, within seven days. Whoever redeems it holds the moderator and human tags and keeps the inn day to day; the innkeeper's token stays in ${join(dir, "acme.keys.json")}.`];
const openAcme = (world, ...more) => main(["open", "acme", "--name", "Acme Inn", "--plan", "small", ...more], world);

function secretsAreNowhereBut(world, dir) {
  const { INN_KEY, OWNER_TOKEN } = keysIn(dir);
  assert.match(INN_KEY, /^[0-9a-f]{64}$/);
  assert.match(OWNER_TOKEN, /^[0-9a-f]{64}$/);
  assert.notEqual(INN_KEY, OWNER_TOKEN);
  for (const secret of [INN_KEY, OWNER_TOKEN]) {
    assert.ok(!JSON.stringify(world.ran.map(({ command, args }) => [command, args])).includes(secret), "a secret is in a command line");
    assert.ok(!world.printed.join("\n").includes(secret), "a secret was printed");
    assert.ok(!readFileSync(join(dir, "register.json"), "utf8").includes(secret), "a secret is in the register");
    assert.ok(!world.asked.some(({ address }) => address.includes(secret)), "a secret is in an address");
  }
  assert.ok(!world.printed.join("\n").includes(FAKE_CLOUDFLARE_TOKEN), "Cloudflare's token was printed");
  assert.ok(!JSON.stringify(world.ran.map(({ command, args }) => [command, args])).includes(FAKE_CLOUDFLARE_TOKEN), "Cloudflare's token is in a command line");
  assert.ok(!readFileSync(join(dir, "register.json"), "utf8").includes(FAKE_CLOUDFLARE_TOKEN), "Cloudflare's token is in the register");
  return { INN_KEY, OWNER_TOKEN };
}

test("open writes the keys for the owner only before wrangler runs, deploys, sets both secrets on stdin, invites and records", async () => {
  const dir = aFolder();
  const world = worldIn(dir);
  assert.equal(await openAcme(world), 0);

  assert.deepEqual(wranglerRuns(world), [DEPLOY, PUT_INN_KEY, PUT_OWNER_TOKEN]);
  assert.deepEqual(world.modeOfKeysAtEachRun, [0o600, 0o600, 0o600]);
  const { INN_KEY, OWNER_TOKEN } = secretsAreNowhereBut(world, dir);
  assert.deepEqual(world.ran.filter(({ command }) => command === "npx").map(({ stdin }) => stdin), [undefined, INN_KEY, OWNER_TOKEN]);

  const invited = world.asked.find(({ address }) => address === ADDRESS + "/api/invites");
  assert.equal(invited.options.method, "POST");
  assert.equal(invited.options.headers.authorization, "Bearer " + OWNER_TOKEN);
  assert.deepEqual(JSON.parse(invited.options.body), { label: "first", minutes: 10080, uses: 1, tags: ["moderator", "human"] });

  const learned = world.asked.find(({ address }) => address === namespacesAddress(ACCOUNT, 1));
  assert.equal(learned.options.headers.authorization, "Bearer " + FAKE_CLOUDFLARE_TOKEN);

  assert.deepEqual(registerIn(dir), [{ slug: "acme", worker: "pony-acme", name: "Acme Inn", address: ADDRESS, inn: INN_ID, namespaces: NAMESPACES, commit: HEAD, plan: "small", opened: NOON.toISOString(), state: "open", settings: { PINTS: "true", DM_DEFAULT: "open" } }]);
  assert.equal(statSync(join(dir, "register.json")).mode & 0o777, 0o600);
  assert.deepEqual(world.printed, openedSays(dir));
});

test("a slug that is malformed or taken is refused before any command runs", async () => {
  const dir = aFolder();
  for (const slug of ["ab", "Acme", "acme_inn", "a".repeat(33), "acme inn"]) {
    const world = worldIn(dir);
    assert.equal(await main(["open", slug, "--name", "Acme Inn"], world), 2, slug);
    assert.deepEqual(world.ran, []);
    assert.deepEqual(readdirSync(dir), []);
  }
  assert.equal(await openAcme(worldIn(dir)), 0);
  const again = worldIn(dir);
  assert.equal(await openAcme(again), 2);
  assert.deepEqual(again.ran, []);
  assert.match(again.printed.join("\n"), /already in the register/);
});

test("a folder that is not named, or that others can read, is refused", async () => {
  const unnamed = worldIn(undefined);
  assert.equal(await main(["open", "acme", "--name", "Acme Inn"], unnamed), 2);
  assert.match(unnamed.printed.join("\n"), /PONY_WORKSPACES_DIR is not set/);
  assert.deepEqual(unnamed.ran, []);

  for (const mode of [0o750, 0o704, 0o755]) {
    const dir = aFolder();
    chmodSync(dir, mode);
    const world = worldIn(dir);
    assert.equal(await openAcme(world), 2);
    assert.deepEqual(world.ran, []);
    assert.deepEqual(readdirSync(dir), []);
    assert.equal(await main(["list"], world), 2);
  }
});

test("a folder inside this repository is refused, made or not", async () => {
  const repository = fileURLToPath(new URL("..", import.meta.url));
  for (const inside of [repository, join(repository, "test"), join(repository, "workspaces-not-made-yet", "deeper")]) {
    for (const words of [["open", "acme", "--name", "Acme Inn"], ["open", "acme", "--name", "Acme Inn", "--dry-run"], ["list"], ["usage"]]) {
      const world = worldIn(inside);
      assert.equal(await main(words, world), 2, inside + " " + words.join(" "));
      assert.match(world.printed.join("\n"), /inside this repository/);
      assert.deepEqual(world.ran, []);
      assert.deepEqual(world.asked, []);
    }
  }
  assert.ok(!existsSync(join(repository, "workspaces-not-made-yet")));
  assert.ok(!existsSync(join(repository, "acme.keys.json")) && !existsSync(join(repository, "test", "acme.keys.json")));
});

test("a deploy that fails leaves the keys written, and open again deploys and puts both secrets with those same keys", async () => {
  const dir = aFolder();
  const first = worldIn(dir, { failing: (args) => args[1] === "deploy" });
  assert.equal(await openAcme(first), 1);
  assert.deepEqual(wranglerRuns(first), [DEPLOY]);
  assert.deepEqual(first.modeOfKeysAtEachRun, [0o600]);
  assert.equal(registerIn(dir)[0].state, "failed at deploy");
  assert.equal(statSync(join(dir, "register.json")).mode & 0o777, 0o600);
  const kept = secretsAreNowhereBut(first, dir);
  assert.deepEqual(first.asked, []);

  const second = worldIn(dir);
  assert.equal(await main(["open", "acme"], second), 0);
  assert.deepEqual(wranglerRuns(second), [DEPLOY, PUT_INN_KEY, PUT_OWNER_TOKEN]);
  assert.deepEqual(second.ran.filter(({ command }) => command === "npx").map(({ stdin }) => stdin), [undefined, kept.INN_KEY, kept.OWNER_TOKEN]);
  assert.equal(second.randomCalls, 0);
  assert.deepEqual(keysIn(dir), { slug: "acme", ...kept });
  assert.equal(registerIn(dir)[0].state, "open");
  assert.deepEqual(registerIn(dir)[0].namespaces, NAMESPACES);
  secretsAreNowhereBut(second, dir);
});

test("without Cloudflare's token a workspace still opens, says its namespaces were not learned, and an upgrade with the token learns them", async () => {
  const dir = aFolder();
  const world = worldIn(dir, { extraEnv: NO_CLOUDFLARE });
  assert.equal(await openAcme(world), 0);
  assert.deepEqual(registerIn(dir)[0].namespaces, []);
  assert.equal(registerIn(dir)[0].state, "open");
  assert.match(world.printed[0], /^acme: its Durable Object namespaces were not learned/);
  assert.deepEqual(world.asked.map(({ address }) => address), [ADDRESS + "/api/info", ADDRESS + "/api/invites"]);

  const using = worldIn(dir, { graphql: () => answering(200, { data: { viewer: { accounts: [{ durableObjectsInvocationsAdaptiveGroups: [] }] } } }) });
  assert.equal(await main(["usage"], using), 0);
  assert.deepEqual(using.printed, ["usage in 2026-12", "acme\trequests 0\tduration: namespaces not known"]);
  assert.equal(using.asked.length, 1);

  assert.equal(await main(["upgrade", "acme"], worldIn(dir)), 0);
  assert.deepEqual(registerIn(dir)[0].namespaces, NAMESPACES);
});

test("a failure at the second secret keeps the keys and says where it stopped, and open again goes on from there with the same keys", async () => {
  const dir = aFolder();
  const first = worldIn(dir, { failing: (args) => args[3] === "OWNER_TOKEN" });
  assert.equal(await openAcme(first), 1);
  assert.deepEqual(wranglerRuns(first), [DEPLOY, PUT_INN_KEY, PUT_OWNER_TOKEN]);
  assert.equal(registerIn(dir)[0].state, "failed at secret OWNER_TOKEN");
  assert.equal(registerIn(dir)[0].address, ADDRESS);
  assert.match(first.printed.join("\n"), /failed at secret OWNER_TOKEN/);
  assert.match(first.printed.join("\n"), /having been handed <hidden>/);
  const kept = secretsAreNowhereBut(first, dir);
  assert.deepEqual(first.asked, []);

  const second = worldIn(dir);
  assert.equal(await main(["open", "acme"], second), 0);
  assert.deepEqual(wranglerRuns(second), [PUT_OWNER_TOKEN]);
  assert.equal(second.randomCalls, 0);
  assert.deepEqual(keysIn(dir), { slug: "acme", ...kept });
  assert.equal(second.ran.find(({ command }) => command === "npx").stdin, kept.OWNER_TOKEN);
  assert.deepEqual(registerIn(dir).map(({ slug, state, inn, plan, name }) => ({ slug, state, inn, plan, name })), [{ slug: "acme", state: "open", inn: INN_ID, plan: "small", name: "Acme Inn" }]);
  secretsAreNowhereBut(second, dir);
});

const timesAsked = (world, path) => world.asked.filter(({ address }) => address === ADDRESS + path).length;

function answeringAtFirst(path, early) {
  const left = [...early];
  return (address) => {
    if (!address.endsWith(path) || !left.length) return undefined;
    const next = left.shift();
    if (next instanceof Error) throw next;
    return answering(next, {});
  };
}

test("an invitation refused with 500 twice, the secret not yet at the Worker, is asked again after the waits and open finishes with one deploy and the same keys", async () => {
  const dir = aFolder();
  const world = worldIn(dir, { inn: answeringAtFirst("/api/invites", [500, 500]) });
  assert.equal(await openAcme(world), 0);
  assert.deepEqual(wranglerRuns(world), [DEPLOY, PUT_INN_KEY, PUT_OWNER_TOKEN]);
  assert.equal(timesAsked(world, "/api/invites"), 3);
  assert.equal(timesAsked(world, "/api/info"), 1);
  assert.deepEqual(world.slept, WAITS_FOR_A_NEW_INN_MS.slice(0, 2));
  assert.equal(world.randomCalls, 2);
  const { OWNER_TOKEN } = secretsAreNowhereBut(world, dir);
  assert.ok(world.asked.filter(({ address }) => address === ADDRESS + "/api/invites").every(({ options }) => options.headers.authorization === "Bearer " + OWNER_TOKEN));
  assert.equal(registerIn(dir)[0].state, "open");
  assert.deepEqual(world.printed, openedSays(dir));

  const unreachedThen503 = worldIn(aFolder(), { inn: answeringAtFirst("/api/info", [new Error("connection refused"), 503]) });
  assert.equal(await openAcme(unreachedThen503), 0);
  assert.equal(timesAsked(unreachedThen503, "/api/info"), 3);
  assert.equal(timesAsked(unreachedThen503, "/api/invites"), 1);
  assert.deepEqual(unreachedThen503.slept, WAITS_FOR_A_NEW_INN_MS.slice(0, 2));
  assert.deepEqual(wranglerRuns(unreachedThen503), [DEPLOY, PUT_INN_KEY, PUT_OWNER_TOKEN]);
});

test("an invitation or an info refused with 401, 403 or 404 fails at once, with no wait and no second asking", async () => {
  for (const [path, step] of [["/api/invites", "invitation"], ["/api/info", "info"]]) {
    for (const status of [401, 403, 404]) {
      const dir = aFolder();
      const world = worldIn(dir, { inn: (address) => (address.endsWith(path) ? answering(status, {}) : undefined) });
      assert.equal(await openAcme(world), 1, path + " " + status);
      assert.equal(timesAsked(world, path), 1);
      assert.deepEqual(world.slept, []);
      assert.equal(registerIn(dir)[0].state, "failed at " + step);
      assert.ok(world.printed.join("\n").includes(`open acme failed at ${step}: ${ADDRESS}${path} answered ${status}\n`));
      assert.ok(!world.printed.join("\n").includes("gave up"));
    }
  }
});

test("an invitation refused with 500 every time gives up after the bounded tries, says so, and open again goes on from that step with no deploy", async () => {
  const dir = aFolder();
  const first = worldIn(dir, { inn: (address) => (address.endsWith("/api/invites") ? answering(500, {}) : undefined) });
  assert.equal(await openAcme(first), 1);
  assert.deepEqual(WAITS_FOR_A_NEW_INN_MS, [1000, 2000, 4000, 8000, 15000]);
  assert.deepEqual(first.slept, WAITS_FOR_A_NEW_INN_MS);
  assert.equal(first.slept.reduce((sum, ms) => sum + ms, 0), 30000);
  assert.equal(timesAsked(first, "/api/invites"), 6);
  assert.deepEqual(wranglerRuns(first), [DEPLOY, PUT_INN_KEY, PUT_OWNER_TOKEN]);
  assert.deepEqual(first.printed, [`open acme failed at invitation: ${ADDRESS}/api/invites answered 500 on the last of 6 tries over 30 seconds, and the script gave up: a secret just put can take a moment to reach the Worker.\nThe keys are kept in ${join(dir, "acme.keys.json")}. Run open acme again to go on from this step with the same keys.`]);
  assert.deepEqual(registerIn(dir).map(({ state, address, inn }) => ({ state, address, inn })), [{ state: "failed at invitation", address: ADDRESS, inn: INN_ID }]);
  const kept = secretsAreNowhereBut(first, dir);

  const second = worldIn(dir);
  assert.equal(await main(["open", "acme"], second), 0);
  assert.deepEqual(wranglerRuns(second), []);
  assert.equal(second.randomCalls, 0);
  assert.deepEqual(second.slept, []);
  assert.deepEqual(keysIn(dir), { slug: "acme", ...kept });
  assert.deepEqual(second.asked.map(({ address }) => address), [ADDRESS + "/api/invites", namespacesAddress(ACCOUNT, 1)]);
  assert.equal(second.asked[0].options.headers.authorization, "Bearer " + kept.OWNER_TOKEN);
  assert.equal(registerIn(dir)[0].state, "open");
  assert.deepEqual(second.printed, openedSays(dir));

  const unreached = worldIn(aFolder(), { inn: (address) => { if (address.endsWith("/api/info")) throw new Error("connection refused"); } });
  assert.equal(await openAcme(unreached), 1);
  assert.deepEqual(unreached.slept, WAITS_FOR_A_NEW_INN_MS);
  assert.match(unreached.printed.join("\n"), /failed at info: .*\/api\/info could not be reached \(connection refused\) on the last of 6 tries over 30 seconds, and the script gave up/);
});

test("upgrade asks the inn again after a 503, gives up on 500 for ever saying it is safe to repeat, and takes any answer from a paused inn at once", async () => {
  const dir = aFolder();
  assert.equal(await openAcme(worldIn(dir)), 0);

  const slow = worldIn(dir, { head: LATER_HEAD, inn: answeringAtFirst("/api/info", [503, 500]) });
  assert.equal(await main(["upgrade", "acme"], slow), 0);
  assert.equal(timesAsked(slow, "/api/info"), 3);
  assert.deepEqual(slow.slept, WAITS_FOR_A_NEW_INN_MS.slice(0, 2));
  assert.deepEqual(wranglerRuns(slow), [DEPLOY, PUT_INN_KEY, PUT_OWNER_TOKEN]);
  assert.equal(registerIn(dir)[0].commit, LATER_HEAD);

  const never = worldIn(dir, { head: HEAD, inn: (address) => (address.endsWith("/api/info") ? answering(500, {}) : undefined) });
  assert.equal(await main(["upgrade", "acme"], never), 1);
  assert.deepEqual(never.slept, WAITS_FOR_A_NEW_INN_MS);
  assert.equal(registerIn(dir)[0].commit, LATER_HEAD);
  assert.deepEqual(never.printed, [`upgrade acme failed at info: ${ADDRESS}/api/info answered 500 on the last of 6 tries over 30 seconds, and the script gave up: a secret just put can take a moment to reach the Worker.\nStopped there. Run it again: it is safe to repeat.`]);

  const refused = worldIn(dir, { head: HEAD, inn: (address) => (address.endsWith("/api/info") ? answering(401, {}) : undefined) });
  assert.equal(await main(["upgrade", "acme"], refused), 1);
  assert.deepEqual(refused.slept, []);
  assert.equal(timesAsked(refused, "/api/info"), 1);

  assert.equal(await main(["pause", "acme"], worldIn(dir, { head: LATER_HEAD })), 0);
  const paused = worldIn(dir, { head: LATER_HEAD, inn: (address) => (address.endsWith("/api/info") ? answering(503, {}) : undefined) });
  assert.equal(await main(["upgrade", "acme"], paused), 0);
  assert.deepEqual(paused.slept, []);
  assert.equal(timesAsked(paused, "/api/info"), 1);
});

test("pause and resume deploy every setting again with and without PAUSED, put both secrets back, and record the state", async () => {
  const dir = aFolder();
  assert.equal(await openAcme(worldIn(dir)), 0);

  const pausing = worldIn(dir);
  assert.equal(await main(["pause", "acme"], pausing), 0);
  assert.deepEqual(wranglerRuns(pausing), [DEPLOY_PAUSED, PUT_INN_KEY, PUT_OWNER_TOKEN]);
  assert.equal(registerIn(dir)[0].state, "paused");
  secretsAreNowhereBut(pausing, dir);

  const resuming = worldIn(dir);
  assert.equal(await main(["resume", "acme"], resuming), 0);
  assert.deepEqual(wranglerRuns(resuming), [DEPLOY, PUT_INN_KEY, PUT_OWNER_TOKEN]);
  assert.equal(registerIn(dir)[0].state, "open");

  const elsewhere = worldIn(dir, { head: LATER_HEAD });
  assert.equal(await main(["pause", "acme"], elsewhere), 2);
  assert.deepEqual(wranglerRuns(elsewhere), []);
  assert.equal(registerIn(dir)[0].state, "open");
});

test("upgrade deploys the checkout to a workspace with its recorded settings, asks the inn, and records the commit", async () => {
  const dir = aFolder();
  assert.equal(await openAcme(worldIn(dir)), 0);
  assert.equal(await main(["pause", "acme"], worldIn(dir)), 0);

  const upgrading = worldIn(dir, { head: LATER_HEAD });
  assert.equal(await main(["upgrade", "--all"], upgrading), 0);
  assert.deepEqual(wranglerRuns(upgrading), [DEPLOY_PAUSED, PUT_INN_KEY, PUT_OWNER_TOKEN]);
  assert.deepEqual(upgrading.asked.map(({ address }) => address), [ADDRESS + "/api/info", namespacesAddress(ACCOUNT, 1)]);
  assert.deepEqual(registerIn(dir).map(({ commit, state, namespaces }) => ({ commit, state, namespaces })), [{ commit: LATER_HEAD, state: "paused", namespaces: NAMESPACES }]);
  secretsAreNowhereBut(upgrading, dir);

  const wrongCommit = worldIn(dir, { head: LATER_HEAD });
  assert.equal(await main(["upgrade", "acme", "--commit", HEAD.slice(0, 12)], wrongCommit), 2);
  assert.deepEqual(wranglerRuns(wrongCommit), []);

  const failing = worldIn(dir, { head: HEAD, failing: (args) => args[1] === "deploy" });
  assert.equal(await main(["upgrade", "acme"], failing), 1);
  assert.equal(registerIn(dir)[0].commit, LATER_HEAD);
  assert.match(failing.printed.join("\n"), /upgrade acme failed at deploy/);
});

test("--dry-run runs nothing, asks nothing, writes nothing and shows no secret", async () => {
  const empty = join(aFolder(), "not-made-yet");
  const opening = worldIn(empty);
  assert.equal(await openAcme(opening, "--dry-run"), 0);
  assert.deepEqual(opening.ran, []);
  assert.deepEqual(opening.asked, []);
  assert.equal(opening.randomCalls, 0);
  assert.ok(!existsSync(empty));
  assert.equal(opening.printed[0], `wrangler ${WRANGLER_VERSION_WITHOUT_A_LOCKFILE} (from this script's own pin, there being no package-lock.json that names one)`);
  assert.ok(opening.printed.includes('npx ' + WRANGLER + ' deploy --name pony-acme --var "INN_NAME:Acme Inn" --var OPEN_DOOR:false --var ROOM_INVITES:true --var PINTS:true --var DM_DEFAULT:open'));
  assert.ok(opening.printed.includes("POST <the address wrangler prints>/api/invites   (authorization: Bearer <hidden>)   the keeper's invitation: one use, seven days, tags moderator and human"));
  assert.ok(opening.printed.includes("npx " + WRANGLER + " secret put INN_KEY --name pony-acme   (value on stdin: <hidden>)"));
  assert.ok(opening.printed.includes("npx " + WRANGLER + " secret put OWNER_TOKEN --name pony-acme   (value on stdin: <hidden>)"));

  const dir = aFolder();
  assert.equal(await openAcme(worldIn(dir)), 0);
  const before = readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]);
  for (const words of [["pause", "acme"], ["resume", "acme"], ["upgrade", "acme"], ["upgrade", "--all"]]) {
    const world = worldIn(dir, { head: LATER_HEAD });
    assert.equal(await main([...words, "--dry-run"], world), 0, words.join(" "));
    assert.deepEqual(world.ran, []);
    assert.deepEqual(world.asked, []);
    assert.ok(world.printed.some((line) => line.startsWith("npx " + WRANGLER + " deploy --name pony-acme ")));
    const { INN_KEY, OWNER_TOKEN } = keysIn(dir);
    assert.ok(!world.printed.join("\n").includes(INN_KEY) && !world.printed.join("\n").includes(OWNER_TOKEN));
  }
  assert.deepEqual(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]), before);
});

test("list prints one row for each workspace and none of its keys", async () => {
  const dir = aFolder();
  assert.equal(await openAcme(worldIn(dir)), 0);
  const world = worldIn(dir);
  assert.equal(await main(["list"], world), 0);
  assert.deepEqual(world.printed, [["acme", "pony-acme", "open", HEAD, NOON.toISOString(), ADDRESS, "small"].join("\t")]);
  const { INN_KEY, OWNER_TOKEN } = keysIn(dir);
  for (const secret of [INN_KEY, OWNER_TOKEN, FAKE_CLOUDFLARE_TOKEN]) assert.ok(!world.printed.join("\n").includes(secret));
  assert.deepEqual(world.ran, []);
  assert.deepEqual(world.asked, []);
});

test("usage asks for requests by Worker and for awake time by the namespaces in the register, a day at a time, and sums what Cloudflare answers", async () => {
  const dir = aFolder();
  assert.equal(await openAcme(worldIn(dir)), 0);
  const requestRows = [
    { sum: { requests: 40 }, dimensions: { scriptName: "pony-acme" } },
    { sum: { requests: 2 }, dimensions: { scriptName: "pony-acme" } },
    { sum: { requests: 900 }, dimensions: { scriptName: "someone-elses-worker" } },
  ];
  const durationRowsOf = {
    "2026-11-01T00:00:00Z": [
      { sum: { duration: 1.5, activeTime: 100 }, dimensions: { namespaceId: NAMESPACES[0], objectId: "one", datetimeHour: "2026-11-01T03:00:00Z" } },
      { sum: { duration: 2, activeTime: 20 }, dimensions: { namespaceId: NAMESPACES[1], objectId: "two", datetimeHour: "2026-11-01T03:00:00Z" } },
      { sum: { duration: 700, activeTime: 7000 }, dimensions: { namespaceId: "namespace-of-another-worker", objectId: "three", datetimeHour: "2026-11-01T04:00:00Z" } },
    ],
    "2026-11-30T00:00:00Z": [
      { sum: { duration: 0.25, activeTime: 3 }, dimensions: { namespaceId: NAMESPACES[1], objectId: "two", datetimeHour: "2026-11-30T23:00:00Z" } },
    ],
  };
  const requestsAnswer = answering(200, { data: { viewer: { accounts: [{ durableObjectsInvocationsAdaptiveGroups: requestRows }] } } });
  const asked = [];
  const both = worldIn(dir, {
    graphql: (body) => {
      asked.push(body);
      return body.query === REQUESTS_QUERY ? requestsAnswer : answering(200, { data: { viewer: { accounts: [{ durableObjectsPeriodicGroups: durationRowsOf[body.variables.from] || [] }] } } });
    },
  });
  assert.equal(await main(["usage", "--month", "2026-11"], both), 0);
  assert.deepEqual(both.printed, ["usage in 2026-11", "acme\trequests 42\tduration 3.75\tactiveTime 123"]);
  assert.deepEqual(asked.map(({ query }) => query), [REQUESTS_QUERY, ...Array(30).fill(DURATION_QUERY)]);
  assert.deepEqual(asked[0].variables, { account: ACCOUNT, from: "2026-11-01T00:00:00Z", to: "2026-11-30T23:59:59Z", scripts: ["pony-acme"] });
  assert.deepEqual(asked[1].variables, { account: ACCOUNT, from: "2026-11-01T00:00:00Z", to: "2026-11-01T23:59:59Z", namespaces: NAMESPACES });
  assert.deepEqual(asked[30].variables, { account: ACCOUNT, from: "2026-11-30T00:00:00Z", to: "2026-11-30T23:59:59Z", namespaces: NAMESPACES });
  assert.ok(both.asked.every(({ address, options }) => address === GRAPHQL_ADDRESS && options.method === "POST" && options.headers.authorization === "Bearer " + FAKE_CLOUDFLARE_TOKEN));
  assert.ok(!both.printed.join("\n").includes(FAKE_CLOUDFLARE_TOKEN));
  assert.deepEqual(both.ran, []);

  for (const [query, dataset, dimension] of [[REQUESTS_QUERY, "durableObjectsInvocationsAdaptiveGroups", "scriptName"], [DURATION_QUERY, "durableObjectsPeriodicGroups", "namespaceId objectId datetimeHour"]]) {
    assert.ok(query.includes("viewer { accounts(filter: { accountTag: $account })"), dataset);
    assert.ok(query.includes(dataset + "(limit: " + ROWS_ONE_QUERY_RETURNS), dataset);
    assert.ok(query.includes("datetime_geq: $from, datetime_leq: $to"), dataset);
    assert.ok(query.includes("dimensions { " + dimension + " }"), dataset);
  }
  assert.ok(REQUESTS_QUERY.includes("sum { requests }") && REQUESTS_QUERY.includes("scriptName_in: $scripts"));
  assert.ok(DURATION_QUERY.includes("sum { duration activeTime }") && DURATION_QUERY.includes("namespaceId_in: $namespaces"));

  const thisMonth = [];
  const durationRefused = worldIn(dir, {
    graphql: (body) => {
      thisMonth.push(body);
      return body.query === REQUESTS_QUERY ? requestsAnswer : answering(200, { data: null, errors: [{ message: "unknown field duration, asked with " + FAKE_CLOUDFLARE_TOKEN }] });
    },
  });
  assert.equal(await main(["usage"], durationRefused), 0);
  assert.deepEqual(durationRefused.printed, ["usage could not read Durable Object duration: unknown field duration, asked with <hidden>", "usage in 2026-12", "acme\trequests 42\tduration: not read"]);
  assert.deepEqual(thisMonth.map(({ variables }) => [variables.from, variables.to]), [["2026-12-01T00:00:00Z", "2026-12-31T23:59:59Z"], ["2026-12-01T00:00:00Z", "2026-12-01T23:59:59Z"]]);

  const upToNow = [];
  const partMonth = worldIn(dir, {
    graphql: (body) => {
      upToNow.push(body);
      return body.query === REQUESTS_QUERY ? requestsAnswer : answering(200, { data: { viewer: { accounts: [{ durableObjectsPeriodicGroups: Array(ROWS_ONE_QUERY_RETURNS).fill({ sum: { duration: 1, activeTime: 1 }, dimensions: { namespaceId: NAMESPACES[2], objectId: "many", datetimeHour: "an hour" } }).slice(0, body.variables.from === "2026-12-10T00:00:00Z" ? ROWS_ONE_QUERY_RETURNS : 0) }] } } });
    },
  });
  assert.equal(await main(["usage"], partMonth), 0);
  assert.equal(upToNow.length, 11);
  assert.deepEqual(partMonth.printed, [`2026-12-10 came back with ${ROWS_ONE_QUERY_RETURNS} rows, the most one query returns: the awake time shown is too low.`, "usage in 2026-12", `acme\trequests 42\tduration ${ROWS_ONE_QUERY_RETURNS}\tactiveTime ${ROWS_ONE_QUERY_RETURNS}`]);

  const requestsRefused = worldIn(dir, { graphql: () => answering(403, { data: null, errors: [{ message: "not allowed" }] }) });
  assert.equal(await main(["usage"], requestsRefused), 1);
  assert.deepEqual(requestsRefused.printed, ["usage could not read requests: not allowed"]);

  const noToken = worldIn(dir, { extraEnv: NO_CLOUDFLARE });
  assert.equal(await main(["usage"], noToken), 2);
  assert.deepEqual(noToken.asked, []);
});

test("every wrangler call runs one exact version: the one named in the environment, else the one the lockfile resolved, else the script's own", async () => {
  const lockfile = () => JSON.stringify({ packages: { "": { devDependencies: { wrangler: "^4" } }, "node_modules/wrangler": { version: "4.100.2" } } });
  const everyCallAt = (world, version) => {
    assert.ok(wranglerRuns(world).length >= 3);
    assert.ok(world.ran.every(({ command }) => command === "git" || command === "npx"));
    assert.deepEqual([...new Set(wranglerRuns(world).map(([tool]) => tool))], ["wrangler@" + version]);
  };

  const unlocked = worldIn(aFolder());
  assert.equal(await openAcme(unlocked), 0);
  everyCallAt(unlocked, WRANGLER_VERSION_WITHOUT_A_LOCKFILE);
  assert.match(WRANGLER_VERSION_WITHOUT_A_LOCKFILE, /^\d+\.\d+\.\d+$/);

  for (const lockfileWithoutOne of [() => "not json", () => JSON.stringify({ packages: {} })]) {
    const world = worldIn(aFolder(), { lockfile: lockfileWithoutOne });
    assert.equal(await openAcme(world), 0);
    everyCallAt(world, WRANGLER_VERSION_WITHOUT_A_LOCKFILE);
  }

  const dir = aFolder();
  const locked = worldIn(dir, { lockfile });
  assert.equal(await openAcme(locked), 0);
  everyCallAt(locked, "4.100.2");

  const named = { lockfile, extraEnv: { PONY_WRANGLER_VERSION: "4.151.1" } };
  for (const words of [["pause", "acme"], ["resume", "acme"], ["upgrade", "acme"]]) {
    const world = worldIn(dir, named);
    assert.equal(await main(words, world), 0, words.join(" "));
    everyCallAt(world, "4.151.1");
  }

  const dryLocked = worldIn(dir, { lockfile });
  assert.equal(await main(["pause", "acme", "--dry-run"], dryLocked), 0);
  assert.equal(dryLocked.printed[0], "wrangler 4.100.2 (from package-lock.json)");
  assert.ok(dryLocked.printed.some((line) => line.startsWith("npx wrangler@4.100.2 deploy ")));
  const dryNamed = worldIn(dir, named);
  assert.equal(await main(["upgrade", "--all", "--dry-run"], dryNamed), 0);
  assert.equal(dryNamed.printed[0], "wrangler 4.151.1 (from PONY_WRANGLER_VERSION)");
  assert.ok(dryNamed.printed.some((line) => line.startsWith("npx wrangler@4.151.1 secret put INN_KEY ")));

  for (const loose of ["^4", "4", "latest", "4.151.1 --yes", "4.151"]) {
    const fresh = aFolder();
    for (const words of [["open", "acme", "--name", "Acme Inn"], ["open", "acme", "--name", "Acme Inn", "--dry-run"]]) {
      const world = worldIn(fresh, { extraEnv: { PONY_WRANGLER_VERSION: loose } });
      assert.equal(await main(words, world), 2, loose);
      assert.deepEqual(world.ran, []);
      assert.deepEqual(readdirSync(fresh), []);
      assert.match(world.printed.join("\n"), /one exact version/);
    }
    const world = worldIn(dir, { extraEnv: { PONY_WRANGLER_VERSION: loose } });
    assert.equal(await main(["pause", "acme"], world), 2, loose);
    assert.deepEqual(world.ran, []);
  }
  const looseLock = worldIn(dir, { lockfile: () => JSON.stringify({ packages: { "node_modules/wrangler": { version: "^4" } } }) });
  assert.equal(await main(["upgrade", "acme"], looseLock), 2);
  assert.deepEqual(looseLock.ran, []);
});

test("usage records the month's figures in the register under that month, over what it recorded before, and not on --dry-run", async () => {
  const dir = aFolder();
  assert.equal(await openAcme(worldIn(dir)), 0);
  const cloudflareSaying = (requests, duration, activeTime) => (body) => body.query === REQUESTS_QUERY
    ? answering(200, { data: { viewer: { accounts: [{ durableObjectsInvocationsAdaptiveGroups: [{ sum: { requests }, dimensions: { scriptName: "pony-acme" } }] }] } } })
    : answering(200, { data: { viewer: { accounts: [{ durableObjectsPeriodicGroups: body.variables.from.endsWith("-01T00:00:00Z") ? [{ sum: { duration, activeTime }, dimensions: { namespaceId: NAMESPACES[1], objectId: "one", datetimeHour: "an hour" } }] : [] }] } } });
  const before = readFileSync(join(dir, "register.json"), "utf8");

  const dry = worldIn(dir, { graphql: cloudflareSaying(7, 1.5, 30) });
  assert.equal(await main(["usage", "--month", "2026-11", "--dry-run"], dry), 0);
  assert.deepEqual(dry.printed, ["usage in 2026-11", "acme\trequests 7\tduration 1.5\tactiveTime 30", `write ${join(dir, "register.json")} (mode 600): usage in 2026-11 for 1 workspaces`]);
  assert.equal(readFileSync(join(dir, "register.json"), "utf8"), before);

  assert.equal(await main(["usage", "--month", "2026-11"], worldIn(dir, { graphql: cloudflareSaying(7, 1.5, 30) })), 0);
  assert.deepEqual(registerIn(dir)[0].usage, { "2026-11": { requests: 7, duration: 1.5, activeTime: 30, read: NOON.toISOString() } });
  assert.equal(statSync(join(dir, "register.json")).mode & 0o777, 0o600);
  assert.deepEqual({ ...registerIn(dir)[0], usage: undefined }, { ...JSON.parse(before)[0], usage: undefined });

  assert.equal(await main(["usage"], worldIn(dir, { graphql: cloudflareSaying(3, 0.5, 4) })), 0);
  assert.equal(await main(["usage", "--month", "2026-11"], worldIn(dir, { graphql: cloudflareSaying(9, 2, 40) })), 0);
  assert.deepEqual(registerIn(dir)[0].usage, {
    "2026-11": { requests: 9, duration: 2, activeTime: 40, read: NOON.toISOString() },
    "2026-12": { requests: 3, duration: 0.5, activeTime: 4, read: NOON.toISOString() },
  });

  const durationRefused = worldIn(dir, { graphql: (body) => body.query === REQUESTS_QUERY ? cloudflareSaying(11)(body) : answering(200, { data: null, errors: [{ message: "refused" }] }) });
  assert.equal(await main(["usage", "--month", "2026-11"], durationRefused), 0);
  assert.deepEqual(registerIn(dir)[0].usage["2026-11"], { requests: 11, read: NOON.toISOString() });

  const requestsRefused = worldIn(dir, { graphql: () => answering(403, { data: null, errors: [{ message: "not allowed" }] }) });
  const held = readFileSync(join(dir, "register.json"), "utf8");
  assert.equal(await main(["usage", "--month", "2026-11"], requestsRefused), 1);
  assert.equal(readFileSync(join(dir, "register.json"), "utf8"), held);

  assert.equal(await main(["pause", "acme"], worldIn(dir)), 0);
  assert.equal(await main(["upgrade", "acme"], worldIn(dir)), 0);
  assert.deepEqual(Object.keys(registerIn(dir)[0].usage), ["2026-11", "2026-12"]);

  const listing = worldIn(dir);
  assert.equal(await main(["list"], listing), 0);
  assert.deepEqual(listing.printed, [["acme", "pony-acme", "paused", HEAD, NOON.toISOString(), ADDRESS, "small"].join("\t")]);
});

test("the first link open prints is the keeper's invitation, asked for with the moderator and human tags for one use", async () => {
  const dir = aFolder();
  const world = worldIn(dir);
  assert.equal(await openAcme(world), 0);
  assert.deepEqual(KEEPER_TAGS, ["moderator", "human"]);
  const firstWithALink = world.printed.find((line) => line.includes("https://"));
  assert.equal(firstWithALink, "keeper's invitation: " + INVITATION);
  const invited = world.asked.filter(({ address }) => address === ADDRESS + "/api/invites");
  assert.equal(invited.length, 1, "one invitation is made, and it is the keeper's");
  assert.deepEqual([JSON.parse(invited[0].options.body).tags, JSON.parse(invited[0].options.body).uses], [["moderator", "human"], 1]);
});

test("an inn that makes the invitation without the keeper's tags fails the open at that step and its link is never printed", async () => {
  for (const answered of [{ link: INVITATION }, { link: INVITATION, tags: ["human"] }, { link: INVITATION, tags: "moderator human" }]) {
    const dir = aFolder();
    const first = worldIn(dir, { inn: (address) => (address.endsWith("/api/invites") ? answering(201, answered) : undefined) });
    assert.equal(await openAcme(first), 1, JSON.stringify(answered));
    assert.equal(registerIn(dir)[0].state, "failed at invitation");
    assert.ok(!first.printed.join("\n").includes(INVITATION), "a link that gives an ordinary key is not printed as the keeper's");
    assert.match(first.printed.join("\n"), /does not carry the moderator and human tags/);
    assert.deepEqual(first.slept, []);

    const second = worldIn(dir);
    assert.equal(await main(["open", "acme"], second), 0);
    assert.deepEqual(wranglerRuns(second), []);
    assert.deepEqual(second.printed, openedSays(dir));
  }
});

test("a new workspace has pints on and direct messages open, records that, and keeps both through pause, resume and upgrade", async () => {
  const dir = aFolder();
  assert.equal(await openAcme(worldIn(dir)), 0);
  assert.deepEqual(SETTINGS_OF_A_NEW_WORKSPACE, { PINTS: "true", DM_DEFAULT: "open" });
  assert.deepEqual(registerIn(dir)[0].settings, { PINTS: "true", DM_DEFAULT: "open" });
  for (const [words, deployed] of [[["pause", "acme"], DEPLOY_PAUSED], [["resume", "acme"], DEPLOY], [["upgrade", "acme"], DEPLOY], [["upgrade", "--all"], DEPLOY]]) {
    const world = worldIn(dir);
    assert.equal(await main(words, world), 0, words.join(" "));
    assert.deepEqual(wranglerRuns(world)[0], deployed, words.join(" "));
    assert.deepEqual(registerIn(dir)[0].settings, { PINTS: "true", DM_DEFAULT: "open" });
  }
});

function aWorkspaceOpenedBeforeNewOnesHadTheirOwnSettings() {
  const dir = aFolder();
  chmodSync(dir, 0o700);
  const entry = { slug: "acme", worker: "pony-acme", name: "Acme Inn", address: ADDRESS, inn: INN_ID, namespaces: NAMESPACES, commit: HEAD, plan: "small", opened: "2026-12-01T12:00:00.000Z", state: "open" };
  writeFileSync(join(dir, "register.json"), JSON.stringify([entry], null, 2) + "\n", { mode: 0o600 });
  writeFileSync(join(dir, "acme.keys.json"), JSON.stringify({ slug: "acme", INN_KEY: "aa".repeat(32), OWNER_TOKEN: "bb".repeat(32) }, null, 2) + "\n", { mode: 0o600 });
  return { dir, entry };
}

test("a workspace opened before this, with no settings in the register, is deployed by every verb with the settings it had: pints off, no DM_DEFAULT, no files bucket", async () => {
  const { dir, entry } = aWorkspaceOpenedBeforeNewOnesHadTheirOwnSettings();
  const asItWas = [WRANGLER, "deploy", "--name", "pony-acme", ...SETTINGS_BEFORE_NEW_WORKSPACES_HAD_THEIR_OWN];
  for (const [words, deployed, state] of [[["upgrade", "acme"], asItWas, "open"], [["upgrade", "--all"], asItWas, "open"], [["pause", "acme"], [...asItWas, "--var", "PAUSED:true"], "paused"], [["upgrade", "acme"], [...asItWas, "--var", "PAUSED:true"], "paused"], [["resume", "acme"], asItWas, "open"]]) {
    const dry = worldIn(dir);
    assert.equal(await main([...words, "--dry-run"], dry), 0, words.join(" "));
    assert.ok(dry.printed.includes("npx " + deployed.map((word) => (/\s/.test(word) ? JSON.stringify(word) : word)).join(" ")), `${words.join(" ")} --dry-run shows the settings it had: ${dry.printed.join(" | ")}`);
    assert.ok(!dry.printed.join("\n").includes("DM_DEFAULT") && !dry.printed.join("\n").includes("PINTS:true") && !dry.printed.join("\n").includes("--config"));

    const world = worldIn(dir);
    assert.equal(await main(words, world), 0, words.join(" "));
    assert.deepEqual(wranglerRuns(world), [deployed, PUT_INN_KEY, PUT_OWNER_TOKEN], words.join(" "));
    assert.ok(!world.asked.some(({ address }) => address.includes("/r2/")), "no bucket is asked after");
    assert.deepEqual(registerIn(dir), [{ ...entry, state }], "the register gains no setting it did not have");
  }
  assert.deepEqual(readdirSync(dir).sort(), ["acme.keys.json", "register.json"]);
});

test("an open that failed before this and is run again goes on with the settings it began with", async () => {
  const { dir, entry } = aWorkspaceOpenedBeforeNewOnesHadTheirOwnSettings();
  writeFileSync(join(dir, "register.json"), JSON.stringify([{ ...entry, opened: "", state: "failed at deploy" }], null, 2) + "\n", { mode: 0o600 });
  const world = worldIn(dir);
  assert.equal(await main(["open", "acme"], world), 0);
  assert.deepEqual(wranglerRuns(world)[0], [WRANGLER, "deploy", "--name", "pony-acme", ...SETTINGS_BEFORE_NEW_WORKSPACES_HAD_THEIR_OWN]);
  assert.equal("settings" in registerIn(dir)[0], false);

  const withABucket = worldIn(dir);
  writeFileSync(join(dir, "register.json"), JSON.stringify([{ ...entry, opened: "", state: "failed at invitation" }], null, 2) + "\n", { mode: 0o600 });
  assert.equal(await main(["open", "acme", "--files", BUCKET], withABucket), 2);
  assert.match(withABucket.printed.join("\n"), /began opening with no files bucket/);
  assert.deepEqual(withABucket.ran, []);
  assert.deepEqual(withABucket.asked, []);
});

const CONFIG_PATH = (dir) => join(dir, "acme.wrangler.jsonc");
const deployWithFiles = (dir, ...more) => [WRANGLER, "deploy", "--config", CONFIG_PATH(dir), "--name", "pony-acme", ...SETTINGS, ...more];
const neverMadeABucket = (world) => assert.ok(!world.ran.some(({ args }) => args.includes("r2")) && world.asked.every(({ options = {} }) => !String(options.method || "GET").match(/PUT|DELETE/)) && world.asked.filter(({ address }) => address.includes("/r2/")).every(({ options = {} }) => (options.method || "GET") === "GET"), "no command or request makes or changes a bucket");

test("--files asks Cloudflare whether the bucket is there before anything is written or run, then deploys a copy of wrangler.jsonc that binds it as FILES", async () => {
  const dir = aFolder();
  const world = worldIn(dir);
  assert.equal(await openAcme(world, "--files", BUCKET), 0);

  assert.equal(world.asked[0].address, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/r2/buckets/${BUCKET}`);
  assert.equal(world.asked[0].options.headers.authorization, "Bearer " + FAKE_CLOUDFLARE_TOKEN);
  assert.equal(world.asked[0].options.method, undefined, "it is a GET");
  assert.deepEqual(wranglerRuns(world), [deployWithFiles(dir), PUT_INN_KEY, PUT_OWNER_TOKEN]);
  neverMadeABucket(world);

  const written = readFileSync(CONFIG_PATH(dir), "utf8");
  assert.equal(statSync(CONFIG_PATH(dir)).mode & 0o777, 0o600);
  assert.equal(written, WRANGLER_JSONC.replace('  "main": "src/index.ts",', `  "main": ${JSON.stringify(join(REPOSITORY, "src", "index.ts"))},\n  "r2_buckets": [{ "binding": "FILES", "bucket_name": "${BUCKET}" }],`));
  assert.notEqual(written, WRANGLER_JSONC);
  assert.ok(written.includes('"class_name": "Directory"') && written.includes('"migrations"'), "the copy keeps the Durable Objects and their migrations");
  assert.equal(registerIn(dir)[0].files, BUCKET);
  assert.deepEqual(world.printed, openedSays(dir));
  secretsAreNowhereBut(world, dir);

  for (const [words, deployed] of [[["pause", "acme"], deployWithFiles(dir, "--var", "PAUSED:true")], [["resume", "acme"], deployWithFiles(dir)], [["upgrade", "acme"], deployWithFiles(dir)], [["upgrade", "--all"], deployWithFiles(dir)]]) {
    const later = worldIn(dir);
    assert.equal(await main(words, later), 0, words.join(" "));
    assert.equal(later.asked[0].address, bucketAddress(ACCOUNT, BUCKET), `${words.join(" ")} asks after the bucket first`);
    assert.deepEqual(wranglerRuns(later), [deployed, PUT_INN_KEY, PUT_OWNER_TOKEN], words.join(" "));
    assert.equal(registerIn(dir)[0].files, BUCKET);
    neverMadeABucket(later);
  }

  const gone = worldIn(dir, { bucket: () => answering(404, { success: false }) });
  assert.equal(await main(["upgrade", "acme"], gone), 2);
  assert.deepEqual(gone.ran.filter(({ command }) => command === "npx"), [], "a bucket that has gone stops the upgrade before wrangler could make one");
  assert.match(gone.printed.join("\n"), /There is no R2 bucket named acme-files on this account\. This script binds a bucket that is already there and never makes one\./);
});

test("--files with a bucket that is not there, or that cannot be checked, is refused in a plain sentence with nothing written and nothing run", async () => {
  const refusals = [
    ["a bucket that is not there", { bucket: () => answering(404, { success: false }) }, /^There is no R2 bucket named acme-files on this account\. This script binds a bucket that is already there and never makes one\. Make the bucket yourself, or name one that exists\.$/],
    ["a token that may not read buckets", { bucket: () => answering(403, { success: false }) }, /^Whether the R2 bucket acme-files exists could not be checked: Cloudflare answered 403\. This script binds a bucket that is already there and never makes one\.$/],
    ["Cloudflare failing", { bucket: () => answering(500, {}) }, /could not be checked: Cloudflare answered 500\./],
    ["Cloudflare out of reach", { bucket: () => { throw new Error("connection refused with " + FAKE_CLOUDFLARE_TOKEN); } }, /^Whether the R2 bucket acme-files exists could not be checked: Cloudflare could not be reached\. This script binds a bucket that is already there and never makes one\.$/],
    ["no token and no account", { extraEnv: NO_CLOUDFLARE }, /could not be checked: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are not both set\./],
    ["a wrangler.jsonc without the line the copy is made from", { config: () => WRANGLER_JSONC.replace('"main": "src/index.ts"', '"main": "src/elsewhere.ts"') }, /wrangler\.jsonc has no line that reads/],
  ];
  for (const [what, options, said] of refusals) {
    const dir = aFolder();
    const world = worldIn(dir, options);
    assert.equal(await openAcme(world, "--files", BUCKET), 2, what);
    assert.match(world.printed.join("\n"), said, what);
    assert.deepEqual(world.ran.filter(({ command }) => command === "npx"), [], what);
    assert.deepEqual(readdirSync(dir), [], `${what}: no keys, no register and no copy of wrangler.jsonc are written`);
    assert.ok(!world.printed.join("\n").includes(FAKE_CLOUDFLARE_TOKEN), what);
    neverMadeABucket(world);
  }
});

test("--files with a name no bucket can have, or with no name after it, is refused before anything is asked", async () => {
  for (const named of ["ab", "Acme-Files", "acme_files", "-acme", "acme-", "acme/files", 'acme" }], "x": [{ "y": "z', "a".repeat(64)]) {
    for (const more of [[], ["--dry-run"]]) {
      const dir = aFolder();
      const world = worldIn(dir);
      assert.equal(await openAcme(world, "--files", named, ...more), 2, named);
      assert.match(world.printed.join("\n"), /--files names an R2 bucket/, named);
      assert.deepEqual([world.ran, world.asked, readdirSync(dir)], [[], [], []], named);
    }
  }
  const dir = aFolder();
  const unnamed = worldIn(dir);
  assert.equal(await openAcme(unnamed, "--files"), 2);
  assert.match(unnamed.printed.join("\n"), /^--files needs a value after it\./);
  assert.deepEqual([unnamed.ran, unnamed.asked, readdirSync(dir)], [[], [], []]);
});

test("--dry-run with --files shows the question about the bucket, the copy of wrangler.jsonc and the deploy that reads it, and asks and writes nothing", async () => {
  const empty = join(aFolder(), "not-made-yet");
  const opening = worldIn(empty);
  assert.equal(await openAcme(opening, "--files", BUCKET, "--dry-run"), 0);
  assert.deepEqual([opening.ran, opening.asked], [[], []]);
  assert.ok(!existsSync(empty));
  const config = join(empty, "acme.wrangler.jsonc");
  const at = (line) => opening.printed.indexOf(line);
  const asks = `GET https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/r2/buckets/${BUCKET}   (authorization: Bearer <hidden>)   the bucket must be there already: none is made`;
  const writes = `write ${config} (mode 600): wrangler.jsonc with FILES bound to the bucket ${BUCKET}`;
  const deploys = `npx ${WRANGLER} deploy --config ${config} --name pony-acme --var "INN_NAME:Acme Inn" --var OPEN_DOOR:false --var ROOM_INVITES:true --var PINTS:true --var DM_DEFAULT:open`;
  assert.ok(at(asks) > 0 && at(writes) === at(asks) + 1 && at(deploys) === at(writes) + 1, opening.printed.join(" | "));

  const dir = aFolder();
  assert.equal(await openAcme(worldIn(dir), "--files", BUCKET), 0);
  const before = readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]);
  for (const words of [["pause", "acme"], ["resume", "acme"], ["upgrade", "acme"], ["upgrade", "--all"]]) {
    const world = worldIn(dir);
    assert.equal(await main([...words, "--dry-run"], world), 0, words.join(" "));
    assert.deepEqual([world.ran, world.asked], [[], []]);
    assert.ok(world.printed.includes(`GET ${bucketAddress(ACCOUNT, BUCKET)}   (authorization: Bearer <hidden>)   the bucket must be there already: none is made`), words.join(" "));
    assert.ok(world.printed.some((line) => line.startsWith(`npx ${WRANGLER} deploy --config ${CONFIG_PATH(dir)} --name pony-acme `)), words.join(" "));
  }
  assert.deepEqual(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]), before);
});
