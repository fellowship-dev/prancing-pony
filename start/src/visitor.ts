import type { Env } from "./env.ts";
import { Refused, WRITE_TO_US, answer, bodyOf, readJson, textIn } from "./http.ts";
import type { Fields } from "./http.ts";
import { askedIn, emailIn, slugIsWellFormed } from "./asked.ts";
import { keyed, sameText, sixDigits } from "./secrets.ts";
import { CODE_MINUTES, DAILY_LIMIT, MailNotSent, againLetter, codeLetter, openLetter, send } from "./mail.ts";
import { STILL_OPENING, claimReady, freeSlugLike, leaveTheQueue, newWayIn, queueFor, slugTaken, tableOfEmail } from "./tables.ts";
import type { Opener } from "./tables.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const CODES_AN_HOUR_PER_EMAIL = 3;
export const CODES_AN_HOUR_PER_NETWORK = 5;
export const CODES_A_DAY_WHEN_UNSET = 200;
export const WRONG_CODES_A_DAY = 5;
const TURNSTILE = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const GROUPS_IN_AN_IPV6_ADDRESS = 8;
const GROUPS_THAT_NAME_ITS_NETWORK = 4;

const LET_A_CODE_OUT = [
  "INSERT INTO knocks (kind, who, at)",
  "SELECT kind, who, ? FROM (SELECT 'send' AS kind, ? AS who UNION ALL SELECT 'network', ? UNION ALL SELECT 'all', 'codes')",
  "WHERE (SELECT COUNT(*) FROM knocks WHERE kind = 'send' AND who = ? AND at > ?) < ?",
  "AND (SELECT COUNT(*) FROM knocks WHERE kind = 'network' AND who = ? AND at > ?) < ?",
  "AND (SELECT COUNT(*) FROM knocks WHERE kind = 'all' AND who = 'codes' AND at > ?) < ?",
].join(" ");

const TAKE_A_TRY = "INSERT INTO knocks (kind, who, at) SELECT 'wrong', ?, ? WHERE (SELECT COUNT(*) FROM knocks WHERE kind = 'wrong' AND who = ? AND at > ?) < ? RETURNING rowid AS slot";

const emailHashOf = (env: Env, kept: string): Promise<string> => keyed(env.CODE_KEY, "email:" + kept);
const codeHashOf = (env: Env, emailHash: string, code: string): Promise<string> => keyed(env.CODE_KEY, "code:" + emailHash + ":" + code);

