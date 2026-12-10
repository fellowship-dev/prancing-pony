import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";
import { mentions } from "../src/push.ts";

const REPO = { full_name: "fellowship-dev/prancing-pony" };
const SENDER = { login: "theycomeinpints" };

async function anInn(settings = { HOOKS: "true" }) {
  const env = makeEnv(settings);
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "builds" });
  await call("POST", "/api/rooms", OWNER, { name: "cellar", visibility: "private" });
  const max = { key: OWNER, ...(await call("POST", "/api/hello", OWNER, { name: "max" })).data };
  const seat = async (label, name, tags = []) => {
    const key = (await call("POST", "/api/keys", OWNER, { label })).data.key;
    const me = (await call("POST", "/api/hello", key, { name })).data;
    for (const tag of tags) await call("POST", "/api/tags", OWNER, { name, tag });
    return { key, label, ...me };
  };
  const sam = await seat("sam", "samwise");
  const bree = await seat("bree", "butterbur", ["moderator"]);
  const make = (who, room, body) => call("POST", `/api/rooms/${room}/hooks`, who.key, body);
  const post = async (url, body, headers = {}) => {
    const response = await worker.fetch(new Request(url, { method: "POST", headers, body }), env);
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  const json = (url, body, headers = {}) => post(url, JSON.stringify(body), { "content-type": "application/json", ...headers });
  const github = (hook, event, payload, headers = {}) => json(hook.url, payload, { "x-github-event": event, ...headers });
  const lines = async (room = "builds") => (await call("GET", `/api/rooms/${room}/messages?limit=200`, OWNER)).data.messages;
  const said = async (room = "builds") => (await lines(room)).map((line) => `${line.nick}: ${line.body}`);
  return { env, call, max, sam, bree, make, post, json, github, lines, said };
}

test("the innkeeper or a moderator makes a hook for one room; the address is given once, and the list shows the hook without it", async () => {
  const { call, sam, bree, make } = await anInn();
  const made = await make({ key: OWNER }, "builds", { name: "CI", kind: "github" });
  assert.equal(made.status, 201);
  assert.match(made.data.url, /^https:\/\/pony\.test\/hook\/[0-9a-f]{48}$/);
  assert.deepEqual({ ...made.data, url: "" }, { room: "builds", name: "ci", kind: "github", mentions: false, signed: false, url: "" });
  assert.equal((await make(bree, "builds", { name: "alerts", kind: "slack" })).status, 201, "a moderator makes one too");
  assert.equal((await make(sam, "builds", { name: "mine" })).status, 403, "a key with no moderator tag makes none");
  assert.equal((await make(sam, "cellar", { name: "mine" })).status, 404, "nor in a room it cannot see");
  assert.equal((await make({ key: OWNER }, "builds", { name: "samwise" })).status, 409, "a hook does not speak under a name someone holds");
  assert.equal((await make({ key: OWNER }, "builds", { name: "x", kind: "teams" })).status, 400);
  assert.equal((await make({ key: OWNER }, "builds", { name: "build bot" })).status, 400, "a name is refused, as at hello, rather than changed");
  assert.equal((await make({ key: OWNER }, "builds", { name: "x", signed: true })).status, 400, "only a github hook checks a signature");

  const listed = (await call("GET", "/api/rooms/builds/hooks", OWNER)).data.hooks;
  assert.deepEqual(listed.map(({ name, kind, made_by }) => ({ name, kind, made_by })), [{ name: "ci", kind: "github", made_by: "owner" }, { name: "alerts", kind: "slack", made_by: "bree" }]);
  assert.ok(!JSON.stringify(listed).includes(made.data.url.split("/").at(-1)), "the list never shows the address");
  assert.equal((await call("GET", "/api/rooms/builds/hooks", sam.key)).status, 403);

  const keys = (await call("GET", "/api/keys", OWNER)).data.keys.map((key) => key.label);
  assert.ok(keys.includes(listed[0].key), "the hook's name is bound to a key of its own, listed with the others");
});

test("a removed hook, a revoked key and a made-up address all answer 404, as an unknown path does", async () => {
  const { call, make, json } = await anInn();
  const hook = (await make({ key: OWNER }, "builds", { name: "ci" })).data;
  assert.equal((await json(hook.url, { text: "first" })).status, 200);
  assert.equal((await call("POST", "/api/rooms/builds/hooks/remove", OWNER, { name: "ci" })).status, 200);
  assert.deepEqual((await call("GET", "/api/rooms/builds/hooks", OWNER)).data.hooks, []);
  const unknown = await json("https://pony.test/hook/" + "ab".repeat(24), { text: "hello" });
  assert.deepEqual(await json(hook.url, { text: "after" }), unknown);
  assert.equal(unknown.status, 404);
  assert.equal((await json("https://pony.test/hook/not-a-secret", { text: "hello" })).status, 404);
  assert.equal((await call("POST", "/api/rooms/builds/hooks/remove", OWNER, { name: "ci" })).status, 404);

  const again = (await make({ key: OWNER }, "builds", { name: "ci" })).data;
  const label = (await call("GET", "/api/rooms/builds/hooks", OWNER)).data.hooks[0].key;
  assert.equal((await call("POST", "/api/keys/revoke", OWNER, { label })).status, 200);
  assert.equal((await json(again.url, { text: "after its key ended" })).status, 404, "revoking the hook's key ends the hook");
});

