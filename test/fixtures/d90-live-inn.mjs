import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export function liveInn(origin, requestLocally) {
  const local = new URL(process.env.D90_LIVE_INN);
  assert.equal(local.origin, "http://127.0.0.1:18796");
  const fetch = async (request) => {
    const url = new URL(request.url);
    assert.equal(url.origin, origin);
    const headers = new Headers(request.headers);
    headers.set("accept-encoding", "identity");
    return requestLocally(local.origin + url.pathname + url.search, {
      method: request.method, headers, redirect: "manual",
      ...(request.body ? { body: await request.arrayBuffer() } : {}),
    });
  };
  return {
    fetch, local,
    async call(method, path, key, body) {
      const response = await fetch(new Request(origin + path, {
        method, headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.1",
          authorization: "Bearer " + key },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }));
      return { status: response.status, data: await response.json() };
    },
  };
}

export function relayRoomSocket(server, eastOrigin, local) {
  const wire = new Set();
  let refusing = false;
  let opened = 0;
  let refused = 0;
  server.on("upgrade", (asked, browser, fromBrowser) => {
    const url = new URL(asked.url, "https://" + asked.headers.host);
    if (url.origin !== eastOrigin || !/^\/api\/rooms\/[^/]+\/ws$/.test(url.pathname) || refusing) {
      if (refusing && url.pathname === "/api/rooms/stable/ws") refused += 1;
      browser.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      return;
    }
    const outgoing = httpRequest(local.origin + url.pathname + url.search, {
      headers: { ...asked.headers, host: local.host },
    });
    outgoing.on("upgrade", (answered, inn, fromInn) => {
      if (refusing || browser.destroyed) {
        inn.destroy();
        browser.destroy();
        return;
      }
      const headers = [];
      for (let i = 0; i < answered.rawHeaders.length; i += 2) {
        headers.push(answered.rawHeaders[i] + ": " + answered.rawHeaders[i + 1]);
      }
      browser.write("HTTP/1.1 101 Switching Protocols\r\n" + headers.join("\r\n") + "\r\n\r\n");
      if (fromInn.length) browser.write(fromInn);
      if (fromBrowser.length) inn.write(fromBrowser);
      if (url.pathname === "/api/rooms/stable/ws") opened += 1;
      const close = () => {
        wire.delete(close);
        browser.destroy();
        inn.destroy();
      };
      wire.add(close);
      browser.on("close", close).on("error", close);
      inn.on("close", close).on("error", close);
      browser.pipe(inn).pipe(browser);
    });
    outgoing.on("response", (response) => {
      response.resume();
      browser.end("HTTP/1.1 " + response.statusCode + " Rejected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    });
    outgoing.on("error", () => browser.destroy());
    browser.on("error", () => outgoing.destroy());
    outgoing.end();
  });
  const close = () => { for (const end of wire) end(); };
  return {
    close,
    disconnect() { refusing = true; close(); },
    get opened() { return opened; },
    get refused() { return refused; },
  };
}

if (process.argv[2] === "--write-config") {
  assert.equal(process.env.GITHUB_ACTIONS, "true", "Write this fixture only in GitHub CI");
  const original = JSON.parse(readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, ""));
  const { compatibility_date, rules, durable_objects, migrations } = original;
  writeFileSync(process.argv[3], JSON.stringify({
    name: "d90-live-inn", main: resolve("test/fixtures/d90-live-inn.ts"),
    compatibility_date, rules, durable_objects, migrations, workers_dev: false,
    assets: { directory: resolve("site"), binding: "ASSETS", run_worker_first: true },
    vars: { OPEN_DOOR: "false", OAUTH: "true", OAUTH_WING: "true", SOCKETS: "true",
      INN_NAME: "Brightwater", OWNER_TOKEN: "owner-secret", INN_KEY: "51".repeat(32) },
  }));
}
