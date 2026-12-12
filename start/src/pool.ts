import type { Env } from "./env.ts";
import { Refused, answer, bearerOf, bodyOf, textIn } from "./http.ts";
import { isTint } from "./asked.ts";
import { sameText, seal, unseal } from "./secrets.ts";
import { FREE_DAY, PAUSE_DAY, WARNING_DAYS, pausedLetter, queuedLetter, send } from "./mail.ts";
import type { Letter } from "./mail.ts";
import { addressOf, dropRoute, dropRouteOf, settleTheInn } from "./inn.ts";
import { claimReady, faultOf, leaveTheQueue, newWayIn, tableOfEmail, unclaim } from "./tables.ts";
import type { TableRow } from "./tables.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const STRANDED_AFTER_MS = 10 * 60 * 1000;
const WORKER = /^pony-[a-z0-9-]{3,40}$/;
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const OWNER_TOKEN = /^[0-9a-f]{64}$/;
export const FEW_READY = 3;

interface QueueRow {
  email_hash: string;
  email: string;
  name: string;
  slug: string;
  tint: string;
  keeper: string;
}

const daysSince = (from: string | null, now: Date): number => (from ? (now.getTime() - Date.parse(from)) / DAY_MS : 0);

const shown = (table: TableRow) => ({ worker: table.worker, state: table.state, slug: table.slug || table.old_slug, files: table.files, filled_at: table.filled_at, claimed_at: table.claimed_at, paused_at: table.paused_at, paused_letter_at: table.paused_letter_at, kept_at: table.kept_at, deleted_at: table.deleted_at, freed_at: table.freed_at, fault: table.fault });

const allTables = async (env: Env): Promise<TableRow[]> => (await env.DB.prepare("SELECT * FROM tables ORDER BY filled_at, worker").all<TableRow>()).results;

async function status(env: Env): Promise<Response> {
  const tables = await allTables(env);
  const queued = await env.DB.prepare("SELECT COUNT(*) AS queued FROM queue").first<{ queued: number }>();
  const ready = tables.filter((table) => table.state === "ready").length;
  return answer(200, { ready, few: ready < FEW_READY, queued: queued ? queued.queued : 0, tables: tables.map(shown) });
}

interface QueueServed {
  served: string[];
  not_served: string[];
}

async function letterForTheInnItHolds(env: Env, held: TableRow, now: Date): Promise<{ slug: string; letter: Letter }> {
  const link = await newWayIn(env, held, now);
  if (!link || !held.slug || !held.name || !held.claimed_at) throw new Error(`its email holds a table that is ${held.state}`);
  return { slug: held.slug, letter: queuedLetter(held.name, addressOf(env, held.slug), link, held.claimed_at) };
}

async function serveOne(env: Env, asked: QueueRow, now: Date): Promise<string | null> {
  const held = await tableOfEmail(env, asked.email_hash);
  let opening: { slug: string; letter: Letter };
  if (held) opening = await letterForTheInnItHolds(env, held, now);
  else {
    const opened = await claimReady(env, { email: asked.email, emailHash: asked.email_hash }, { name: asked.name, slug: asked.slug, tint: isTint(asked.tint) ? asked.tint : "hall", keeper: asked.keeper }, now);
    if (!opened) return null;
    opening = { slug: opened.slug, letter: queuedLetter(opened.name, opened.address, opened.open, opened.claimedAt) };
  }
  await send(env, asked.email, opening.letter);
  await leaveTheQueue(env, asked.email_hash);
  return opening.slug;
}

async function serveTheQueue(env: Env, now: Date): Promise<QueueServed> {
  const queue: QueueServed = { served: [], not_served: [] };
  const waiting = (await env.DB.prepare("SELECT * FROM queue ORDER BY asked_at").all<QueueRow>()).results;
  for (const asked of waiting) {
    try {
      const slug = await serveOne(env, asked, now);
      if (slug) queue.served.push(slug);
    } catch (trouble) {
      queue.not_served.push(`${asked.slug}: ${faultOf(trouble)}`);
    }
  }
  return queue;
}

