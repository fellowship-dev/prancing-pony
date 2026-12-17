import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { openChrome } from "./browser.mjs";
import { namespace } from "./inn.mjs";
import { codexCallback, codexClient, codexMetadata } from "./fixtures/codex-cimd.mjs";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";

const CLIENT = "https://client.pony.test/metadata";
const INN = "https://east.pony.test";
const nativeFetch = globalThis.fetch;
const reached = [];
const callbacks = [];
const agentPosts = [];
const server = createServer(async (request, outgoing) => {
  try {
    const address = new URL(env.CONNECTOR_ORIGIN + request.url);
    if (address.pathname === "/callback") {
      callbacks.push({ host: request.headers.host, state: address.searchParams.get("state"), issuer: address.searchParams.get("iss"),
        code: /^pony_ac_[a-f0-9]{64}$/.test(address.searchParams.get("code")) });
      outgoing.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      outgoing.end("<h1>Runtime callback received</h1>");
      return;
    }
    const body = [];
    for await (const part of request) body.push(part);
    const answer = await connector.fetch(new Request(env.CONNECTOR_ORIGIN + request.url, {
      method: request.method, headers: request.headers, body: body.length ? Buffer.concat(body) : undefined,
    }), env);
    if (request.url === "/workspaces/connect") reached.push({
      origin: request.headers.origin, status: answer.status, location: answer.headers.get("location"),
    });
    if (request.method === "POST" && address.pathname === "/workspaces/agent") agentPosts.push(answer.status);
    outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
    outgoing.end(Buffer.from(await answer.arrayBuffer()));
  } catch {
    outgoing.writeHead(500);
    outgoing.end();
  }
});

await new Promise((done) => server.listen(0, "127.0.0.1", done));
const local = "http://127.0.0.1:" + server.address().port;
const env = {
  CONNECTOR_ORIGIN: local, INN_NAME: "Pony",
  CONNECTOR_WORKSPACES: { east: { name: "East test inn", origin: INN, binding: "INN_EAST" } },
  INN_EAST: { fetch() { throw new Error("This browser check stops at the inn’s authorization page."); } },
};
env.DIRECTORY = namespace(ConnectorDirectory, env);
globalThis.fetch = (address, options) => String(address) === CLIENT
  ? Promise.resolve(Response.json({ client_id: CLIENT, client_name: "Fixture app", redirect_uris: [local + "/return"] }))
  : String(address) === codexClient ? Promise.resolve(Response.json(codexMetadata)) : nativeFetch(address, options);

