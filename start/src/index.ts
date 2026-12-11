import type { Env } from "./env.ts";
import { Refused, WRITE_TO_US, answer } from "./http.ts";
import { addressFree, claim, sendCode } from "./visitor.ts";
import { operate } from "./pool.ts";

const ADDRESS_DOOR = "/api/address/";

function corsFor(env: Env): Record<string, string> {
  return {
    "access-control-allow-origin": env.SITE_ORIGIN,
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

async function route(request: Request, env: Env, now: Date): Promise<Response> {
  const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  const method = request.method;
  if (path === "/pool" || path.startsWith("/pool/")) return operate(env, request, path, now);
  if (method === "POST" && path === "/api/code") return sendCode(env, request, now);
  if (method === "POST" && path === "/api/claim") return claim(env, request, now);
  if (method === "GET" && path.startsWith(ADDRESS_DOOR)) return addressFree(env, decodeURIComponent(path.slice(ADDRESS_DOOR.length)));
  return answer(404, { error: "not found" });
}

export async function handle(request: Request, env: Env, now: Date): Promise<Response> {
  const shared = new URL(request.url).pathname.startsWith("/api/");
  if (shared && request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsFor(env) });
  let response: Response;
  try {
    response = await route(request, env, now);
  } catch (trouble) {
    if (trouble instanceof Refused) response = answer(trouble.status, { error: trouble.message, ...trouble.extra });
    else {
      console.error("fault: " + (trouble instanceof Error ? trouble.message : "unknown"));
      response = answer(500, { error: `Something went wrong on our side. Try again, or ${WRITE_TO_US}.` });
    }
  }
  if (!shared) return response;
  for (const [name, value] of Object.entries(corsFor(env))) response.headers.set(name, value);
  return response;
}

export default {
  fetch: (request: Request, env: Env): Promise<Response> => handle(request, env, new Date()),
};