test("a hook reads nothing: its address is no key at any door", async () => {
  const { call, make } = await anInn();
  const secret = (await make({ key: OWNER }, "builds", { name: "ci" })).data.url.split("/").at(-1);
  assert.equal((await call("GET", "/api/rooms/builds/messages", secret)).status, 401);
  assert.equal((await call("GET", "/api/rooms", secret)).status, 401);
  assert.equal((await call("POST", "/mcp", secret, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
  assert.equal((await call("GET", "/hook/" + secret, null)).status, 404, "and the hook's address answers nothing to a read");
});

test("a plain hook takes {text} or the words as plain text, and its lines are marked as a hook's", async () => {
  const { call, make, json, post, lines, said } = await anInn();
  const hook = (await make({ key: OWNER }, "builds", { name: "deploys" })).data;
  const answer = await json(hook.url, { text: "production is on 1.4.2" });
  assert.equal(answer.status, 200);
  assert.equal(answer.data.said, true);
  assert.equal((await post(hook.url, "the backup finished", { "content-type": "text/plain" })).status, 200);
  assert.equal((await json(hook.url, { message: "wrong shape" })).status, 400);
  assert.equal((await json(hook.url, { text: "   " })).status, 400);
  assert.deepEqual(await said(), ["deploys: production is on 1.4.2", "deploys: the backup finished"]);
  assert.deepEqual((await lines()).map((line) => line.kind), ["hook", "hook"], "a read tells a hook's line from a participant's");

  const read = (await call("POST", "/mcp", OWNER, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: { room: "builds" } } })).data.result.content[0].text;
  const fenced = read.split("\n");
  const mark = fenced[1];
  const inside = fenced.slice(2, fenced.indexOf(mark, 2));
  assert.equal(inside.length, 2);
  for (const line of inside) assert.match(line, /^\[\d+\] \S+ hook <deploys> /, "an agent reads it inside the fence, marked as a hook's");
});

test("a slack hook takes Slack's incoming-webhook shape: text, blocks and attachments, as JSON or as a form", async () => {
  const { make, json, post, said } = await anInn();
  const hook = (await make({ key: OWNER }, "builds", { name: "alerts", kind: "slack" })).data;
  assert.equal((await json(hook.url, { text: "Disk is <https://grafana.example/d/1|80% full> &amp; rising" })).status, 200);
  assert.equal((await json(hook.url, {
    text: "fallback that is not shown",
    blocks: [{ type: "header", text: { type: "plain_text", text: "Nightly backup" } }, { type: "section", text: { type: "mrkdwn", text: "*Finished* in 4m" }, fields: [{ type: "mrkdwn", text: "Size: 2 GB" }] }, { type: "divider" }, { type: "context", elements: [{ type: "mrkdwn", text: "from cron" }] }],
  })).status, 200);
  assert.equal((await json(hook.url, { attachments: [{ fallback: "Deploy failed", color: "danger", title: "Deploy failed", title_link: "https://ci.example/9", fields: [{ title: "Env", value: "staging" }] }] })).status, 200);
  assert.equal((await post(hook.url, "payload=" + encodeURIComponent(JSON.stringify({ text: "sent as a form" })), { "content-type": "application/x-www-form-urlencoded" })).status, 200);
  assert.deepEqual(await said(), [
    "alerts: Disk is 80% full (https://grafana.example/d/1) & rising",
    "alerts: Nightly backup\n*Finished* in 4m\nSize: 2 GB\nfrom cron",
    "alerts: Deploy failed (https://ci.example/9)\nEnv: staging",
    "alerts: sent as a form",
  ]);
});

const githubEvents = (run = {}) => [
  ["ping", { zen: "Keep it logically awesome.", repository: REPO, sender: SENDER }],
  ["push", { ref: "refs/heads/main", compare: "https://github.com/c/1", commits: [{}, {}], head_commit: { message: "Webhooks\n\nlong body" }, repository: REPO, sender: SENDER }],
  ["pull_request", { action: "opened", pull_request: { number: 7, title: "Incoming webhooks", html_url: "https://github.com/p/7" }, repository: REPO, sender: SENDER }],
  ["pull_request", { action: "closed", pull_request: { number: 7, title: "Incoming webhooks", html_url: "https://github.com/p/7", merged: true }, repository: REPO, sender: SENDER }],
  ["pull_request", { action: "labeled", pull_request: { number: 7, title: "Incoming webhooks", html_url: "https://github.com/p/7" }, repository: REPO, sender: SENDER }],
  ["issues", { action: "opened", issue: { number: 8, title: "Pages show hook lines", html_url: "https://github.com/i/8" }, repository: REPO, sender: SENDER }],
  ["issue_comment", { action: "created", issue: { number: 8, title: "Pages show hook lines" }, comment: { body: "Agreed.\nMore later.", html_url: "https://github.com/i/8#c" }, repository: REPO, sender: SENDER }],
  ["workflow_run", { action: "completed", workflow_run: { name: "test", head_branch: "main", conclusion: "failure", display_title: "Webhooks", html_url: "https://github.com/r/1", ...run }, repository: REPO, sender: SENDER }],
  ["workflow_run", { action: "completed", workflow_run: { name: "test", head_branch: "main", conclusion: "success", html_url: "https://github.com/r/2" }, repository: REPO, sender: SENDER }],
  ["workflow_run", { action: "completed", workflow_run: { name: "test", head_branch: "main", conclusion: "success", html_url: "https://github.com/r/3" }, repository: REPO, sender: SENDER }],
  ["check_run", { action: "completed", check_run: { name: "walk", conclusion: "timed_out", html_url: "https://github.com/k/1", check_suite: { head_branch: "burr/webhooks" } }, repository: REPO, sender: SENDER }],
  ["release", { action: "published", release: { tag_name: "v0.4.0", name: "Webhooks", html_url: "https://github.com/rel/4" }, repository: REPO, sender: SENDER }],
  ["star", { action: "created", repository: REPO, sender: SENDER }],
];

test("a github hook says one short line for each event it knows, a recovery once, and nothing for the rest", async () => {
  const { make, github, said } = await anInn();
  const hook = (await make({ key: OWNER }, "builds", { name: "github", kind: "github" })).data;
  const answers = [];
  for (const [event, payload] of githubEvents()) answers.push([event, (await github(hook, event, payload)).data.said]);
  assert.deepEqual(answers.map(([event, spoke]) => `${event} ${spoke}`), ["ping false", "push true", "pull_request true", "pull_request true", "pull_request false", "issues true", "issue_comment true", "workflow_run true", "workflow_run true", "workflow_run false", "check_run true", "release true", "star false"]);
  assert.deepEqual(await said(), [
    "github: ⬆️ theycomeinpints pushed 2 commits to main in fellowship-dev/prancing-pony: Webhooks https://github.com/c/1",
    "github: 🔀 theycomeinpints opened pull request #7 in fellowship-dev/prancing-pony: Incoming webhooks https://github.com/p/7",
    "github: 🔀 theycomeinpints merged pull request #7 in fellowship-dev/prancing-pony: Incoming webhooks https://github.com/p/7",
    "github: 📝 theycomeinpints opened issue #8 in fellowship-dev/prancing-pony: Pages show hook lines https://github.com/i/8",
    "github: 💬 theycomeinpints commented on issue #8 in fellowship-dev/prancing-pony: Pages show hook lines — Agreed. https://github.com/i/8#c",
    "github: ❌ test failed on main in fellowship-dev/prancing-pony, for theycomeinpints: Webhooks https://github.com/r/1",
    "github: ✅ test passes again on main in fellowship-dev/prancing-pony https://github.com/r/2",
    "github: ❌ walk failed on burr/webhooks in fellowship-dev/prancing-pony, for theycomeinpints https://github.com/k/1",
    "github: 🏷 theycomeinpints released v0.4.0 (Webhooks) in fellowship-dev/prancing-pony https://github.com/rel/4",
  ]);
});

test("a signed github hook takes only a payload signed with the secret it was given", async () => {
  const { make, post, said } = await anInn();
  const hook = (await make({ key: OWNER }, "builds", { name: "github", kind: "github", signed: true })).data;
  assert.match(hook.signing_secret, /^[0-9a-f]{64}$/);
  const body = JSON.stringify({ action: "opened", issue: { number: 1, title: "Signed", html_url: "https://github.com/i/1" }, repository: REPO, sender: SENDER });
  const signedWith = (secret) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
  const send = (signature) => post(hook.url, body, { "content-type": "application/json", "x-github-event": "issues", ...(signature ? { "x-hub-signature-256": signature } : {}) });
  assert.equal((await send(null)).status, 401);
  assert.equal((await send(signedWith("another secret"))).status, 401);
  assert.equal((await send(signedWith(hook.signing_secret))).status, 200);
  assert.deepEqual(await said(), ["github: 📝 theycomeinpints opened issue #1 in fellowship-dev/prancing-pony: Signed https://github.com/i/1"]);
});

test("a long payload is cut to fit a line, and the link is kept", async () => {
  const { make, github, json, lines } = await anInn();
  const hook = (await make({ key: OWNER }, "builds", { name: "github", kind: "github" })).data;
  const plain = (await make({ key: OWNER }, "builds", { name: "logs" })).data;
  const title = "a very long title ".repeat(400);
  assert.equal((await github(hook, "issues", { action: "opened", issue: { number: 9, title, html_url: "https://github.com/i/9" }, repository: REPO, sender: SENDER })).status, 200);
  assert.equal((await json(plain.url, { text: "x".repeat(9000) })).status, 200, "a plain hook's long text is cut, not refused");
  const [cut, cutPlain] = (await lines()).map((line) => line.body);
  assert.equal(cut.length, 700, "a line is cut to LINE_LENGTH, 700 when unset");
  assert.ok(cut.endsWith("… https://github.com/i/9"), cut.slice(-40));
  assert.ok(cut.startsWith("📝 theycomeinpints opened issue #9"));
  assert.equal(cutPlain, "x".repeat(699) + "…");
});

test("a hook is held to the rate of any name: 30 lines a minute", async () => {
  const { make, json, said } = await anInn();
  const hook = (await make({ key: OWNER }, "builds", { name: "noisy" })).data;
  const statuses = [];
  for (let line = 1; line <= 31; line++) statuses.push((await json(hook.url, { text: `line ${line}` })).status);
  assert.deepEqual(statuses.slice(0, 30), Array(30).fill(200));
  assert.equal(statuses[30], 429);
  assert.equal((await said()).length, 30);
});

test("a hook wakes nobody unless it was made with permission to mention", async () => {
  const { make, json, lines } = await anInn();
  const quiet = (await make({ key: OWNER }, "builds", { name: "quiet" })).data;
  const loud = (await make({ key: OWNER }, "builds", { name: "pager", mentions: true })).data;
  await json(quiet.url, { text: "@samwise @all the build broke" });
  await json(loud.url, { text: "@samwise the build broke" });
  const [fromQuiet, fromLoud] = (await lines()).map((line) => line.body);
  assert.equal(fromQuiet, "＠samwise ＠all the build broke");
  assert.equal(mentions(fromQuiet, "samwise"), false);
  assert.equal(mentions(fromLoud, "samwise"), true);
});

test("a hook speaks by the rules of the room: not in an archived room, and not once its name is removed", async () => {
  const { call, max, bree, make, json } = await anInn();
  const hook = (await make({ key: OWNER }, "builds", { name: "ci" })).data;
  await call("POST", "/api/rooms/builds/archive", OWNER, { as: max.as });
  assert.equal((await json(hook.url, { text: "into an archived room" })).status, 409);
  await call("POST", "/api/rooms/builds/unarchive", OWNER, { as: max.as });
  assert.equal((await json(hook.url, { text: "back again" })).status, 200);
  assert.equal((await call("POST", "/api/people/remove", bree.key, { as: bree.as, name: "ci" })).status, 200);
  assert.equal((await json(hook.url, { text: "after removal" })).status, 404);
});

test("a moderator hides a hook's line like any other", async () => {
  const { call, bree, make, json, lines } = await anInn();
  const hook = (await make({ key: OWNER }, "builds", { name: "ci" })).data;
  const { seq } = (await json(hook.url, { text: "oops" })).data;
  assert.equal((await call("POST", `/api/rooms/builds/messages/${seq}/hide`, bree.key, { as: bree.as })).status, 200);
  assert.equal((await lines()).find((line) => line.seq === seq).hidden.by, "butterbur");
});

test("with HOOKS unset, no hook is made and every hook address answers 404", async () => {
  for (const settings of [{}, { HOOKS: "false" }, { HOOKS: "1" }]) {
    const { call, make, json } = await anInn(settings);
    assert.equal((await make({ key: OWNER }, "builds", { name: "ci" })).status, 404);
    assert.equal((await call("GET", "/api/rooms/builds/hooks", OWNER)).status, 404);
    assert.equal((await json("https://pony.test/hook/" + "ab".repeat(24), { text: "hello" })).status, 404);
  }
  const { env, call, make, json } = await anInn();
  const hook = (await make({ key: OWNER }, "builds", { name: "ci" })).data;
  env.HOOKS = undefined;
  assert.equal((await json(hook.url, { text: "after the host turned hooks off" })).status, 404);
  env.HOOKS = "true";
  assert.equal((await json(hook.url, { text: "and on again" })).status, 200);
  assert.equal((await call("GET", "/api/rooms/builds/hooks", OWNER)).data.hooks.length, 1);
});
