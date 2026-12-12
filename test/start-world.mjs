import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { handle } from "../start/src/index.ts";

export const POOL_TOKEN = "made-up-pool-token-for-the-tests";
export const ROUTES_TOKEN = "made-up-routes-token-for-the-tests";
export const POOL_KEY = "ab".repeat(32);
export const ZONE_ID = "made-up-zone";
export const DAY_MS = 24 * 60 * 60 * 1000;
export const NOON = new Date("2026-12-12T15:00:00.000Z");
export const tableOwnerToken = (at) => String(at).padStart(2, "0").repeat(32);
export const tableAddress = (at) => `https://pony-table-${at}.example.workers.dev`;
export const ROUTES = `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/workers/routes`;

const MIGRATION = readFileSync(new URL("../start/migrations/0001_start.sql", import.meta.url), "utf8");

function d1Over(db, world) {
  const unlessMadeToFail = (sql) => {
    if (world.sqlFails && world.sqlFails(sql)) throw new Error("made to fail: " + sql);
  };
  const statement = (sql, values = []) => ({
    bind: (...given) => statement(sql, given),
    first: async () => {
      unlessMadeToFail(sql);
      const row = db.prepare(sql).get(...values);
      return row ? { ...row } : null;
    },
    run: async () => {
      unlessMadeToFail(sql);
      return { meta: { changes: Number(db.prepare(sql).run(...values).changes) } };
    },
    all: async () => {
      unlessMadeToFail(sql);
      return { results: db.prepare(sql).all(...values).map((row) => ({ ...row })) };
    },
  });
  return { prepare: (sql) => statement(sql) };
}

export function startWorld({ inn = () => null, mailFails = null, routeFails = false } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(MIGRATION);
  const world = {
    db,
    letters: [],
    asked: [],
    routeIds: 0,
    routes: [],
    mailFails,
    sqlFails: null,
    env: {
      EMAIL: {
        send: async (mail) => {
          if (world.mailFails) throw Object.assign(new Error("not sent"), { code: world.mailFails });
          world.letters.push(mail);
          return { messageId: "m" + world.letters.length };
        },
      },
      START_PAGE: "https://prancingpony.chat/start",
      ZONE: "prancingpony.chat",
      ZONE_ID,
      WORKERS_SUBDOMAIN: "example",
      TURNSTILE_OFF: "true",
      MAIL_FROM: "noreply@app.prancingpony.chat",
      MAIL_REPLY_TO: "hello@prancingpony.chat",
      CODE_KEY: "made-up-code-key",
      POOL_KEY,
      POOL_TOKEN,
      ROUTES_TOKEN,
    },
  };
  world.env.DB = d1Over(db, world);
  world.fetch = async (address, options = {}) => {
    const body = typeof options.body === "string" ? JSON.parse(options.body) : null;
    world.asked.push({ address, method: options.method || "GET", authorization: (options.headers || {}).authorization, body });
    const made = await inn(address, options, body);
    if (made) return made;
    const method = options.method || "GET";
    if (address === ROUTES && method === "GET") return Response.json({ success: true, result: world.routes });
    if (address === ROUTES && world.routeFails) return Response.json({ success: false, errors: [{ code: 10020 }] }, { status: 409 });
    if (address === ROUTES && world.routeLost) {
      world.routes.push({ id: "route-" + ++world.routeIds, pattern: body.pattern, script: body.script });
      return Response.json({ success: false }, { status: 500 });
    }
    if (address === ROUTES) {
      world.routes.push({ id: "route-" + ++world.routeIds, pattern: body.pattern, script: body.script });
      return Response.json({ success: true, result: world.routes.at(-1) });
    }
    if (address.startsWith(ROUTES + "/")) {
      world.routes = world.routes.filter(({ id }) => ROUTES + "/" + id !== address);
      return Response.json({ success: true });
    }
    if (address.endsWith("/api/inn")) return Response.json({ ok: true });
    if (address.endsWith("/api/invites")) return Response.json({ link: address.replace("/api/invites", "/join/") + "code" + world.asked.length, tags: body.tags }, { status: 201 });
    return Response.json({ error: "not found" }, { status: 404 });
  };
  world.routeFails = routeFails;
  let underway = 0;
  let saved;
  world.during = async (work) => {
    if (underway++ === 0) {
      saved = globalThis.fetch;
      globalThis.fetch = world.fetch;
    }
    try {
      return await work();
    } finally {
      if (--underway === 0) globalThis.fetch = saved;
    }
  };
  world.call = async (method, path, body, { token, now = NOON, ip = "203.0.113.9", type = "application/json" } = {}) => {
    return world.during(async () => {
      const response = await handle(new Request("https://prancingpony.chat" + path, {
        method,
        headers: { ...(type ? { "content-type": type } : {}), "cf-connecting-ip": ip, ...(token ? { authorization: "Bearer " + token } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }), world.env, now);
      return { status: response.status, data: await response.json().catch(() => null), headers: response.headers };
    });
  };
  world.fill = async (count, now = NOON) => {
    for (let at = 1; at <= count; at++) {
      await world.call("POST", "/api/start/pool/tables", { worker: `pony-table-${at}`, address: tableAddress(at), inn: `inn_${at}`, owner_token: tableOwnerToken(at), files: `pony-table-${at}-files` }, { token: POOL_TOKEN, now: new Date(now.getTime() + at) });
    }
  };
  world.codeFor = async (email, now = NOON) => {
    const answered = await world.call("POST", "/api/start/code", { email }, { now });
    if (answered.status !== 202) throw new Error("no code: " + JSON.stringify(answered.data));
    return world.letters.at(-1).subject.replace("Your code: ", "");
  };
  world.rows = (sql) => db.prepare(sql).all().map((row) => ({ ...row }));
  return world;
}

export const ACME = { name: "Acme Inn", slug: "acme", tint: "moss", keeper: "Max" };
