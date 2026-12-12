import type { Env } from "./env.ts";
import { readJson } from "./http.ts";
import type { Tint } from "./asked.ts";

export const INN_SETTINGS_DOOR = "/api/inn";
export const INVITES_DOOR = "/api/invites";
export const KEEPER_TAGS = ["moderator", "human"];
export const INVITATION_MINUTES = 7 * 24 * 60;
export const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";

export interface InnSettings {
  name?: string;
  tint?: Tint;
  paused?: boolean;
}

export class InnAnswered extends Error {
  readonly status: number;

  constructor(status: number, door: string) {
    super(`the inn answered ${status} to POST ${door}`);
    this.status = status;
  }
}

const asInnkeeper = (token: string): Record<string, string> => ({ authorization: "Bearer " + token, "content-type": "application/json" });

export async function settleTheInn(address: string, token: string, settings: InnSettings): Promise<void> {
  const answered = await fetch(address + INN_SETTINGS_DOOR, { method: "POST", headers: asInnkeeper(token), body: JSON.stringify(settings) });
  if (answered.status !== 200) throw new InnAnswered(answered.status, INN_SETTINGS_DOOR);
}

export async function keepersInvitation(address: string, token: string, madeAt: Date): Promise<string> {
  const label = "keeper-" + madeAt.getTime().toString(36);
  const answered = await fetch(address + INVITES_DOOR, { method: "POST", headers: asInnkeeper(token), body: JSON.stringify({ label, minutes: INVITATION_MINUTES, uses: 1, tags: KEEPER_TAGS }) });
  const data = await readJson(answered);
  const link = typeof data.link === "string" ? data.link : "";
  const carried = Array.isArray(data.tags) ? data.tags : [];
  if (answered.status !== 201 || !link.includes("/join/")) throw new InnAnswered(answered.status, INVITES_DOOR);
  if (!KEEPER_TAGS.every((tag) => carried.includes(tag))) throw new Error("the inn made an invitation without the keeper's tags");
  return link.slice(link.lastIndexOf("/join/") + "/join/".length);
}

const routesOf = (env: Env): string => `${CLOUDFLARE_API}/zones/${env.ZONE_ID}/workers/routes`;
const asRoutesHolder = (env: Env): Record<string, string> => ({ authorization: "Bearer " + env.ROUTES_TOKEN, "content-type": "application/json" });

const patternOf = (env: Env, slug: string): string => `${slug}.${env.ZONE}/*`;

export async function addRoute(env: Env, slug: string, worker: string): Promise<string> {
  const answered = await fetch(routesOf(env), { method: "POST", headers: asRoutesHolder(env), body: JSON.stringify({ pattern: patternOf(env, slug), script: worker }) });
  const result = (await readJson(answered)).result;
  const id = result && typeof result === "object" && "id" in result && typeof result.id === "string" ? result.id : "";
  if (!answered.ok || !id) throw new Error(`Cloudflare answered ${answered.status} to the route for ${slug}`);
  return id;
}

export async function dropRoute(env: Env, routeId: string): Promise<void> {
  const answered = await fetch(`${routesOf(env)}/${routeId}`, { method: "DELETE", headers: asRoutesHolder(env) });
  if (!answered.ok && answered.status !== 404) throw new Error(`Cloudflare answered ${answered.status} to removing route ${routeId}`);
}

export async function dropRouteOf(env: Env, slug: string, worker: string): Promise<void> {
  const answered = await fetch(routesOf(env), { headers: asRoutesHolder(env) });
  const listed = (await readJson(answered)).result;
  if (!answered.ok || !Array.isArray(listed)) throw new Error(`Cloudflare answered ${answered.status} to the list of routes`);
  for (const route of listed as { id?: unknown; pattern?: unknown; script?: unknown }[]) {
    if (route && route.pattern === patternOf(env, slug) && route.script === worker && typeof route.id === "string") await dropRoute(env, route.id);
  }
}

export const addressOf = (env: Env, slug: string): string => `https://${slug}.${env.ZONE}`;
export const keepersLink = (env: Env, slug: string, code: string, keeper: string): string =>
  `${addressOf(env, slug)}/#keeper=${code}${keeper ? "&name=" + encodeURIComponent(keeper) : ""}`;
export const joinLink = (env: Env, slug: string, code: string): string => `${addressOf(env, slug)}/join/${code}`;
