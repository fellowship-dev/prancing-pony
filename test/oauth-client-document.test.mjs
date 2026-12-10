import test from "node:test";
import assert from "node:assert/strict";
import { OWNER, makeEnv, serverOn } from "./inn.mjs";
import { clientNamed } from "../src/oauth.ts";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const CLAUDE = "https://claude.ai/oauth/claude-code-client-metadata";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const NOON = Date.UTC(2026, 11, 10, 12);

const published = new Map();
const asked = [];
globalThis.fetch = async (address, init) => {
  asked.push({ address: String(address), init });
  const answer = published.get(String(address));
  if (!answer) throw new TypeError("fetch failed");
  return answer(init);
};

const json = (document, headers = {}) => () => new Response(typeof document === "string" ? document : JSON.stringify(document), { headers: { "content-type": "application/json", ...headers } });
const describes = (clientId, more = {}) => ({ client_id: clientId, client_name: "Claude", redirect_uris: [CALLBACK], ...more });

function innThatReads(documents = {}) {
  published.clear();
  asked.length = 0;
  for (const [address, answer] of Object.entries(documents)) published.set(address, answer);
  return makeEnv({ OAUTH: "true" });
}

const refusal = async (work) => {
  try {
    await work();
  } catch (error) {
    return { status: error.status, said: error.message };
  }
  return { status: 200, said: "" };
};

test("an app that names itself by the address of a description of itself is known by that description, and the inn keeps it rather than ask again", async () => {
  const env = innThatReads({ [CLAUDE]: json(describes(CLAUDE)) });
  const expected = { clientId: CLAUDE, name: "Claude", redirectUris: [CALLBACK] };
  assert.deepEqual(await clientNamed(env, CLAUDE, NOON), expected);
  assert.deepEqual(await clientNamed(env, CLAUDE, NOON + MINUTE), expected);
  assert.equal(asked.length, 1, "the second time it is read from what the inn kept");
  assert.equal(asked[0].address, CLAUDE);
  assert.equal(asked[0].init.redirect, "manual", "the inn follows the document's server nowhere");
  assert.ok(asked[0].init.signal instanceof AbortSignal, "and gives up on a server that does not answer");
  assert.equal(new Headers(asked[0].init.headers).get("authorization"), null);
});

test("the innkeeper's list of keys names the app by the description the inn kept", async () => {
  const env = innThatReads({ [CLAUDE]: json(describes(CLAUDE)) });
  await clientNamed(env, CLAUDE);
  const call = serverOn(env);
  await call("POST", "/api/keys", OWNER, { label: "wren-14" });
  env.DIRECTORY.get("directory").openGrant({ label: "wren-14", clientId: CLAUDE, resource: "https://pony.test/mcp" });
  const [shown] = (await call("GET", "/api/keys", OWNER)).data.keys;
  assert.deepEqual([shown.oauth.client, shown.oauth.client_name], ["claude.ai", "Claude"]);
});

const NEVER_ASKED_FOR = {
  "plain http": "http://app.example/client.json",
  "another scheme": "ftp://app.example/client.json",
  "a port": "https://app.example:8443/client.json",
  "the port https has anyway, written out": "https://app.example:443/client.json",
  "an IPv4 address": "https://203.0.113.7/client.json",
  "this computer by number": "https://127.0.0.1/client.json",
  "an address written as one number": "https://2130706433/client.json",
  "an address written in hex": "https://0x7f.0.0.1/client.json",
  "an IPv6 address": "https://[::1]/client.json",
  "the metadata address of a cloud": "https://169.254.169.254/latest/meta-data",
  "localhost": "https://localhost/client.json",
  "localhost with a dot after it": "https://localhost./client.json",
  "a name under localhost": "https://app.localhost/client.json",
  "a host with one label": "https://intranet/client.json",
  "a .local host": "https://printer.local/client.json",
  "a .internal host": "https://metadata.google.internal/client.json",
  "a .home.arpa host": "https://nas.home.arpa/client.json",
  "a .ts.net host": "https://laptop.tail1234.ts.net/client.json",
  "a .TS.NET host in capitals": "https://laptop.tail1234.TS.NET/client.json",
  "no path": "https://app.example/",
  "no path and no slash": "https://app.example",
  "a name and password": "https://user:pass@app.example/client.json",
  "a fragment": "https://app.example/client.json#x",
  "a path with dots to walk up": "https://app.example/a/../client.json",
  "a host in capitals": "https://APP.example/client.json",
  "what is no address": "claude",
  "nothing": "",
  "an address longer than any app's": "https://app.example/" + "a".repeat(1100),
};

