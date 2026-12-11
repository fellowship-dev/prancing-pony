import type { Env } from "./env.ts";
import { Refused, answer, bearerOf, bodyOf, textIn } from "./http.ts";
import { isTint } from "./asked.ts";
import { sameText, seal, unseal } from "./secrets.ts";
import { DELETE_DAY, FREE_DAY, PAUSE_DAY, pausedLetter, queuedLetter, send } from "./mail.ts";
import { addressOf, dropRoute, settleTheInn } from "./inn.ts";
import { claimReady } from "./tables.ts";
import type { TableRow } from "./tables.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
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

const shown = (table: TableRow) => ({ worker: table.worker, state: table.state, slug: table.slug || table.old_slug, files: table.files, filled_at: table.filled_at, claimed_at: table.claimed_at, paused_at: table.paused_at, deleted_at: table.deleted_at, freed_at: table.freed_at, fault: table.fault });

const allTables = async (env: Env): Promise<TableRow[]> => (await env.DB.prepare("SELECT * FROM tables ORDER BY filled_at, worker").all<TableRow>()).results;

async function status(env: Env): Promise<Response> {
  const tables = await allTables(env);
  const queued = await env.DB.prepare("SELECT COUNT(*) AS queued FROM queue").first<{ queued: number }>();
  const ready = tables.filter((table) => table.state === "ready").length;
  return answer(200, { ready, few: ready < FEW_READY, queued: queued ? queued.queued : 0, tables: tables.map(shown) });
}

async function serveTheQueue(env: Env, now: Date): Promise<string[]> {
  const served: string[] = [];
  const waiting = (await env.DB.prepare("SELECT * FROM queue ORDER BY asked_at").all<QueueRow>()).results;
  for (const asked of waiting) {
    const opened = await claimReady(env, { email: asked.email, emailHash: asked.email_hash }, { name: asked.name, slug: asked.slug, tint: isTint(asked.tint) ? asked.tint : "hall", keeper: asked.keeper }, now);
    if (!opened) break;
    await env.DB.prepare("DELETE FROM queue WHERE email_hash = ?").bind(asked.email_hash).run();
    served.push(opened.slug);
    try {
      await send(env, asked.email, queuedLetter(opened.name, opened.address, opened.invitation, opened.claimedAt));
    } catch {
      console.error(`the letter for ${opened.slug} was not sent`);
    }
  }
  return served;
}

async function register(env: Env, request: Request, now: Date): Promise<Response> {
  const body = await bodyOf(request);
  const worker = textIn(body, "worker");
  const address = textIn(body, "address").replace(/\/+$/, "");
  const inn = textIn(body, "inn");
  const ownerToken = textIn(body, "owner_token");
  const files = textIn(body, "files");
  if (!WORKER.test(worker)) throw new Refused(400, "worker is pony-<slug>");
  if (!address.startsWith("https://")) throw new Refused(400, "address is the table's https address");
  if (!inn) throw new Refused(400, "inn is the table's inn id from /api/info");
  if (!OWNER_TOKEN.test(ownerToken)) throw new Refused(400, "owner_token is 64 hex characters");
  if (files && !BUCKET.test(files)) throw new Refused(400, "files is an R2 bucket name");
  const added = await env.DB.prepare("INSERT INTO tables (worker, address, inn, owner_token, files, state, filled_at) VALUES (?, ?, ?, ?, ?, 'ready', ?) ON CONFLICT (worker) DO NOTHING")
    .bind(worker, address, inn, await seal(env.POOL_KEY, ownerToken), files, now.toISOString())
    .run();
  if (!added.meta.changes) return answer(409, { error: `${worker} is already in the pool` });
  return answer(201, { worker, state: "ready", served: await serveTheQueue(env, now) });
}

interface Swept {
  paused: string[];
  to_delete: { worker: string; slug: string | null; files: string }[];
  freed: string[];
  faults: string[];
}

const dueForDeletion = (table: TableRow, now: Date): boolean => (table.state === "claimed" || table.state === "paused") && daysSince(table.claimed_at, now) >= DELETE_DAY;

async function pause(env: Env, table: TableRow, now: Date): Promise<void> {
  await settleTheInn(table.address, await unseal(env.POOL_KEY, table.owner_token), { paused: true });
  await env.DB.prepare("UPDATE tables SET state = 'paused', paused_at = ? WHERE worker = ?").bind(now.toISOString(), table.worker).run();
  if (table.email && table.name && table.slug && table.claimed_at) await send(env, table.email, pausedLetter(table.name, addressOf(env, table.slug), table.claimed_at)).catch(() => console.error(`the paused letter for ${table.slug} was not sent`));
}

async function sweep(env: Env, request: Request, now: Date): Promise<Response> {
  const dryRun = (await bodyOf(request)).dry_run === true;
  const swept: Swept = { paused: [], to_delete: [], freed: [], faults: [] };
  for (const table of await allTables(env)) {
    const name = table.slug || table.worker;
    if (dueForDeletion(table, now)) swept.to_delete.push({ worker: table.worker, slug: table.slug, files: table.files });
    else if (table.state === "claimed" && daysSince(table.claimed_at, now) >= PAUSE_DAY) {
      try {
        if (!dryRun) await pause(env, table, now);
        swept.paused.push(name);
      } catch (trouble) {
        swept.faults.push(`${name} was not paused: ${trouble instanceof Error ? trouble.message : "unknown"}`);
      }
    } else if (table.state === "deleted" && table.slug && daysSince(table.claimed_at, now) >= FREE_DAY) {
      if (!dryRun) await env.DB.prepare("UPDATE tables SET old_slug = slug, slug = NULL, freed_at = ? WHERE worker = ?").bind(now.toISOString(), table.worker).run();
      swept.freed.push(name);
    }
  }
  return answer(200, { dry_run: dryRun, ...swept });
}

async function deleted(env: Env, request: Request, now: Date): Promise<Response> {
  const worker = textIn(await bodyOf(request), "worker");
  const table = await env.DB.prepare("SELECT * FROM tables WHERE worker = ?").bind(worker).first<TableRow>();
  if (!table) throw new Refused(404, `${worker} is not in the pool`);
  if (table.state === "deleted") return answer(200, { worker, state: "deleted", slug: table.slug });
  if (!dueForDeletion(table, now)) throw new Refused(409, `${worker} is ${table.state} and not due for deletion`);
  if (table.route_id) await dropRoute(env, table.route_id);
  await env.DB.prepare("UPDATE tables SET state = 'deleted', deleted_at = ?, owner_token = '', email = NULL, route_id = NULL WHERE worker = ?").bind(now.toISOString(), worker).run();
  return answer(200, { worker, state: "deleted", slug: table.slug });
}

export async function operate(env: Env, request: Request, path: string, now: Date): Promise<Response> {
  if (!env.POOL_TOKEN || !sameText(bearerOf(request), env.POOL_TOKEN)) throw new Refused(401, "the pool answers only its operator");
  if (request.method === "GET" && path === "/pool") return status(env);
  if (request.method === "POST" && path === "/pool/tables") return register(env, request, now);
  if (request.method === "POST" && path === "/pool/sweep") return sweep(env, request, now);
  if (request.method === "POST" && path === "/pool/deleted") return deleted(env, request, now);
  throw new Refused(404, "not found");
}
