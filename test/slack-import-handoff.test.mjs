import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../bin/slack-import.mjs";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

const EXPORT = fileURLToPath(new URL("./slack-export", import.meta.url));
const GUIDE = fileURLToPath(new URL("../openwiki/handbook/slack.md", import.meta.url));
const INN = "https://pony.test";

function anInn(settings = { IMPORT: "true" }) {
  const env = makeEnv(settings);
  const said = [];
  const world = (more = {}) => ({
    env: { PONY_OWNER_TOKEN: OWNER, ...more },
    fetch: (address, options) => worker.fetch(new Request(address, { ...options, headers: { ...options.headers, "cf-connecting-ip": "203.0.113.7" } }), env),
    print: (text) => said.push(text),
    complain: (text) => said.push("! " + text),
  });
  return { said, world, call: serverOn(env) };
}

test("--help prints the usage and succeeds", async () => {
  const { said, world } = anInn();
  assert.equal(await main(["--help"], world()), 0);
  assert.match(said.join("\n"), /^usage: /);
  assert.match(said.join("\n"), /--token-file/);
  assert.match(said.join("\n"), /--allow-skips/);
});

test("the guide's sample dry run is what the script prints for the repository's own export", async () => {
  const { said, world } = anInn();
  assert.equal(await main([EXPORT, "--dry-run"], world({ PONY_OWNER_TOKEN: "" })), 0);
  const guide = readFileSync(GUIDE, "utf8");
  const sample = guide.slice(guide.indexOf("## 3. Dry run")).match(/\n```\n(Dry run[\s\S]*?)\n```/)[1];
  assert.equal(said.join("\n"), sample);
  assert.match(sample, /#random: 1 line$/m, "one line is a line, not lines");
});

test("a room with no lines in range is not opened", async () => {
  const { said, world, call } = anInn();
  assert.equal(await main([EXPORT, INN, "--since", "2024-03-03"], world()), 0, said.join("\n"));
  assert.deepEqual((await call("GET", "/api/rooms?closed=1&archived=1", OWNER)).data.rooms.map((room) => room.name), ["dev-ops"]);
  assert.ok(!said.join("\n").includes("#general"), said.join("\n"));
});

test("the printed invitation command works when the token came from a file", async () => {
  const { said, world, call } = anInn();
  const folder = mkdtempSync(join(tmpdir(), "slack-token-"));
  const file = join(folder, "owner's token");
  writeFileSync(file, OWNER + "\n");
  assert.equal(await main([EXPORT, INN, "--token-file", file], world({ PONY_OWNER_TOKEN: "" })), 0, said.join("\n"));
  const told = said.join("\n");
  assert.ok(!told.includes(OWNER), "the token is never printed");
  const command = told.match(/ {2}ana \(Ana Ruiz\): (curl .*)$/m)[1];
  assert.ok(!command.includes("$PONY_OWNER_TOKEN"), command);
  const reads = command.match(/authorization: Bearer \$\(cat '((?:[^']|'\\'')*)'\)/);
  assert.ok(reads, command);
  assert.equal(reads[1].replaceAll("'\\''", "'"), file, "the command reads the token from the same file");
  const body = JSON.parse(command.match(/-d '(.*)'$/)[1]);
  assert.equal((await call("POST", "/api/invites", readFileSync(reads[1].replaceAll("'\\''", "'"), "utf8").trim(), body)).status, 201);

  said.length = 0;
  assert.equal(await main([EXPORT, INN], world()), 0);
  assert.match(said.join("\n"), /authorization: Bearer \$PONY_OWNER_TOKEN"/, "from the environment, the command names the variable");
});

test("one line brought in is counted as one line", async () => {
  const { said, world } = anInn();
  assert.equal(await main([EXPORT, INN, "--only", "random"], world()), 0, said.join("\n"));
  assert.match(said.join("\n"), /^#random: 1 line brought in$/m);
  assert.match(said.join("\n"), /^1 line brought in\.$/m);
});
