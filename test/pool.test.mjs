import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WRANGLER_VERSION_WITHOUT_A_LOCKFILE, bucketAddress, namespacesAddress } from "../bin/workspace.mjs";
import { main, objectAddress, objectsAddress } from "../bin/pool.mjs";

const HEAD = "1111111111111111111111111111111111111111";
const ACCOUNT = "made-up-account";
const CLOUDFLARE_TOKEN = "made-up-cloudflare-token";
const POOL_TOKEN = "made-up-pool-token";
const START = "https://prancingpony.chat/api/start";
const WRANGLER = "wrangler@" + WRANGLER_VERSION_WITHOUT_A_LOCKFILE;
const SLUG = "table-01010101";
const WORKER = "pony-" + SLUG;
const BUCKET = "pony-table-01010101-files";
const ADDRESS = `https://${WORKER}.example.workers.dev`;
const WRANGLER_JSONC = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const answering = (status, data) => ({ status, json: async () => data });

function poolWorld(dir, { pool = () => null, failing = () => false, files = [["a.png"], ["b.pdf"]] } = {}) {
  const pages = [...files.map((keys) => keys.map((key) => ({ key }))), []];
  const world = {
    ran: [],
    asked: [],
    printed: [],
    env: { PONY_WORKSPACES_DIR: dir, CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT, PONY_POOL_TOKEN: POOL_TOKEN },
    run: (command, args, { stdin } = {}) => {
      world.ran.push({ command, args, stdin });
      if (command === "git") return { status: 0, stdout: HEAD + "\n", stderr: "" };
      if (failing(args)) return { status: 1, stdout: "", stderr: "made to fail" };
      const named = args[args.indexOf("--name") + 1];
      return { status: 0, stdout: args[1] === "deploy" ? `Uploaded\n  https://${named}.example.workers.dev\n` : "", stderr: "" };
    },
    fetch: async (address, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : null;
      world.asked.push({ address, method: options.method || "GET", authorization: options.headers && options.headers.authorization, body });
      const made = pool(address, body);
      if (made) return made;
      if (address === START + "/pool/tables") return answering(201, { worker: body.worker, state: "ready", served: [] });
      if (address === ADDRESS + "/api/rooms") return answering(201, { name: body.name, topic: body.topic, visibility: body.visibility });
      if (address === ADDRESS + "/api/main-room") return answering(200, { main_room: body.room });
      if (address === START + "/pool/deleted") return answering(200, { worker: body.worker, state: "deleted" });
      if (address === objectsAddress(ACCOUNT, BUCKET)) return answering(200, { success: true, result: pages.shift() || [] });
      if (address.startsWith(objectAddress(ACCOUNT, BUCKET, ""))) return answering(200, { success: true });
      if (address === bucketAddress(ACCOUNT, BUCKET)) return answering(200, { success: true });
      if (address === namespacesAddress(ACCOUNT, 1)) return answering(200, { success: true, result: [{ id: "ns-1", script: WORKER }] });
      if (address.endsWith("/api/info")) return answering(200, { manifest: JSON.stringify({ inn: "inn_of_" + address.split("//")[1].split(".")[0] }) });
      return answering(404, {});
    },
    lockfile: () => { throw new Error("no lockfile"); },
    config: () => WRANGLER_JSONC,
    now: () => new Date("2026-12-12T15:00:00.000Z"),
    randomCalls: 0,
    randomBytes: (length) => Buffer.alloc(length, ++world.randomCalls),
    sleep: async () => {},
    print: (text) => world.printed.push(text),
    complain: (text) => world.printed.push(text),
    remove: (path) => rmSync(path, { force: true }),
  };
  return world;
}

const aFolder = () => mkdtempSync(join(tmpdir(), "pony-pool-"));
const wranglerRuns = (world) => world.ran.filter(({ command }) => command === "npx").map(({ args }) => args);
const registerIn = (dir) => JSON.parse(readFileSync(join(dir, "register.json"), "utf8"));
const keysIn = (dir) => JSON.parse(readFileSync(join(dir, SLUG + ".keys.json"), "utf8"));
const sweepAnswer = (toDelete = [{ worker: WORKER, slug: "acme", files: BUCKET }]) => (address) => (address === START + "/pool/sweep" ? answering(200, { dry_run: false, paused: ["bo"], to_delete: toDelete, freed: ["cy"], reclaimed: ["pony-table-0a0a0a0a"], faults: [] }) : null);

