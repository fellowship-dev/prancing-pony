import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, cpSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here = resolve(import.meta.dirname, "..");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
const push = (cwd, ...args) => spawnSync("git", ["push", "--quiet", "origin", ...args], { cwd, encoding: "utf8" });

function aRepositoryWithTheGuard(t) {
  const root = mkdtempSync(join(tmpdir(), "pony-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const upstream = join(root, "upstream.git"), seed = join(root, "seed");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", upstream);
  git(root, "init", "--quiet", "--initial-branch=main", seed);
  cpSync(join(here, ".githooks"), join(seed, ".githooks"), { recursive: true });
  git(seed, "add", ".");
  git(seed, "-c", "user.name=walk", "-c", "user.email=walk@example.invalid", "commit", "--quiet", "-m", "the guard");
  git(seed, "remote", "add", "origin", upstream);
  git(seed, "push", "--quiet", "origin", "main");
  return { root, upstream };
}

function aWorkersClone(root, upstream, name) {
  const clone = join(root, name);
  execFileSync(join(here, "bin", "worker-clone"), [clone, upstream], { stdio: "ignore" });
  writeFileSync(join(clone, name + ".txt"), "work\n");
  git(clone, "add", ".");
  git(clone, "-c", "user.name=walk", "-c", "user.email=walk@example.invalid", "commit", "--quiet", "-m", "work by " + name);
  return clone;
}

test("a worker's clone pushes its branch and is refused on main", (t) => {
  const { root, upstream } = aRepositoryWithTheGuard(t);
  const clone = aWorkersClone(root, upstream, "orc-1");
  const toMain = push(clone, "HEAD:main");
  assert.notEqual(toMain.status, 0, "a push to main from a worker's clone is refused");
  assert.match(toMain.stderr, /does not push to main/);
  assert.equal(git(upstream, "rev-list", "--count", "main").trim(), "1", "main did not move");
  assert.equal(push(clone, "HEAD:refs/heads/orc-1").status, 0, "the same clone pushes a branch");
});

test("a clone that lands work says so once and then pushes to main", (t) => {
  const { root, upstream } = aRepositoryWithTheGuard(t);
  const clone = aWorkersClone(root, upstream, "lander");
  git(clone, "config", "pony.landsOnMain", "true");
  assert.equal(push(clone, "HEAD:main").status, 0);
  assert.equal(git(upstream, "rev-list", "--count", "main").trim(), "2", "main moved by the lander's commit");
});

test("the guard is a courtesy: git's own flag steps round it", (t) => {
  const { root, upstream } = aRepositoryWithTheGuard(t);
  const clone = aWorkersClone(root, upstream, "orc-2");
  assert.equal(push(clone, "--no-verify", "HEAD:main").status, 0, "docs/workers.md says so, and says what does hold: a rule on the host");
});
