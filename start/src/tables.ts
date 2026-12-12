import type { Env } from "./env.ts";
import { Refused, WRITE_TO_US } from "./http.ts";
import { RESERVED, slugIsWellFormed } from "./asked.ts";
import type { Asked } from "./asked.ts";
import { unseal } from "./secrets.ts";
import { InnAnswered, addRoute, addressOf, dropRoute, dropRouteOf, joinLink, keepersInvitation, keepersLink, settleTheInn } from "./inn.ts";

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
  paused_letter_at: string | null;
  kept_at: string | null;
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
  open: string;
  keeper: string;
  claimedAt: string;
}

const TRIES_AT_A_CLAIM = 2;
const THE_TABLE_IS_AT_FAULT = new Set([401, 403, 404]);
const THE_NAME_IS_REFUSED = 400;
const ENDINGS_TO_SUGGEST = ["-inn", "-hall", "-house"];
const LONGEST_STEM = 26;
const NOT_CLAIMED = "slug = NULL, name = NULL, tint = NULL, keeper = NULL, email = NULL, email_hash = NULL, route_id = NULL, claimed_at = NULL";
const TRY_AGAIN = `Your inn didn't open just now. Try again in a minute, or ${WRITE_TO_US}.`;
export const STILL_OPENING = "Your inn is still being opened. Try again in a few minutes.";

export async function slugTaken(env: Env, slug: string, exceptFor = ""): Promise<boolean> {
  if (RESERVED.has(slug)) return true;
  const held = await env.DB.prepare("SELECT 1 AS held FROM tables WHERE slug = ? UNION ALL SELECT 1 AS held FROM queue WHERE slug = ? AND email_hash <> ? LIMIT 1").bind(slug, slug, exceptFor).first<{ held: number }>();
  return held !== null;
}

export async function freeSlugLike(env: Env, slug: string): Promise<string | null> {
  const stem = slug.slice(0, LONGEST_STEM).replace(/-+$/, "");
  for (const ending of ENDINGS_TO_SUGGEST) {
    const offered = stem + ending;
    if (slugIsWellFormed(offered) && !(await slugTaken(env, offered))) return offered;
  }
  return null;
}

export const tableOfEmail = (env: Env, emailHash: string): Promise<TableRow | null> =>
  env.DB.prepare("SELECT * FROM tables WHERE email_hash = ?").bind(emailHash).first<TableRow>();

export const faultOf = (trouble: unknown): string => (trouble instanceof Error ? trouble.message : "an unknown fault").slice(0, 300);

export const unclaim = (env: Env, worker: string, state: "ready" | "failed", fault: string | null) =>
  env.DB.prepare(`UPDATE tables SET state = ?, fault = ?, ${NOT_CLAIMED} WHERE worker = ? AND state = 'claiming'`).bind(state, fault, worker).run();

class TableTakenBack extends Error {}

async function takeAReadyTable(env: Env, opener: Opener, asked: Asked, claimedAt: string): Promise<TableRow | null> {
  try {
    return await env.DB.prepare(
      "UPDATE tables SET state = 'claiming', slug = ?, name = ?, tint = ?, keeper = ?, email = ?, email_hash = ?, claimed_at = ? WHERE worker = (SELECT worker FROM tables WHERE state = 'ready' ORDER BY filled_at, worker LIMIT 1) AND state = 'ready' RETURNING *",
    )
      .bind(asked.slug, asked.name, asked.tint, asked.keeper, opener.email, opener.emailHash, claimedAt)
      .first<TableRow>();
  } catch (trouble) {
    const fault = faultOf(trouble);
    if (fault.includes("tables.email_hash")) throw new Refused(409, STILL_OPENING, { opening: true });
    if (fault.includes("tables.slug")) throw new Refused(409, `${asked.slug} is taken.`, { taken: true });
    throw trouble;
  }
}

export async function claimReady(env: Env, opener: Opener, asked: Asked, now: Date): Promise<Opened | null> {
  const claimedAt = now.toISOString();
  for (let tried = 0; tried < TRIES_AT_A_CLAIM; tried++) {
    const table = await takeAReadyTable(env, opener, asked, claimedAt);
    if (!table) return null;
    let routeId = "";
    let routing = false;
    try {
      const token = await unseal(env.POOL_KEY, table.owner_token);
      await settleTheInn(table.address, token, { name: asked.name, tint: asked.tint });
      const code = await keepersInvitation(table.address, token, now);
      routing = true;
      routeId = await addRoute(env, asked.slug, table.worker);
      const kept = await env.DB.prepare("UPDATE tables SET state = 'claimed', route_id = ? WHERE worker = ? AND state = 'claiming' AND email_hash = ?").bind(routeId, table.worker, opener.emailHash).run();
      if (!kept.meta.changes) throw new TableTakenBack(`${table.worker} was taken back while it was being set`);
      return { slug: asked.slug, name: asked.name, address: addressOf(env, asked.slug), invitation: joinLink(env, asked.slug, code), open: keepersLink(env, asked.slug, code, asked.keeper), keeper: asked.keeper, claimedAt };
    } catch (trouble) {
      const fault = faultOf(trouble);
      console.error(`claim of ${table.worker} failed: ${fault}`);
      const unrouted = routeId ? dropRoute(env, routeId) : routing ? dropRouteOf(env, asked.slug, table.worker) : Promise.resolve();
      await unrouted.catch(() => console.error(`a route for ${asked.slug} may be left behind`));
      if (trouble instanceof TableTakenBack) throw new Refused(503, TRY_AGAIN);
      const tableAtFault = trouble instanceof InnAnswered && THE_TABLE_IS_AT_FAULT.has(trouble.status);
      await unclaim(env, table.worker, tableAtFault ? "failed" : "ready", tableAtFault ? fault : null);
      if (tableAtFault) continue;
      if (trouble instanceof InnAnswered && trouble.status === THE_NAME_IS_REFUSED) throw new Refused(400, "An inn can't take that name. Try another.", { field: "name" });
      throw new Refused(503, TRY_AGAIN);
    }
  }
  return null;
}

export async function queueFor(env: Env, opener: Opener, asked: Asked, now: Date): Promise<void> {
  await env.DB.prepare("INSERT INTO queue (email_hash, email, name, slug, tint, keeper, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (email_hash) DO UPDATE SET email = excluded.email, name = excluded.name, slug = excluded.slug, tint = excluded.tint, keeper = excluded.keeper")
    .bind(opener.emailHash, opener.email, asked.name, asked.slug, asked.tint, asked.keeper, now.toISOString())
    .run();
}

export const leaveTheQueue = (env: Env, emailHash: string) => env.DB.prepare("DELETE FROM queue WHERE email_hash = ?").bind(emailHash).run();

export async function newWayIn(env: Env, table: TableRow, now: Date): Promise<string | null> {
  if (!table.slug || (table.state !== "claimed" && table.state !== "paused")) return null;
  const token = await unseal(env.POOL_KEY, table.owner_token);
  return keepersLink(env, table.slug, await keepersInvitation(table.address, token, now), table.keeper || "");
}
