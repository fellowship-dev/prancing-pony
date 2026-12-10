import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

async function anInnWithHooks() {
  const env = makeEnv({ HOOKS: "true" });
  const call = serverOn(env);
  await call("POST", "/api/rooms", OWNER, { name: "builds" });
  const make = async (body) => (await call("POST", "/api/rooms/builds/hooks", OWNER, body)).data;
  const json = async (url, body) => (await worker.fetch(new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env)).status;
  const bodies = async () => (await call("GET", "/api/rooms/builds/messages?limit=200", OWNER)).data.messages.map((line) => line.body);
  return { make, json, bodies };
}

const LONG = "the nightly run wrote a great deal to its log ".repeat(40);

test("a plain hook's long line is cut to fit and keeps the link at its end", async () => {
  const { make, json, bodies } = await anInnWithHooks();
  const plain = await make({ name: "logs" });
  assert.equal(await json(plain.url, { text: `${LONG} see https://ci.example/runs/77` }), 200);
  const [cut] = await bodies();
  assert.equal(cut.length, 700);
  assert.ok(cut.endsWith("… https://ci.example/runs/77"), cut.slice(-50));
});

test("a slack hook's long line is cut to fit and keeps the link at its end", async () => {
  const { make, json, bodies } = await anInnWithHooks();
  const slack = await make({ name: "alerts", kind: "slack" });
  assert.equal(await json(slack.url, { text: `${LONG} <https://grafana.example/d/9|the dashboard>` }), 200);
  assert.equal(await json(slack.url, { attachments: [{ title: "Deploy failed", title_link: "https://ci.example/9", text: LONG }] }), 200);
  const [fromText, fromAttachment] = await bodies();
  assert.equal(fromText.length, 700);
  assert.ok(fromText.endsWith("… https://grafana.example/d/9"), fromText.slice(-50));
  assert.ok(fromAttachment.startsWith("Deploy failed (https://ci.example/9)"), "a link the cut does not reach stays where it was");
  assert.equal(fromAttachment.length, 700);
});