async function register(env: Env, request: Request, now: Date): Promise<Response> {
  const body = await bodyOf(request);
  const worker = textIn(body, "worker");
  const address = textIn(body, "address").replace(/\/+$/, "");
  const inn = textIn(body, "inn");
  const ownerToken = textIn(body, "owner_token");
  const files = textIn(body, "files");
  if (!WORKER.test(worker)) throw new Refused(400, "worker is pony-<slug>");
  if (!env.WORKERS_SUBDOMAIN || address !== `https://${worker}.${env.WORKERS_SUBDOMAIN}.workers.dev`) throw new Refused(400, "address is the table's own workers.dev address: https://<worker>.<WORKERS_SUBDOMAIN>.workers.dev");
  if (!inn) throw new Refused(400, "inn is the table's inn id from /api/info");
  if (!OWNER_TOKEN.test(ownerToken)) throw new Refused(400, "owner_token is 64 hex characters");
  if (files && !BUCKET.test(files)) throw new Refused(400, "files is an R2 bucket name");
  const added = await env.DB.prepare("INSERT INTO tables (worker, address, inn, owner_token, files, state, filled_at) VALUES (?, ?, ?, ?, ?, 'ready', ?) ON CONFLICT (worker) DO NOTHING")
    .bind(worker, address, inn, await seal(env.POOL_KEY, ownerToken), files, now.toISOString())
    .run();
  if (!added.meta.changes) return answer(409, { error: `${worker} is already in the pool` });
  return answer(201, { worker, state: "ready", ...(await serveTheQueue(env, now)) });
}

interface Swept {
  paused: string[];
  to_delete: { worker: string; slug: string | null; files: string }[];
  freed: string[];
  reclaimed: string[];
  faults: string[];
}

const dueForDeletion = (table: TableRow, now: Date): boolean =>
  table.state === "paused" && !table.kept_at && table.paused_letter_at !== null && daysSince(table.paused_letter_at, now) >= WARNING_DAYS;

const stranded = (table: TableRow, now: Date): boolean => table.state === "claiming" && table.claimed_at !== null && now.getTime() - Date.parse(table.claimed_at) >= STRANDED_AFTER_MS;

async function pause(env: Env, table: TableRow, now: Date): Promise<void> {
  await settleTheInn(table.address, await unseal(env.POOL_KEY, table.owner_token), { paused: true });
  await env.DB.prepare("UPDATE tables SET state = 'paused', paused_at = ? WHERE worker = ?").bind(now.toISOString(), table.worker).run();
}

async function writeThatItRests(env: Env, table: TableRow, now: Date): Promise<void> {
  if (!table.email || !table.name || !table.slug) throw new Error("no email is kept for its paused letter");
  const writtenAt = now.toISOString();
  try {
    await send(env, table.email, pausedLetter(table.name, addressOf(env, table.slug), writtenAt));
  } catch (trouble) {
    throw new Error(`its paused letter was not sent, and the next sweep tries again (${faultOf(trouble)})`);
  }
  await env.DB.prepare("UPDATE tables SET paused_letter_at = ? WHERE worker = ?").bind(writtenAt, table.worker).run();
}

async function reclaim(env: Env, table: TableRow): Promise<void> {
  try {
    if (table.slug) await dropRouteOf(env, table.slug, table.worker);
  } catch (trouble) {
    await unclaim(env, table.worker, "failed", faultOf(trouble));
    throw new Error(`its unfinished claim was undone and it is set aside as failed (${faultOf(trouble)})`);
  }
  await unclaim(env, table.worker, "ready", null);
}

async function sweepOne(env: Env, table: TableRow, now: Date, dryRun: boolean, swept: Swept): Promise<void> {
  const name = table.slug || table.worker;
  if (table.kept_at) return;
  if (stranded(table, now)) {
    if (!dryRun) await reclaim(env, table);
    swept.reclaimed.push(table.worker);
  } else if (dueForDeletion(table, now)) swept.to_delete.push({ worker: table.worker, slug: table.slug, files: table.files });
  else if (table.state === "claimed" && daysSince(table.claimed_at, now) >= PAUSE_DAY) {
    if (!dryRun) await pause(env, table, now);
    swept.paused.push(name);
    if (!dryRun) await writeThatItRests(env, table, now);
  } else if (table.state === "paused" && !table.paused_letter_at) {
    if (!dryRun) await writeThatItRests(env, table, now);
  } else if (table.state === "deleted" && table.slug && daysSince(table.claimed_at, now) >= FREE_DAY) {
    if (!dryRun) await env.DB.prepare("UPDATE tables SET old_slug = slug, slug = NULL, freed_at = ? WHERE worker = ?").bind(now.toISOString(), table.worker).run();
    swept.freed.push(name);
  }
}