for (const [what, clientId] of Object.entries(NEVER_ASKED_FOR)) {
  test(`an app that names itself by ${what} is refused, and the inn asks nothing of that address`, async () => {
    const env = innThatReads({ [clientId]: json(describes(clientId)) });
    const refused = await refusal(() => clientNamed(env, clientId, NOON));
    assert.equal(refused.status, 400);
    assert.match(refused.said, /an address the inn will not read/);
    assert.equal(asked.length, 0);
  });
}

const A_STREAM_WITHOUT_END = () => new Response(new ReadableStream({ pull: (controller) => controller.enqueue(new TextEncoder().encode(" ".repeat(1024))) }), { headers: { "content-type": "application/json" } });
const ELSEWHERE = "https://app.example/client.json";

const READ_AND_REFUSED = {
  "sends the inn elsewhere": () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }),
  "sends the inn elsewhere for good": () => new Response(null, { status: 308, headers: { location: CLAUDE } }),
  "is not found": () => new Response("not found", { status: 404 }),
  "answers with no body": () => new Response(null, { status: 200 }),
  "is more than 8 KB": json(describes(ELSEWHERE, { padding: "x".repeat(8 * 1024) })),
  "never ends": A_STREAM_WITHOUT_END,
  "is not JSON": json("<html>sign in</html>"),
  "is a JSON list": json([describes(ELSEWHERE)]),
  "is the JSON word null": json("null"),
  "cannot be reached": () => { throw new TypeError("fetch failed"); },
};

for (const [what, answer] of Object.entries(READ_AND_REFUSED)) {
  test(`a description that ${what} is refused`, async () => {
    const env = innThatReads({ [ELSEWHERE]: answer, [CLAUDE]: json(describes(CLAUDE)) });
    const refused = await refusal(() => clientNamed(env, ELSEWHERE, NOON));
    assert.equal(refused.status, 400);
    assert.match(refused.said, /could not read this app's description/);
    assert.deepEqual(asked.map((one) => one.address), [ELSEWHERE], "one address was asked, once");
    assert.equal(env.DIRECTORY.get("directory").clientKept({ clientId: ELSEWHERE, now: NOON + HOUR }).client, null, "and nothing of it was kept");
  });
}

test("a description whose server does not answer in 3 seconds is given up on", async () => {
  const env = innThatReads({ [ELSEWHERE]: (init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))) });
  const began = Date.now();
  const refused = await refusal(() => clientNamed(env, ELSEWHERE));
  assert.equal(refused.status, 400);
  assert.match(refused.said, /within 3 seconds/);
  assert.ok(Date.now() - began < 5000);
});

test("a description of another app is refused: its client_id is the address it was read from, to the letter", async () => {
  for (const names of [CLAUDE, ELSEWHERE + "/", ELSEWHERE.toUpperCase(), undefined, 7]) {
    const env = innThatReads({ [ELSEWHERE]: json(describes(names)) });
    const refused = await refusal(() => clientNamed(env, ELSEWHERE, NOON));
    assert.deepEqual([refused.status, refused.said], [400, "the description at the address this app names itself by is of another app"], String(names));
  }
});

test("a description lists where the inn may send a person back to: https anywhere, http on this computer only, and never a fragment", async () => {
  const usable = [CALLBACK, "http://localhost/callback", "http://127.0.0.1/callback", "http://localhost:8123/cb?from=inn"];
  const unusable = ["http://app.example/callback", "http://[::1]/callback", "http://192.168.1.5/callback", "cursor://callback", "javascript:alert(1)", "https://app.example/callback#token", "https://user:pass@app.example/callback", "/callback", "", 7, null, { uri: CALLBACK }, "https://*.app.example/callback/" + "a".repeat(1100)];
  const env = innThatReads({ [ELSEWHERE]: json(describes(ELSEWHERE, { redirect_uris: [...unusable, ...usable] })) });
  assert.deepEqual((await clientNamed(env, ELSEWHERE, NOON)).redirectUris, usable);

  for (const listed of [unusable, [], undefined, CALLBACK, { 0: CALLBACK }]) {
    const none = innThatReads({ [ELSEWHERE]: json(describes(ELSEWHERE, { redirect_uris: listed })) });
    const refused = await refusal(() => clientNamed(none, ELSEWHERE, NOON));
    assert.equal(refused.status, 400);
    assert.match(refused.said, /lists no address the inn may send you back to/);
  }
});

