import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { openChrome } from "./browser.mjs";
import { OWNER, seatsAt, worker } from "./inn.mjs";

const networkFetch = globalThis.fetch;
const { addressToSignInAt, CALLBACK, CLAUDE, exchange, innThatSignsIn, pkce, whatAnAppAsks } = await import("./sign-in.mjs");
const fixtureFetch = globalThis.fetch;
globalThis.fetch = (url, init) => String(url) === CLAUDE ? fixtureFetch(url, init) : networkFetch(url, init);

const label = "fixture-reader-key";
const inn = await innThatSignsIn({
  OAUTH_EXISTING_SEAT: [CLAUDE, CALLBACK, label, "reader", "lobby", "host"].join(","),
});
await inn.call("POST", "/api/rooms", OWNER, { name: "lobby" });
const reader = await seatsAt(inn.call)(label, "reader", [], ["stable"]);

const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const result = await worker.fetch(new Request(base + incoming.url, {
      method: incoming.method, headers: incoming.headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    }), inn.env);
    outgoing.writeHead(result.status, Object.fromEntries(result.headers));
    outgoing.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    outgoing.writeHead(500);
    outgoing.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + server.address().port;
const out = "walk-seat-link-out";
await mkdir(out, { recursive: true });

async function eventually(read) {
  for (let tick = 0; tick < 100; tick++) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the approval page did not reach the expected step");
}

async function walk(width, height) {
  let callback;
  const browser = await openChrome((event, send) => {
    if (event.method !== "Fetch.requestPaused") return;
    const { requestId, request } = event.params;
    callback = new URL(request.url);
    send("Fetch.fulfillRequest", { requestId, responseCode: 200, body: Buffer.from("The fixture received the callback.").toString("base64") });
  });
  const { cdp } = browser;
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await cdp("Runtime.evaluate", { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.text);
    return result.value;
  };
  const picture = async (step) => {
    const { data } = await cdp("Page.captureScreenshot");
    await writeFile(`${out}/${width}-${step}.png`, Buffer.from(data, "base64"));
  };
  try {
    await cdp("Page.enable");
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await cdp("Fetch.enable", { patterns: [{ urlPattern: CALLBACK + "*" }] });
    const { verifier, challenge } = pkce();
    const resource = base + "/mcp";
    const state = "approval-walk-" + width;
    await cdp("Page.navigate", { url: base + addressToSignInAt(whatAnAppAsks({ code_challenge: challenge, resource, state })) });
    await eventually(() => evaluate("document.getElementById('linkWay')?.hidden === false"));
    assert.equal(await evaluate("document.body.textContent.includes('fixture-reader-key')"), false);
    await picture("entry");
    const started = Date.now();
    await evaluate("document.querySelector('#linkWay input').click()");
    assert.equal(await evaluate("document.getElementById('approve').textContent"), "Check seat");
    await evaluate(`document.getElementById('token').value = ${JSON.stringify(OWNER)}; document.getElementById('approve').click()`);
    await eventually(() => evaluate("document.getElementById('linkScope').textContent.includes('#lobby')"));
    assert.equal(await evaluate("document.getElementById('approve').textContent"), "Approve");
    assert.equal(await evaluate("document.getElementById('innkeeperRooms').hidden && document.getElementById('naming').hidden"), true);
    assert.match(await evaluate("document.getElementById('linkScope').textContent"), /host.*@reader.*#lobby/);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    const primaryInView = await evaluate("document.getElementById('approve').getBoundingClientRect().bottom <= innerHeight");
    await picture("scope");
    await evaluate("document.getElementById('approve').click()");
    await eventually(() => callback);
    assert.equal(callback.searchParams.get("state"), state);
    assert.equal(callback.searchParams.get("iss"), base);
    const signed = await exchange(inn.env, { code: callback.searchParams.get("code"), code_verifier: verifier, resource }, { at: base });
    assert.equal(signed.status, 200);
    assert.equal((await inn.call("GET", "/api/rooms/stable/messages", reader.key)).status, 200);
    assert.equal(inn.env.MCP_EVENT_WAKE, undefined);
    console.log(`${width}×${height}: 1 approval screen, 3 control actions and 1 credential entry; approval in view: ${primaryInView}; fixture exchange completed in ${Date.now() - started}ms`);
  } finally {
    await browser.close();
  }
}

try {
  await walk(1440, 900);
  await walk(375, 844);
  await walk(1280, 800);
  await walk(390, 844);
} finally {
  server.close();
  server.closeAllConnections();
}