export function networkOf(address: string): string {
  if (!address.includes(":")) return address;
  const [front, back = ""] = address.toLowerCase().split("::");
  const before = front ? front.split(":") : [];
  const after = back ? back.split(":") : [];
  const between: string[] = address.includes("::") ? new Array<string>(Math.max(0, GROUPS_IN_AN_IPV6_ADDRESS - before.length - after.length)).fill("0") : [];
  return [...before, ...between, ...after].slice(0, GROUPS_THAT_NAME_ITS_NETWORK).map((group) => group.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

export function codesADay(env: Env): number {
  const set = Number(env.CODES_A_DAY);
  return env.CODES_A_DAY && Number.isInteger(set) && set >= 0 ? set : CODES_A_DAY_WHEN_UNSET;
}

async function checkTurnstile(env: Env, body: Fields, request: Request): Promise<void> {
  if (!env.TURNSTILE_SECRET) {
    if (env.TURNSTILE_OFF === "true") return;
    console.error("no code is sent: TURNSTILE_SECRET is not set and TURNSTILE_OFF is not true");
    throw new Refused(503, `Opening an inn isn't possible just now. Try again later, or ${WRITE_TO_US}.`);
  }
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", textIn(body, "turnstile"));
  form.append("remoteip", request.headers.get("cf-connecting-ip") || "");
  const verdict = await readJson(await fetch(TURNSTILE, { method: "POST", body: form }));
  if (verdict.success !== true) throw new Refused(403, "We couldn't tell you're a person. Reload the page and try again.");
}

export async function sendCode(env: Env, request: Request, now: Date): Promise<Response> {
  const body = await bodyOf(request);
  const email = emailIn(body);
  await checkTurnstile(env, body, request);
  const at = now.getTime();
  const emailHash = await emailHashOf(env, email.kept);
  const network = await keyed(env.CODE_KEY, "network:" + networkOf(request.headers.get("cf-connecting-ip") || "unknown") + ":" + now.toISOString().slice(0, 10));
  await env.DB.prepare("DELETE FROM knocks WHERE at < ?").bind(at - DAY_MS).run();
  const ceiling = codesADay(env);
  const letOut = await env.DB.prepare(LET_A_CODE_OUT)
    .bind(at, emailHash, network, emailHash, at - HOUR_MS, CODES_AN_HOUR_PER_EMAIL, network, at - HOUR_MS, CODES_AN_HOUR_PER_NETWORK, at - DAY_MS, ceiling)
    .run();
  if (!letOut.meta.changes) {
    const today = await env.DB.prepare("SELECT COUNT(*) AS sent FROM knocks WHERE kind = 'all' AND who = 'codes' AND at > ?").bind(at - DAY_MS).first<{ sent: number }>();
    if (today && today.sent >= ceiling) throw new Refused(503, `We've sent all the codes we can today. Try again tomorrow, or ${WRITE_TO_US}.`);
    throw new Refused(429, `That's a lot of codes in an hour. Try again later, or ${WRITE_TO_US}.`);
  }
  const code = sixDigits();
  await env.DB.prepare("INSERT OR REPLACE INTO codes (email_hash, code_hash, expires_at) VALUES (?, ?, ?)").bind(emailHash, await codeHashOf(env, emailHash, code), at + CODE_MINUTES * 60 * 1000).run();
  try {
    await send(env, email.typed, codeLetter(code));
  } catch (trouble) {
    if (!(trouble instanceof MailNotSent)) throw trouble;
    console.error("a code was not sent: " + trouble.code);
    const busy = trouble.code === DAILY_LIMIT ? "We've sent all the email we can today." : "Our email didn't go out.";
    throw new Refused(503, `${busy} Try again in a while, or ${WRITE_TO_US}.`);
  }
  return answer(202, { sent: true, to: email.typed, minutes: CODE_MINUTES });
}

async function codeIsRight(env: Env, emailHash: string, given: string, now: Date): Promise<void> {
  const at = now.getTime();
  const taken = await env.DB.prepare(TAKE_A_TRY).bind(emailHash, at, emailHash, at - DAY_MS, WRONG_CODES_A_DAY).first<{ slot: number }>();
  if (!taken) throw new Refused(429, `Too many tries today. Try again tomorrow, or ${WRITE_TO_US}.`);
  const giveTheTryBack = () => env.DB.prepare("DELETE FROM knocks WHERE rowid = ?").bind(taken.slot).run();
  const kept = await env.DB.prepare("SELECT code_hash, expires_at FROM codes WHERE email_hash = ?").bind(emailHash).first<{ code_hash: string; expires_at: number }>();
  if (!kept || kept.expires_at < at) {
    await giveTheTryBack();
    throw new Refused(401, "That code has run out. Ask for a new one.", { expired: true });
  }
  if (!/^\d{6}$/.test(given) || !sameText(kept.code_hash, await codeHashOf(env, emailHash, given))) throw new Refused(401, "That code doesn't match. Try again.");
  await giveTheTryBack();
}

async function mailQuietly(env: Env, to: string, letter: { subject: string; text: string }): Promise<boolean> {
  try {
    await send(env, to, letter);
    return true;
  } catch (trouble) {
    console.error("a letter was not sent: " + (trouble instanceof MailNotSent ? trouble.code : "unknown"));
    return false;
  }
}

export async function check(env: Env, request: Request, now: Date): Promise<Response> {
  const body = await bodyOf(request);
  const email = emailIn(body);
  await codeIsRight(env, await emailHashOf(env, email.kept), textIn(body, "code"), now);
  return answer(200, { ok: true });
}

const takenAnswer = async (env: Env, slug: string): Promise<Fields> => {
  const suggestion = await freeSlugLike(env, slug);
  return suggestion ? { suggestion } : {};
};

export async function claim(env: Env, request: Request, now: Date): Promise<Response> {
  const body = await bodyOf(request);
  const email = emailIn(body);
  const asked = askedIn(body);
  const emailHash = await emailHashOf(env, email.kept);
  await codeIsRight(env, emailHash, textIn(body, "code"), now);
  const spendTheCode = () => env.DB.prepare("DELETE FROM codes WHERE email_hash = ?").bind(emailHash).run();
  const held = await tableOfEmail(env, emailHash);
  if (held && held.state === "claiming") throw new Refused(409, STILL_OPENING, { opening: true });
  if (held) {
    await spendTheCode();
    const invitation = await newWayIn(env, held, now).catch(() => null);
    const sent = invitation && held.name && held.email ? await mailQuietly(env, held.email, againLetter(held.name, invitation)) : false;
    return answer(409, { again: true, error: sent ? `${email.typed} already keeps ${held.name}. We've sent you a new way in.` : `${email.typed} already had a trial. To talk about it, ${WRITE_TO_US}.` });
  }
  if (await slugTaken(env, asked.slug, emailHash)) return answer(409, { taken: true, error: `${asked.slug} is taken.`, ...(await takenAnswer(env, asked.slug)) });
  const opener: Opener = { email: email.typed, emailHash };
  const opened = await claimReady(env, opener, asked, now);
  await spendTheCode();
  if (!opened) {
    await queueFor(env, opener, asked, now);
    return answer(202, { queued: true, slug: asked.slug, message: "We're setting more tables. Your inn opens within the day and we'll email you the moment it does." });
  }
  await leaveTheQueue(env, emailHash);
  await mailQuietly(env, email.typed, openLetter(opened.name, opened.address, opened.claimedAt, env.START_PAGE));
  return answer(201, { slug: opened.slug, name: opened.name, address: opened.address, invitation: opened.invitation, open: `${opened.address}/#keeper=${opened.code}`, keeper: opened.keeper });
}

export async function addressFree(env: Env, slug: string): Promise<Response> {
  if (!slugIsWellFormed(slug)) return answer(200, { slug, free: false, error: "An address is 3 to 32 lowercase letters, digits and single hyphens." });
  if (!(await slugTaken(env, slug))) return answer(200, { slug, free: true });
  return answer(200, { slug, free: false, ...(await takenAnswer(env, slug)) });
}
