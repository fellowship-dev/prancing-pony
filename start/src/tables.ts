import type { Env } from "./env.ts";
import { RESERVED } from "./asked.ts";
import type { Asked } from "./asked.ts";
import { unseal } from "./secrets.ts";
import { addRoute, addressOf, joinLink, keepersInvitation, settleTheInn } from "./inn.ts";

export interface TableRow {
  worker: string;
  address: string;
  inn: string;
  owner_token: string;
  files: string;
  state: string;
  filled_at: string;
  slug: string | null;
  old_slug: string | null;
  name: string | null;
  tint: string | null;
  keeper: string | null;
  email: string | null;
  email_hash: string | null;
  route_id: string | null;
  claimed_at: string | null;
  paused_at: string | null;
  deleted_at: string | null;
  freed_at: string | null;
  fault: string | null;
}

export interface Opener {
  email: string;
  emailHash: string;
}

export interface Opened {
  slug: string;
  name: string;
  address: string;
  invitation: string;
  code: string;
  keeper: string;
  claimedAt: string;
}

const TRIES_AT_A_CLAIM = 2;

export async function slugTaken(env: Env, slug: string): Promise<boolean> {
  if (RESERVED.has(slug)) return true;
  const held = await env.DB.prepare("SELECT 1 AS held FROM tables WHERE slug = ? UNION ALL SELECT 1 AS held FROM queue WHERE slug = ? LIMIT 1").bind(slug, slug).first<{ held: number }>();
  return held !== null;
}

export const tableOfEmail = (env: Env, emailHash: string): Promise<TableRow | null> =>
  env.DB.prepare("SELECT * FROM tables WHERE email_hash = ?").bind(emailHash).first<TableRow>();

async function takeAReadyTable(env: Env, opener: Opener, asked: Asked, claimedAt: string): Promise<TableRow | null> {
  return env.DB.prepare(
    "UPDATE tables SET state = 'claiming', slug = ?, name = ?, tint = ?, keeper = ?, email = ?, email_hash = ?, claimed_at = ? WHERE worker = (SELECT worker FROM tables WHERE state = 'ready' ORDER BY filled_at, worker LIMIT 1) AND state = 'ready' RETURNING *",
  )
    .bind(asked.slug, asked.name, asked.tint, asked.keeper, opener.email, opener.emailHash, claimedAt)
    .first<TableRow>();
}

async function setTheTable(env: Env, table: TableRow, asked: Asked, now: Date): Promise<{ routeId: string; code: string }> {
  const token = await unseal(env.POOL_KEY, table.owner_token);
  await settleTheInn(table.address, token, { name: asked.name, tint: asked.tint });
  const code = await keepersInvitation(table.address, token, now);
  const routeId = await addRoute(env, asked.slug, table.worker);
  return { routeId, code };
}

const faultOf = (trouble: unknown): string => (trouble instanceof Error ? trouble.message : "an unknown fault").slice(0, 300);

export async function claimReady(env: Env, opener: Opener, asked: Asked, now: Date): Promise<Opened | null> {
  const claimedAt = now.toISOString();
  for (let tried = 0; tried < TRIES_AT_A_CLAIM; tried++) {
    const table = await takeAReadyTable(env, opener, asked, claimedAt);
    if (!table) return null;
    try {
      const { routeId, code } = await setTheTable(env, table, asked, now);
      await env.DB.prepare("UPDATE tables SET state = 'claimed', route_id = ? WHERE worker = ?").bind(routeId, table.worker).run();
      return { slug: asked.slug, name: asked.name, address: addressOf(env, asked.slug), invitation: joinLink(env, asked.slug, code), code, keeper: asked.keeper, claimedAt };
    } catch (trouble) {
      const fault = faultOf(trouble);
      console.error(`claim of ${table.worker} failed: ${fault}`);
      await env.DB.prepare("UPDATE tables SET state = 'failed', fault = ?, slug = NULL, name = NULL, tint = NULL, keeper = NULL, email = NULL, email_hash = NULL, claimed_at = NULL WHERE worker = ?").bind(fault, table.worker).run();
    }
  }
  return null;
}

export async function queueFor(env: Env, opener: Opener, asked: Asked, now: Date): Promise<void> {
  await env.DB.prepare("INSERT OR REPLACE INTO queue (email_hash, email, name, slug, tint, keeper, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(opener.emailHash, opener.email, asked.name, asked.slug, asked.tint, asked.keeper, now.toISOString())
    .run();
}

export async function newWayIn(env: Env, table: TableRow, now: Date): Promise<string | null> {
  if (!table.slug || (table.state !== "claimed" && table.state !== "paused")) return null;
  const token = await unseal(env.POOL_KEY, table.owner_token);
  return joinLink(env, table.slug, await keepersInvitation(table.address, token, now));
}
