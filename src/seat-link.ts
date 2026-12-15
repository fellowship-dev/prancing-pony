import { ROOM_NAME } from "./chat/caller.ts";

const NAME = /^[a-z0-9_-]{1,24}$/;
const HOLDER = /^[a-z0-9_-]{1,64}$/;

function publicHttps(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 1024 || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && url.href === value && !url.username && !url.password && !url.hash &&
    !url.port && url.hostname.includes(".") && /[a-z]/.test(url.hostname);
}

export function seatLink(env: Env) {
  if (env.OAUTH !== "true" || !env.OAUTH_EXISTING_SEAT) return null;
  const fields = env.OAUTH_EXISTING_SEAT.split(",").map((field) => field.trim());
  if (fields.length !== 6) return null;
  const [client, redirect, label, recipient, room, sender] = fields;
  if (!publicHttps(client) || !publicHttps(redirect) || !HOLDER.test(label) ||
      !NAME.test(recipient) || !ROOM_NAME.test(room) || !NAME.test(sender.replace(/^@/, "")) || sender === recipient) return null;
  return { client, redirect, label, recipient, room, sender, binding: fields.join(",") };
}

export type SeatLink = NonNullable<ReturnType<typeof seatLink>>;