test("fill --dry-run says each step for each table, with no keeper's invitation, and runs, asks and writes nothing", async () => {
  const dir = aFolder();
  const world = poolWorld(dir);
  assert.equal(await main(["fill", "2", "--dry-run"], world), 0);
  assert.deepEqual(world.ran, []);
  assert.deepEqual(world.asked, []);
  assert.deepEqual(readdirSync(dir), []);
  const said = world.printed.join("\n");
  for (const slug of [SLUG, "table-02020202"]) {
    assert.ok(said.includes(`npx ${WRANGLER} r2 bucket create pony-${slug}-files`), said);
    assert.ok(said.includes(`npx ${WRANGLER} deploy --config ${join(dir, slug + ".wrangler.jsonc")} --name pony-${slug}`), said);
    assert.ok(said.includes(`pony-${slug}: its address, inn id, files bucket and owner token <hidden>`), said);
  }
  assert.ok(!said.includes("/api/invites"), said);
});

test("fill makes the table's files bucket, opens it through the workspace script with no keeper's invitation, and hands its owner token to the pool", async () => {
  const dir = aFolder();
  const world = poolWorld(dir);
  assert.equal(await main(["fill", "1"], world), 0);
  assert.deepEqual(wranglerRuns(world), [
    [WRANGLER, "r2", "bucket", "create", BUCKET],
    [WRANGLER, "deploy", "--config", join(dir, SLUG + ".wrangler.jsonc"), "--name", WORKER, "--var", "INN_NAME:The Prancing Pony", "--var", "OPEN_DOOR:false", "--var", "ROOM_INVITES:true", "--var", "PINTS:true", "--var", "DM_DEFAULT:open"],
    [WRANGLER, "secret", "put", "INN_KEY", "--name", WORKER],
    [WRANGLER, "secret", "put", "OWNER_TOKEN", "--name", WORKER],
  ]);
  assert.ok(readFileSync(join(dir, SLUG + ".wrangler.jsonc"), "utf8").includes(`"bucket_name": "${BUCKET}"`));
  assert.ok(!readFileSync(join(dir, SLUG + ".wrangler.jsonc"), "utf8").includes("\"ai\""));
  assert.ok(!world.asked.some(({ address }) => address.endsWith("/api/invites")));
  const handed = world.asked.find(({ address }) => address === START + "/pool/tables");
  assert.equal(handed.authorization, "Bearer " + POOL_TOKEN);
  assert.deepEqual(handed.body, { worker: WORKER, address: ADDRESS, inn: "inn_of_" + WORKER, owner_token: keysIn(dir).OWNER_TOKEN, files: BUCKET });
  const [entry] = registerIn(dir);
  assert.deepEqual([entry.slug, entry.plan, entry.state, entry.files, entry.name], [SLUG, "pool", "ready", BUCKET, "The Prancing Pony"]);
  const said = world.printed.join("\n");
  for (const secret of [keysIn(dir).OWNER_TOKEN, keysIn(dir).INN_KEY, POOL_TOKEN, CLOUDFLARE_TOKEN]) assert.ok(!said.includes(secret), "a secret was printed");
  assert.ok(said.includes(`${SLUG} is ready in the pool`), said);
});

const FIRST_ROOMS = [
  [ADDRESS + "/api/rooms", { name: "lobby", topic: "Where everyone comes in.", visibility: "public" }],
  [ADDRESS + "/api/rooms", { name: "taproom", topic: "Anything goes.", visibility: "public" }],
  [ADDRESS + "/api/rooms", { name: "workbench", topic: "Where jobs are pinned up and talked through.", visibility: "public" }],
  [ADDRESS + "/api/main-room", { room: "lobby" }],
];
const theInnAsked = (world) => world.asked.filter(({ address }) => address.startsWith(ADDRESS + "/api/") && !address.endsWith("/api/info"));

test("fill opens lobby, taproom and workbench as the owner, makes lobby the main room, and only then hands the table to the pool", async () => {
  const dir = aFolder();
  const world = poolWorld(dir);
  assert.equal(await main(["fill", "1"], world), 0);
  const asked = theInnAsked(world);
  assert.deepEqual(asked.map(({ address, body }) => [address, body]), FIRST_ROOMS);
  for (const { method, authorization } of asked) assert.deepEqual([method, authorization], ["POST", "Bearer " + keysIn(dir).OWNER_TOKEN]);
  const handedAt = world.asked.findIndex(({ address }) => address === START + "/pool/tables");
  assert.ok(handedAt > world.asked.indexOf(asked.at(-1)), "the table was handed over before its rooms were open");
  assert.ok(!world.printed.join("\n").includes(keysIn(dir).OWNER_TOKEN), "a secret was printed");
});

