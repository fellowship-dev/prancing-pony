import type { Env, Waits } from "./env.ts";
import { Refused, WRITE_TO_US, answer } from "./http.ts";
import { addressFree, check, claim, sendCode } from "./visitor.ts";
import { operate } from "./pool.ts";

const DOORS = "/api/start";
const ADDRESS_DOOR = "/address/";

function slugAsked(written: string): string {
  try {
    return decodeURIComponent(written);
  } catch {
    throw new Refused(400, "An address is 3 to 32 lowercase letters, digits and single hyphens.");
  }
}

async function route(request: Request, env: Env, now: Date): Promise<Response> {
  const asked = new URL(request.url).pathname.replace(/\/+$/, "");
  if (!asked.startsWith(DOORS + "/")) return answer(404, { error: "not found" });
  const path = asked.slice(DOORS.length);
  const method = request.method;
  if (path === "/pool" || path.startsWith("/pool/")) return operate(env, request, path, now);
  if (method === "POST" && path === "/code") return sendCode(env, request, now);
  if (method === "POST" && path === "/check") return check(env, request, now);
  if (method === "POST" && path === "/claim") return claim(env, request, now);
  if (method === "GET" && path.startsWith(ADDRESS_DOOR)) return addressFree(env, slugAsked(path.slice(ADDRESS_DOOR.length)));
  return answer(404, { error: "not found" });
}

export async function handle(request: Request, env: Env, now: Date): Promise<Response> {
  try {
    return await route(request, env, now);
  } catch (trouble) {
    if (trouble instanceof Refused) return answer(trouble.status, { error: trouble.message, ...trouble.extra });
    console.error("fault: " + (trouble instanceof Error ? trouble.message : "unknown"));
    return answer(500, { error: `Something went wrong on our side. Try again, or ${WRITE_TO_US}.` });
  }
}

export default {
  fetch(request: Request, env: Env, waits: Waits): Promise<Response> {
    const answered = handle(request, env, new Date());
    waits.waitUntil(answered);
    return answered;
  },
};