const { cdp, close } = await openChrome((message, tell) => {
  if (message.method !== "Fetch.requestPaused") return;
  tell("Fetch.fulfillRequest", { requestId: message.params.requestId, responseCode: 200, body: Buffer.from("Inn reached").toString("base64") });
});
try {
  await cdp("Fetch.enable", { patterns: [{ urlPattern: INN + "/*" }] });
  const call = async (expression) => (await cdp("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  for (const [name, width, height] of [["desktop", 1280, 800], ["phone", 390, 844]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: name === "phone" });
    const params = new URLSearchParams({
      client_id: CLIENT, redirect_uri: local + "/return", response_type: "code", code_challenge_method: "S256",
      code_challenge: "A".repeat(43), resource: local + "/mcp", scope: "inn",
    });
    await cdp("Page.navigate", { url: local + "/oauth/authorize?" + params });
    let ready = false;
    for (let attempt = 0; attempt < 100 && !ready; attempt++) {
      ready = await call("document.querySelector('form button')?.textContent === 'East test inn'");
      if (!ready) await wait(50);
    }
    assert.ok(ready, name + " opens the workspace chooser");
    assert.equal(await call("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.match(await call("document.body.textContent"), /Fixture app.*Approval returns you to 127\.0\.0\.1/s);
    const screenshot = await cdp("Page.captureScreenshot");
    writeFileSync("release/approval-" + name + ".png", Buffer.from(screenshot.data, "base64"));
    await call("document.querySelector('form button').click()");
    for (let attempt = 0; attempt < 100 && reached.length === (name === "desktop" ? 0 : 1); attempt++) await wait(50);
    const evidence = reached.at(-1);
    assert.equal(reached.length, name === "desktop" ? 1 : 2);
    assert.equal(evidence?.origin, local, name + " preserves the same-origin form");
    assert.equal(evidence?.status, 303);
    assert.equal(new URL(evidence.location).origin, INN);
    console.log(name + " approval form reached the selected inn with the correct browser Origin");
  }
  env.HOME_PLUGIN_CONNECT = env.HOME_SIGNUP_ONLY = "true";
  let activeOwner;
  env.HOME_BROWSER = {
    browser(request) {
      const action = new URL(request.url).pathname.split("/").at(-1);
      if (action === "logout") {
        activeOwner = null;
        return new Response(null, { status: 204 });
      }
      if (action === "code") return Response.json({ challengeId: "fixture-challenge", expiresAt: Date.now() + 60000 }, { status: 202 });
      if (action === "verify") activeOwner = "fixture-owner";
      return activeOwner ? Response.json({ accountId: activeOwner }) : Response.json({}, { status: 401 });
    },
    connectOwner: () => activeOwner && ({ accountId: activeOwner, session: activeOwner + "-session",
      agents: activeOwner === "fixture-owner" ? [{ id: "agent-fixture", name: "Fixture agent" }]
        : [{ id: "agent-wrong", name: "Wrong account agent" }] }),
  };
  env.HOME_ASSETS = { fetch(request) {
    const path = new URL(request.url).pathname;
    const type = path.endsWith(".html") ? "text/html" : path.endsWith(".css") ? "text/css" : "text/javascript";
    try {
      return new Response(readFileSync("connector/site" + path), { headers: { "content-type": type } });
    } catch {
      return new Response(null, { status: 404 });
    }
  } };
  async function onScreen(expression, message) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await call(expression)) return;
      await wait(50);
    }
    assert.fail(message);
  }
  const heading = (words) => "document.querySelector('h1')?.textContent === " + JSON.stringify(words);
  const click = (selector, words) => call(`Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
    .find(node => node.textContent === ${JSON.stringify(words)})?.click()`);
  for (const [name, width, height, hostname] of [["desktop", 1440, 900, "127.0.0.1"], ["phone", 375, 812, "localhost"]]) {
    activeOwner = "wrong-fixture-account";
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: name === "phone" });
    const callback = codexCallback(hostname, server.address().port);
    const params = new URLSearchParams({
      client_id: codexClient, redirect_uri: callback, response_type: "code", code_challenge_method: "S256",
      code_challenge: "A".repeat(43), resource: local + "/mcp", scope: "inn", state: name,
    });
    await cdp("Page.navigate", { url: local + "/oauth/authorize?" + params });
    await onScreen(heading("Connect an agent"), name + " opens the plugin entry");
    await click("a", "Continue");
    await onScreen("!!document.querySelector('.doorCard a[href^=\"/workspaces/agent\"]')", name + " can resume sign-in");
    assert.match(await call("document.body.textContent"), /wrong-fixture-account/);
    await click("a", "Continue");
    await onScreen(heading("Choose an agent"), name + " opens the owner choice");
    assert.match(await call("document.body.textContent"), /Wrong account agent/);
    await click("button", "Switch account");
    await onScreen("!!document.querySelector('#home-sign-in-email')", name + " can switch accounts");
    await call("document.querySelector('#home-sign-in-email').value = 'owner@example.test'");
    await click("button", "Email me a code");
    await onScreen("!!document.querySelector('#home-sign-in-code')", name + " can verify a new account");
    await call("document.querySelector('#home-sign-in-code').value = '123456'");
    await click("button", "Continue");
    await onScreen("!!document.querySelector('.doorCard a[href^=\"/workspaces/agent\"]')", name + " can resume with a different account");
    await click("a", "Continue");
    await onScreen(heading("Choose an agent"), name + " returns to the owner choice");
    assert.match(await call("document.body.textContent"), /fixture-owner/);
    assert.doesNotMatch(await call("document.body.textContent"), /Wrong account agent/);
    assert.equal(await call("document.documentElement.scrollWidth <= innerWidth"), true);
    await click("button", name === "desktop" ? "Fixture agent · ixture" : "Create new");
    await onScreen(heading("Approve agent connection"), name + " sees the exact consent");
    assert.match(await call("document.body.textContent"), /Runtime: Codex/);
    assert.match(await call("document.body.textContent"), /Room access: none. Chat actions: none./);
    assert.equal(await call("document.documentElement.scrollWidth <= innerWidth"), true);
    const screenshot = await cdp("Page.captureScreenshot");
    writeFileSync("release/pony-connect-" + name + ".png", Buffer.from(screenshot.data, "base64"));
    await click("button", "Approve connection");
    try {
      await onScreen(heading("Runtime callback received"), name + " returns the authorization code to the fixture runtime");
    } catch (error) {
      throw new Error(name + " callback missing; connector POST status codes: " + agentPosts.join(", "), { cause: error });
    }
    assert.deepEqual(callbacks.at(-1), { host: new URL(callback).host, state: name, issuer: local, code: true });
    console.log(name + " Pony Connect walked Continue, account switch, owner choice, consent, and callback at " + width + " px");
  }
} finally {
  await close();
  server.closeAllConnections();
  server.close();
  globalThis.fetch = nativeFetch;
}