test("a room that already exists does not stop a fill, and a room the inn refuses keeps the table from the pool until fill 0", async () => {
  const dir = aFolder();
  const exists = (address) => (address === ADDRESS + "/api/rooms" ? answering(409, { error: "that room already exists" }) : null);
  const world = poolWorld(dir, { pool: exists });
  assert.equal(await main(["fill", "1"], world), 0);
  assert.deepEqual(theInnAsked(world).map(({ address, body }) => [address, body]), FIRST_ROOMS);
  assert.equal(registerIn(dir)[0].state, "ready");

  const other = aFolder();
  const refusing = poolWorld(other, { pool: (address) => (address === ADDRESS + "/api/main-room" ? answering(500, { error: "made to fail" }) : null) });
  assert.equal(await main(["fill", "1"], refusing), 1);
  assert.ok(!refusing.asked.some(({ address }) => address === START + "/pool/tables"));
  assert.equal(registerIn(other)[0].state, "open");
  assert.match(refusing.printed.join("\n"), /pool fill 0/);
  const again = poolWorld(other);
  assert.equal(await main(["fill", "0"], again), 0);
  assert.deepEqual(theInnAsked(again).map(({ address, body }) => [address, body]), FIRST_ROOMS);
  assert.equal(registerIn(other)[0].state, "ready");
});

test("a table the pool did not take stays open in the register, and fill 0 hands it over", async () => {
  const dir = aFolder();
  const refusing = poolWorld(dir, { pool: (address) => (address === START + "/pool/tables" ? answering(500, { error: "made to fail" }) : null) });
  assert.equal(await main(["fill", "1"], refusing), 1);
  assert.equal(registerIn(dir)[0].state, "open");
  assert.match(refusing.printed.join("\n"), /pool fill 0/);
  const world = poolWorld(dir);
  assert.equal(await main(["fill", "0"], world), 0);
  assert.deepEqual(wranglerRuns(world), []);
  assert.equal(registerIn(dir)[0].state, "ready");
});

test("fill refuses a count it cannot read, and the pool's token missing, before anything runs", async () => {
  const dir = aFolder();
  for (const argv of [["fill"], ["fill", "two"], ["fill", "21"], ["fill", "-1"]]) {
    const world = poolWorld(dir);
    assert.equal(await main(argv, world), 2, argv.join(" "));
    assert.deepEqual(world.ran, []);
  }
  const tokenless = poolWorld(dir);
  delete tokenless.env.PONY_POOL_TOKEN;
  assert.equal(await main(["fill", "1"], tokenless), 2);
  assert.match(tokenless.printed.join("\n"), /PONY_POOL_TOKEN/);
});

test("sweep says what was paused and freed, then deletes a trial due on day 30: its Worker, its emptied files bucket, its keys, then tells the pool", async () => {
  const dir = aFolder();
  assert.equal(await main(["fill", "1"], poolWorld(dir)), 0);
  const world = poolWorld(dir, { pool: sweepAnswer() });
  assert.equal(await main(["sweep"], world), 0);
  assert.deepEqual(wranglerRuns(world), [[WRANGLER, "delete", "--name", WORKER], [WRANGLER, "r2", "bucket", "delete", BUCKET]]);
  const deletedFiles = world.asked.filter(({ method }) => method === "DELETE").map(({ address }) => address);
  assert.deepEqual(deletedFiles, [objectAddress(ACCOUNT, BUCKET, "a.png"), objectAddress(ACCOUNT, BUCKET, "b.pdf")]);
  assert.equal(existsSync(join(dir, SLUG + ".keys.json")), false);
  assert.equal(registerIn(dir)[0].state, "deleted");
  const told = world.asked.at(-1);
  assert.deepEqual([told.address, told.authorization, told.body], [START + "/pool/deleted", "Bearer " + POOL_TOKEN, { worker: WORKER }]);
  const said = world.printed.join("\n");
  assert.ok(said.includes("bo paused") && said.includes("cy freed") && said.includes("pony-table-0a0a0a0a taken back") && said.includes(`deleted acme (${WORKER})`), said);
});

test("sweep --dry-run asks the pool what is due and deletes nothing", async () => {
  const dir = aFolder();
  assert.equal(await main(["fill", "1"], poolWorld(dir)), 0);
  const world = poolWorld(dir, { pool: sweepAnswer() });
  assert.equal(await main(["sweep", "--dry-run"], world), 0);
  assert.deepEqual(world.ran, []);
  assert.deepEqual(world.asked.map(({ address, body }) => [address, body]), [[START + "/pool/sweep", { dry_run: true }]]);
  assert.ok(existsSync(join(dir, SLUG + ".keys.json")));
  assert.equal(registerIn(dir)[0].state, "ready");
  assert.ok(world.printed.join("\n").includes(`npx ${WRANGLER} delete --name ${WORKER}`));
});

