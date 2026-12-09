import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn, worker } from "./inn.mjs";

function innThatListens({ hears = async () => ({ text: "  second breakfast, please \n" }), ...extra } = {}) {
  const asked = [];
  const env = makeEnv({ AI: { run: async (model, input) => { asked.push({ model, ...input }); return hears(input); } }, ...extra });
  const call = serverOn(env);
  const dictate = (key, bytes, { language = "", headers = {} } = {}) => worker.fetch(new Request("https://pony.test/api/transcribe" + (language ? "?language=" + language : ""), {
    method: "POST", body: bytes, headers: { "content-type": "audio/webm", ...(key ? { authorization: "Bearer " + key } : {}), ...headers },
  }), env);
  return { call, dictate, asked };
}

const recording = new Uint8Array([26, 69, 223, 163, 1, 2, 3, 250, 251, 252]);

test("a key sends a recording and gets its words back", async () => {
  const { call, dictate, asked } = innThatListens();
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  assert.equal((await call("GET", "/api/rooms", samKey)).data.speech, true, "the inn tells a page it writes down speech, so the page can show a microphone");

  const answered = await dictate(samKey, recording);
  assert.equal(answered.status, 200);
  assert.deepEqual(await answered.json(), { text: "second breakfast, please" }, "only the words come back, tidied, for the speaker to edit before sending");
  assert.equal(asked.length, 1);
  assert.deepEqual(Uint8Array.from(Buffer.from(asked[0].audio, "base64")), recording, "the model is handed the recording byte for byte");
  assert.equal("language" in asked[0], false, "with no language named, the inn lets the model tell");

  await dictate(samKey, recording, { language: "es" });
  assert.equal(asked[1].language, "es");
  assert.equal((await dictate(samKey, recording, { language: "Spanish" })).status, 400);
});

test("who may dictate, and how much", async () => {
  const { call, dictate, asked } = innThatListens({ OPEN_DOOR: "true" });
  const samKey = (await call("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  const pipKey = (await call("POST", "/api/keys", OWNER, { label: "pip" })).data.key;

  assert.equal((await dictate(null, recording)).status, 403, "a guest cannot dictate: each recording costs the innkeeper");
  assert.equal((await dictate("made-up-key", recording)).status, 401);
  assert.equal((await dictate(samKey, new Uint8Array(0))).status, 400);
  assert.equal((await dictate(samKey, new Uint8Array(1024 * 1024 + 1))).status, 413, "a recording is at most 1 MB");
  assert.equal((await dictate(samKey, recording, { headers: { "content-length": String(5 * 1024 * 1024) } })).status, 413, "and one that announces itself as larger is refused before it is read");
  assert.equal(asked.length, 0, "none of those reached the model");

  const full = new Uint8Array(1024 * 1024);
  for (let clip = 0; clip < 25; clip++) assert.equal((await dictate(samKey, full)).status, 200);
  const over = await dictate(samKey, recording);
  assert.equal(over.status, 429, "a key may dictate 25 MB a day, so a runaway session cannot run up the innkeeper's bill");
  assert.match((await over.json()).error, /25 MB/);
  assert.equal((await dictate(pipKey, recording)).status, 200, "the allowance is each key's own");
});

test("an inn that cannot listen says so, and a failing model is not the speaker's fault", async () => {
  const deaf = serverOn(makeEnv());
  const samKey = (await deaf("POST", "/api/keys", OWNER, { label: "sam" })).data.key;
  assert.equal((await deaf("GET", "/api/rooms", samKey)).data.speech, false);
  const env = makeEnv();
  const answered = await worker.fetch(new Request("https://pony.test/api/transcribe", { method: "POST", body: recording, headers: { authorization: "Bearer " + OWNER } }), env);
  assert.equal(answered.status, 404, "without the AI binding the route does not exist, so nothing changes for an inn that never asked for it");

  const { call, dictate } = innThatListens({ hears: async () => { throw new Error("model unavailable: internal detail"); } });
  const pipKey = (await call("POST", "/api/keys", OWNER, { label: "pip" })).data.key;
  const failed = await dictate(pipKey, recording);
  assert.equal(failed.status, 502);
  assert.equal((await failed.json()).error, "the recording could not be written down; try again or type it", "the speaker is told what to do, not what broke inside");

  const quiet = innThatListens({ hears: async () => ({}) });
  const merryKey = (await quiet.call("POST", "/api/keys", OWNER, { label: "merry" })).data.key;
  assert.deepEqual(await (await quiet.dictate(merryKey, recording)).json(), { text: "" }, "silence comes back as no words, not as an error");
});