test("the name an app gives itself is kept short and without marks that are not shown; an app that gives none has none", async () => {
  const env = innThatReads({
    [ELSEWHERE]: json(describes(ELSEWHERE, { client_name: "  Cla\u202eude\u0000\n" + "e".repeat(200) + " " })),
    [CLAUDE]: json(describes(CLAUDE, { client_name: { toString: "Claude" } })),
  });
  assert.equal((await clientNamed(env, ELSEWHERE, NOON)).name, "Claude" + "e".repeat(74));
  assert.equal((await clientNamed(env, CLAUDE, NOON)).name, "");
});

test("a description is kept for as long as its server says, never less than 5 minutes nor more than 24 hours, and then read again", async () => {
  for (const [cacheControl, keptFor] of [["max-age=3600", HOUR], ["public, max-age=600", 10 * MINUTE], ["max-age=1", 5 * MINUTE], ["no-store", 5 * MINUTE], [null, 5 * MINUTE], ["max-age=31536000", 24 * HOUR], ["s-maxage=9, max-age=7200", 2 * HOUR]]) {
    const env = innThatReads({ [CLAUDE]: json(describes(CLAUDE), cacheControl ? { "cache-control": cacheControl } : {}) });
    await clientNamed(env, CLAUDE, NOON);
    await clientNamed(env, CLAUDE, NOON + keptFor - 1);
    assert.equal(asked.length, 1, `${cacheControl}: still kept a moment before`);
    published.set(CLAUDE, json(describes(CLAUDE, { client_name: "Claude, renamed", redirect_uris: ["https://claude.ai/another"] })));
    assert.deepEqual(await clientNamed(env, CLAUDE, NOON + keptFor), { clientId: CLAUDE, name: "Claude, renamed", redirectUris: ["https://claude.ai/another"] }, `${cacheControl}: read again once that long has passed`);
    assert.equal(asked.length, 2);
  }
});

test("an address is asked for its description at most once a minute, and a description that is past its time is not used while its server gives none", async () => {
  const env = innThatReads({ [ELSEWHERE]: () => new Response("gone", { status: 500 }) });
  assert.equal((await refusal(() => clientNamed(env, ELSEWHERE, NOON))).status, 400);
  const again = await refusal(() => clientNamed(env, ELSEWHERE, NOON + MINUTE - 1));
  assert.equal(again.status, 429);
  assert.match(again.said, /less than a minute ago/);
  assert.equal(asked.length, 1, "the second time nothing was asked of that address");
  published.set(ELSEWHERE, json(describes(ELSEWHERE)));
  assert.equal((await clientNamed(env, ELSEWHERE, NOON + MINUTE)).name, "Claude", "a minute later the inn asks again");
  assert.equal(asked.length, 2);

  published.set(ELSEWHERE, () => new Response("gone", { status: 500 }));
  const pastItsTime = NOON + MINUTE + 5 * MINUTE;
  assert.equal((await refusal(() => clientNamed(env, ELSEWHERE, pastItsTime))).status, 400, "the description the inn kept is past its time and the server gives no new one");
  assert.equal((await refusal(() => clientNamed(env, ELSEWHERE, pastItsTime + 1))).status, 429, "and it is not used in the minute the inn waits before asking again");
  assert.equal(asked.length, 3);

  published.set(CLAUDE, json(describes(CLAUDE)));
  assert.equal((await clientNamed(env, CLAUDE, pastItsTime + 1)).name, "Claude", "another address is asked for at once");
});

test("two who ask for the same new app in the same moment cause one reading of its description", async () => {
  const env = innThatReads({ [CLAUDE]: json(describes(CLAUDE)) });
  const both = await Promise.all([refusal(() => clientNamed(env, CLAUDE, NOON)), refusal(() => clientNamed(env, CLAUDE, NOON))]);
  assert.deepEqual(both.map((one) => one.status).sort(), [200, 429]);
  assert.equal(asked.length, 1);
  assert.equal((await clientNamed(env, CLAUDE, NOON + 1)).name, "Claude", "and the next to ask is answered from what the inn kept");
});