test("sweep deletes nothing of a workspace opened by hand, or of one the register does not hold, even when the pool names it", async () => {
  const dir = aFolder();
  assert.equal(await main(["fill", "1"], poolWorld(dir)), 0);
  writeFileSync(join(dir, "register.json"), JSON.stringify(registerIn(dir).map((entry) => ({ ...entry, plan: "team" }))));
  for (const named of [WORKER, "pony-lexgo"]) {
    for (const argv of [["sweep"], ["sweep", "--dry-run"]]) {
      const world = poolWorld(dir, { pool: sweepAnswer([{ worker: named, slug: "acme", files: BUCKET }]) });
      assert.equal(await main(argv, world), 1, named + " " + argv.join(" "));
      assert.deepEqual(world.ran.filter(({ command }) => command === "npx"), []);
      assert.deepEqual(world.asked.map(({ address }) => address), [START + "/pool/sweep"]);
      assert.match(world.printed.join("\n"), new RegExp(named + " is not a pool workspace"));
    }
  }
  assert.ok(existsSync(join(dir, SLUG + ".keys.json")));
  assert.deepEqual(registerIn(dir).map(({ plan, state }) => [plan, state]), [["team", "ready"]]);
});

test("sweep deletes what the register holds, never what the claim Worker names beside it; one trial refused does not stop the next, and the sweep ends with 1", async () => {
  const dir = aFolder();
  assert.equal(await main(["fill", "1"], poolWorld(dir)), 0);
  const other = { ...registerIn(dir)[0], slug: "table-0b0b0b0b", worker: "pony-table-0b0b0b0b", files: "pony-table-0b0b0b0b-files" };
  writeFileSync(join(dir, "register.json"), JSON.stringify([...registerIn(dir), other]));
  writeFileSync(join(dir, other.slug + ".keys.json"), readFileSync(join(dir, SLUG + ".keys.json")));
  const world = poolWorld(dir, { pool: sweepAnswer([{ worker: other.worker, slug: "bo", files: BUCKET }, { worker: WORKER, slug: "acme", files: BUCKET }]) });
  assert.equal(await main(["sweep"], world), 1);
  assert.deepEqual(wranglerRuns(world), [[WRANGLER, "delete", "--name", WORKER], [WRANGLER, "r2", "bucket", "delete", BUCKET]]);
  assert.match(world.printed.join("\n"), new RegExp(other.worker + ": the claim Worker names .* Nothing of it was deleted"));
  assert.deepEqual(Object.fromEntries(registerIn(dir).map(({ slug, state }) => [slug, state])), { [SLUG]: "deleted", [other.slug]: "ready" });
  assert.ok(existsSync(join(dir, other.slug + ".keys.json")));
});

test("sweep deletes nothing when a files bucket is to be emptied and Cloudflare's token or account is not set", async () => {
  const dir = aFolder();
  assert.equal(await main(["fill", "1"], poolWorld(dir)), 0);
  for (const missing of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) {
    const world = poolWorld(dir, { pool: sweepAnswer() });
    delete world.env[missing];
    assert.equal(await main(["sweep"], world), 1, missing);
    assert.deepEqual(wranglerRuns(world), []);
    assert.match(world.printed.join("\n"), /Nothing was deleted/);
  }
  assert.equal(registerIn(dir)[0].state, "ready");
});

