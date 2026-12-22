import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve, sep } from "node:path";

const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".map": "application/json", ".json": "application/json", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2" };

export async function servePage(pagePath, route) {
  const folder = dirname(resolve(pagePath));
  const server = createServer(async (asked, answer) => {
    if (route && await route(asked, answer)) return;
    let file = "";
    try { file = resolve(join(folder, decodeURIComponent(new URL(asked.url, "http://127.0.0.1").pathname).replace(/\/$/, "/index.html"))); } catch {}
    let body = null;
    try { if (file.startsWith(folder + sep)) body = readFileSync(file); } catch {}
    answer.writeHead(body ? 200 : 404, { "content-type": body ? TYPES[extname(file)] || "application/octet-stream" : "text/plain", "cache-control": "no-store" });
    answer.end(body || "not found");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { folder, address: `http://127.0.0.1:${server.address().port}/${basename(pagePath)}`, close: () => { server.close(); server.closeAllConnections(); } };
}

export const LOCAL_NAMES = ["127.0.0.1", "localhost"];

export class BrowserCommandTimeout extends Error {
  constructor(method, context, timeoutMs) {
    super(`${method} timed out after ${timeoutMs}ms during ${context}`);
    this.name = "BrowserCommandTimeout";
  }
}

export function withBrowserCommandDeadline(send, timeoutMs, context) {
  return async (method, params) => {
    const activeCheck = context();
    const command = method.startsWith("Input.") && params?.type ? `${method} (${params.type})` : method;
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new BrowserCommandTimeout(command, activeCheck, timeoutMs)), timeoutMs);
      });
      return await Promise.race([send(method, params), deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
}

export async function pageAt(page) {
  if (/^https?:\/\//.test(page)) return { folder: null, address: page, close: () => {} };
  return servePage(page);
}

async function talkTo(address, heard = () => {}) {
  const socket = new WebSocket(address);
  await new Promise((done) => (socket.onopen = done));
  let nextId = 0;
  const waiting = new Map();
  const tell = (method, params = {}) => socket.send(JSON.stringify({ id: ++nextId, method, params }));
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && waiting.has(message.id)) { waiting.get(message.id)(message); waiting.delete(message.id); }
    heard(message, tell);
  };
  const cdp = (method, params = {}) => new Promise((done, fail) => {
    const id = ++nextId;
    waiting.set(id, (message) => (message.error ? fail(new Error(method + ": " + message.error.message)) : done(message.result)));
    socket.send(JSON.stringify({ id, method, params }));
  });
  return { cdp, socket };
}

export async function openChrome(heard = () => {}, flags = []) {
  const profile = mkdtempSync(join(tmpdir(), "pony-chrome-"));
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", ...flags, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const port = await new Promise((done, fail) => {
    let seen = "";
    chrome.stderr.on("data", (chunk) => { seen += chunk; const hit = seen.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//); if (hit) done(hit[1]); });
    setTimeout(() => fail(new Error("Chrome did not start")), 20000);
  });
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  const { cdp, socket } = await talkTo(target.webSocketDebuggerUrl, heard);
  const close = async () => {
    socket.close();
    chrome.kill();
    await new Promise((done) => setTimeout(done, 300));
    rmSync(profile, { recursive: true, force: true });
  };
  return { cdp, close, port };
}

export async function tabOpenedAt(port, isTheTab) {
  for (let tries = 0; tries < 100; tries++) {
    const found = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((target) => target.type === "page" && isTheTab(target.url));
    if (found) {
      const { cdp, socket } = await talkTo(found.webSocketDebuggerUrl);
      return { cdp, leave: () => socket.close() };
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("The tab did not open");
}