async function sweep(env: Env, request: Request, now: Date): Promise<Response> {
  const dryRun = (await bodyOf(request)).dry_run === true;
  const swept: Swept = { paused: [], to_delete: [], freed: [], reclaimed: [], faults: [] };
  for (const table of await allTables(env)) {
    try {
      await sweepOne(env, table, now, dryRun, swept);
    } catch (trouble) {
      swept.faults.push(`${table.slug || table.worker}: ${faultOf(trouble)}`);
    }
  }
  const queue: QueueServed = dryRun ? { served: [], not_served: [] } : await serveTheQueue(env, now);
  return answer(200, { dry_run: dryRun, ...swept, ...queue });
}

async function deleted(env: Env, request: Request, now: Date): Promise<Response> {
  const worker = textIn(await bodyOf(request), "worker");
  const table = await env.DB.prepare("SELECT * FROM tables WHERE worker = ?").bind(worker).first<TableRow>();
  if (!table) throw new Refused(404, `${worker} is not in the pool`);
  if (table.state === "deleted") return answer(200, { worker, state: "deleted", slug: table.slug });
  if (!dueForDeletion(table, now)) throw new Refused(409, `${worker} is ${table.state} and not due for deletion`);
  if (table.route_id) await dropRoute(env, table.route_id);
  await env.DB.prepare("UPDATE tables SET state = 'deleted', deleted_at = ?, owner_token = '', email = NULL, name = NULL, keeper = NULL, route_id = NULL WHERE worker = ?").bind(now.toISOString(), worker).run();
  return answer(200, { worker, state: "deleted", slug: table.slug });
}

async function keep(env: Env, request: Request, now: Date): Promise<Response> {
  const slug = textIn(await bodyOf(request), "slug");
  const table = slug ? await env.DB.prepare("SELECT * FROM tables WHERE slug = ? AND state IN ('claimed', 'paused')").bind(slug).first<TableRow>() : null;
  if (!table) throw new Refused(404, `no trial is open or paused at ${slug || "an address that was not given"}`);
  const resumed = table.state === "paused";
  if (resumed) await settleTheInn(table.address, await unseal(env.POOL_KEY, table.owner_token), { paused: false });
  await env.DB.prepare("UPDATE tables SET state = 'claimed', paused_at = NULL, paused_letter_at = NULL, kept_at = ? WHERE worker = ?").bind(now.toISOString(), table.worker).run();
  return answer(200, { slug, worker: table.worker, kept: true, resumed });
}

async function unkeep(env: Env, request: Request): Promise<Response> {
  const slug = textIn(await bodyOf(request), "slug");
  const letGo = await env.DB.prepare("UPDATE tables SET kept_at = NULL WHERE slug = ? AND kept_at IS NOT NULL AND state IN ('claimed', 'paused')").bind(slug).run();
  if (!letGo.meta.changes) throw new Refused(404, `no kept trial is at ${slug || "an address that was not given"}`);
  return answer(200, { slug, kept: false });
}

export async function operate(env: Env, request: Request, path: string, now: Date): Promise<Response> {
  if (!env.POOL_TOKEN || !sameText(bearerOf(request), env.POOL_TOKEN)) throw new Refused(401, "the pool answers only its operator");
  if (request.method === "GET" && path === "/pool") return status(env);
  if (request.method === "POST" && path === "/pool/tables") return register(env, request, now);
  if (request.method === "POST" && path === "/pool/sweep") return sweep(env, request, now);
  if (request.method === "POST" && path === "/pool/deleted") return deleted(env, request, now);
  if (request.method === "POST" && path === "/pool/keep") return keep(env, request, now);
  if (request.method === "POST" && path === "/pool/unkeep") return unkeep(env, request);
  throw new Refused(404, "not found");
}
