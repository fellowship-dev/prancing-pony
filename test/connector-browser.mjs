import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { openChrome } from "./browser.mjs";
import { namespace } from "./inn.mjs";
import connector, { ConnectorDirectory } from "../connector/src/index.ts";

const CLIENT = "https://client.pony.test/metadata";
const INN = "https://east.pony.test";
const nativeFetch = globalThis.fetch;
const reached = [];
const server = createServer(async (request, outgoing) => {
  try {
    const body = [];
    for await (const part of request) body.push(part);
    const answer = await connector.fetch(new Request(env.CONNECTOR_ORIGIN + request.url, {
      method: request.method, headers: request.headers, body: body.length ? Buffer.concat(body) : undefined,
    }), env);
    if (request.url === "/workspaces/connect") reached.push({
      origin: request.headers.origin, status: answer.status, location: answer.headers.get("location"),
    });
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
  : nativeFetch(address, options);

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
} finally {
  await close();
  server.closeAllConnections();
  server.close();
  globalThis.fetch = nativeFetch;
}
