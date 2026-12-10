import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

async function anInnWithHooks() {
  const env = makeEnv({ HOOKS: "true" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "builds" });
  const make = async (body) => (await call("POST", "/api/rooms/builds/hooks", OWNER, body)).data;
  const post = (url, body, headers = { "content-type": "application/json" }) => worker.fetch(new Request(url, { method: "POST", headers, body }), env);
  const lines = async () => (await call("GET", "/api/rooms/builds/messages?limit=200", OWNER)).data.messages;
  return { make, post, lines };
}

test("a slack hook answers 200 with the body ok, as Slack does, so an integration changes only its URL", async () => {
  const { make, post } = await anInnWithHooks();
  const slack = await make({ name: "alerts", kind: "slack" });
  const answer = await post(slack.url, JSON.stringify({ text: "disk at 80%" }));
  assert.equal(answer.status, 200);
  assert.equal(await answer.text(), "ok");
  const plain = await make({ name: "logs" });
  assert.equal((await (await post(plain.url, JSON.stringify({ text: "plain" }))).json()).said, true, "a plain hook still answers with JSON");
});

test("a slack hook speaks under its own name whatever username the payload gives, and turns channel and person links into names", async () => {
  const { make, post, lines } = await anInnWithHooks();
  const slack = await make({ name: "alerts", kind: "slack" });
  assert.equal((await post(slack.url, JSON.stringify({ username: "innkeeper", icon_emoji: ":ghost:", text: "see <#C01|general> and ask <@U02|ben>" }))).status, 200);
  const [line] = await lines();
  assert.equal(line.nick, "alerts");
  assert.equal(line.body, "see #general and ask ＠ben");
});

test("a hook's line carries its kind and no empty ref", async () => {
  const { make, post, lines } = await anInnWithHooks();
  const plain = await make({ name: "logs" });
  await post(plain.url, JSON.stringify({ text: "the backup finished" }));
  const [line] = await lines();
  assert.equal(line.kind, "hook");
  assert.ok(!("ref" in line), JSON.stringify(line));
});

test("a hook over its rate answers 429 with Retry-After", async () => {
  const { make, post } = await anInnWithHooks();
  const plain = await make({ name: "noisy" });
  for (let line = 1; line <= 30; line++) assert.equal((await post(plain.url, JSON.stringify({ text: `line ${line}` }))).status, 200);
  const refused = await post(plain.url, JSON.stringify({ text: "one too many" }));
  assert.equal(refused.status, 429);
  assert.ok(Number(refused.headers.get("retry-after")) > 0, `Retry-After was ${refused.headers.get("retry-after")}`);
});

test("a body over 2 MB is refused with 413 and says nothing", async () => {
  const { make, post, lines } = await anInnWithHooks();
  const plain = await make({ name: "logs" });
  const answer = await post(plain.url, "x".repeat(2 * 1024 * 1024 + 1), { "content-type": "text/plain" });
  assert.equal(answer.status, 413);
  assert.deepEqual(await lines(), []);
});
