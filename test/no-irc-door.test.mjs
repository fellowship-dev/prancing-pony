import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as entry from "../src/index.ts";
import { makeEnv, worker } from "./inn.mjs";

const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""));

test("the inn has no IRC door: /irc answers 404 even beside a binding left named IRC, and the Worker exports no IrcSession", async () => {
  const env = makeEnv();
  env.IRC = { newUniqueId: () => "one", get: () => ({ fetch: async () => new Response("the door") }) };
  const asked = await worker.fetch(new Request("https://pony.test/irc", { headers: { upgrade: "websocket", "sec-websocket-protocol": "text.ircv3.net" } }), env);
  assert.equal(asked.status, 404);
  assert.equal("IrcSession" in entry, false);
});

test("wrangler.jsonc binds three Durable Objects and its last migration deletes IrcSession, keeping every one before it", () => {
  assert.deepEqual(config.durable_objects.bindings.map(({ class_name }) => class_name), ["Directory", "Room", "NameWatch"]);
  assert.deepEqual(config.migrations, [
    { tag: "v1", new_sqlite_classes: ["Directory", "Room"] },
    { tag: "v2", new_sqlite_classes: ["IrcSession"] },
    { tag: "v3", new_sqlite_classes: ["NameWatch"] },
    { tag: "v4", deleted_classes: ["IrcSession"] },
  ]);
});