test("keep asks the claim Worker to keep the trial at an address, and says so; with no address it runs nothing", async () => {
  const dir = aFolder();
  const world = poolWorld(dir, { pool: (address, body) => (address === START + "/pool/keep" ? answering(200, { slug: body.slug, worker: WORKER, kept: true, resumed: true }) : null) });
  assert.equal(await main(["keep", "acme"], world), 0);
  assert.deepEqual(world.asked.map(({ address, method, authorization, body }) => [address, method, authorization, body]), [[START + "/pool/keep", "POST", "Bearer " + POOL_TOKEN, { slug: "acme" }]]);
  assert.match(world.printed.join("\n"), /acme \(pony-table-01010101\) is kept: the sweep leaves it alone, and it can talk again/);
  const unknown = poolWorld(dir, { pool: (address) => (address === START + "/pool/keep" ? answering(404, { error: "no trial is open or paused at nobody" }) : null) });
  assert.equal(await main(["keep", "nobody"], unknown), 1);
  assert.match(unknown.printed.join("\n"), /no trial is open or paused at nobody/);
  const bare = poolWorld(dir);
  assert.equal(await main(["keep"], bare), 2);
  assert.deepEqual(bare.asked, []);

  const letGo = poolWorld(dir, { pool: (address, body) => (address === START + "/pool/unkeep" ? answering(200, { slug: body.slug, kept: false }) : null) });
  assert.equal(await main(["unkeep", "acme"], letGo), 0);
  assert.deepEqual(letGo.asked.map(({ address, method, authorization, body }) => [address, method, authorization, body]), [[START + "/pool/unkeep", "POST", "Bearer " + POOL_TOKEN, { slug: "acme" }]]);
  assert.match(letGo.printed.join("\n"), /acme is a trial again/);
  assert.equal(await main(["unkeep"], poolWorld(dir)), 2);
});

test("status ends with LOW and leaves with 1 when fewer than three tables are ready or anyone waits, and with 0 and no such line otherwise", async () => {
  const dir = aFolder();
  const statusOf = (answer) => poolWorld(dir, { pool: (address) => (address === START + "/pool" ? answering(200, { tables: [], ...answer }) : null) });
  for (const [answer, last] of [[{ ready: 1, few: true, queued: 2 }, "LOW: 1 ready, 2 queued"], [{ ready: 0, few: true, queued: 0 }, "LOW: 0 ready, 0 queued"], [{ ready: 5, few: false, queued: 1 }, "LOW: 5 ready, 1 queued"]]) {
    const world = statusOf(answer);
    assert.equal(await main(["status"], world), 1, last);
    assert.equal(world.printed.at(-1), last);
  }
  const well = statusOf({ ready: 3, few: false, queued: 0 });
  assert.equal(await main(["status"], well), 0);
  assert.ok(!well.printed.join("\n").includes("LOW"), well.printed.join("\n"));
});

test("fill and sweep say which waiting requests were not served, and a sweep that left one unserved ends with 1", async () => {
  const dir = aFolder();
  const notServed = ["acme: An inn can't take that name. Try another."];
  const filling = poolWorld(dir, { pool: (address, body) => (address === START + "/pool/tables" ? answering(201, { worker: body.worker, state: "ready", served: [], not_served: notServed }) : null) });
  assert.equal(await main(["fill", "1"], filling), 0);
  assert.ok(filling.printed.join("\n").includes("waiting and not served, " + notServed[0]), filling.printed.join("\n"));
  const sweeping = poolWorld(dir, { pool: (address) => (address === START + "/pool/sweep" ? answering(200, { dry_run: false, paused: [], to_delete: [], freed: [], reclaimed: [], faults: [], served: ["bo-inn"], not_served: notServed }) : null) });
  assert.equal(await main(["sweep"], sweeping), 1);
  const said = sweeping.printed.join("\n");
  assert.ok(said.includes("bo-inn opened for someone waiting") && said.includes("waiting and not served, " + notServed[0]), said);
});

test("a deletion that stops part way goes on from where it stopped on the next sweep", async () => {
  const dir = aFolder();
  assert.equal(await main(["fill", "1"], poolWorld(dir)), 0);
  const stuck = poolWorld(dir, { pool: sweepAnswer(), failing: (args) => args[1] === "r2" && args[3] === "delete" });
  assert.equal(await main(["sweep"], stuck), 1);
  assert.equal(registerIn(dir)[0].state, "deleting after worker");
  assert.ok(existsSync(join(dir, SLUG + ".keys.json")));
  assert.ok(!stuck.asked.some(({ address }) => address === START + "/pool/deleted"));

  const world = poolWorld(dir, { pool: sweepAnswer(), files: [] });
  assert.equal(await main(["sweep"], world), 0);
  assert.deepEqual(wranglerRuns(world), [[WRANGLER, "r2", "bucket", "delete", BUCKET]]);
  assert.equal(registerIn(dir)[0].state, "deleted");
});

test("upgrade --all leaves a deleted table alone", async () => {
  const dir = aFolder();
  assert.equal(await main(["fill", "1"], poolWorld(dir)), 0);
  assert.equal(await main(["sweep"], poolWorld(dir, { pool: sweepAnswer() })), 0);
  const { main: workspace } = await import("../bin/workspace.mjs");
  const world = poolWorld(dir);
  assert.equal(await workspace(["upgrade", "--all"], world), 0);
  assert.deepEqual(wranglerRuns(world), []);
});
