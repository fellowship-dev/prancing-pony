import type { Env } from "./env.ts";
import { Refused, WRITE_TO_US, answer, bodyOf, readJson, textIn } from "./http.ts";
import type { Fields } from "./http.ts";
import { askedIn, emailIn, slugIsWellFormed } from "./asked.ts";
import { keyed, sameText, sixDigits } from "./secrets.ts";
import { CODE_MINUTES, DAILY_LIMIT, MailNotSent, againLetter, codeLetter, openLetter, send } from "./mail.ts";
import { claimReady, newWayIn, queueFor, slugTaken, tableOfEmail } from "./tables.ts";
import type { Opener } from "./tables.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const CODES_AN_HOUR_PER_EMAIL = 3;
export const CODES_AN_HOUR_PER_NETWORK = 5;
export const WRONG_CODES_A_DAY = 5;
const TURNSTILE = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

interface CodeRow {
  code_hash: string;
  expires_at: number;
  tries: number;
}

const emailHashOf = (env: Env, kept: string): Promise<string> => keyed(env.CODE_KEY, "email:" + kept);
const codeHashOf = (env: Env, emailHash: string, code: string): Promise<string> => keyed(env.CODE_KEY, "code:" + emailHash + ":" + code);

async function knocksSince(env: Env, kind: string, who: string, since: number): Promise<number> {
  const counted = await env.DB.prepare("SELECT COUNT(*) AS knocks FROM knocks WHERE kind = ? AND who = ? AND at > ?").bind(kind, who, since).first<{ knocks: number }>();
  return counted ? counted.knocks : 0;
}

const knock = (env: Env, kind: string, who: string, at: number) => env.DB.prepare("INSERT INTO knocks (kind, who, at) VALUES (?, ?, ?)").bind(kind, who, at).run();

async function checkTurnstile(env: Env, body: Fields, request: Request): Promise<void> {
  if (!env.TURNSTILE_SECRET) return;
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
  const network = await keyed(env.CODE_KEY, "network:" + (request.headers.get("cf-connecting-ip") || "unknown") + ":" + now.toISOString().slice(0, 10));
  await env.DB.prepare("DELETE FROM knocks WHERE at < ?").bind(at - DAY_MS).run();
  const tooMany = (await knocksSince(env, "send", emailHash, at - HOUR_MS)) >= CODES_AN_HOUR_PER_EMAIL || (await knocksSince(env, "network", network, at - HOUR_MS)) >= CODES_AN_HOUR_PER_NETWORK;
  if (tooMany) throw new Refused(429, `That's a lot of codes in an hour. Try again later, or ${WRITE_TO_US}.`);
  const code = sixDigits();
  await env.DB.prepare("INSERT OR REPLACE INTO codes (email_hash, code_hash, expires_at, tries) VALUES (?, ?, ?, 0)").bind(emailHash, await codeHashOf(env, emailHash, code), at + CODE_MINUTES * 60 * 1000).run();
  await knock(env, "send", emailHash, at);
  await knock(env, "network", network, at);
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
  if ((await knocksSince(env, "wrong", emailHash, at - DAY_MS)) >= WRONG_CODES_A_DAY) throw new Refused(429, `Too many tries today. Try again tomorrow, or ${WRITE_TO_US}.`);
  const kept = await env.DB.prepare("SELECT code_hash, expires_at, tries FROM codes WHERE email_hash = ?").bind(emailHash).first<CodeRow>();
  if (!kept || kept.expires_at < at) throw new Refused(401, "That code has run out. Ask for a new one.", { expired: true });
  if (/^\d{6}$/.test(given) && sameText(kept.code_hash, await codeHashOf(env, emailHash, given))) return;
  await knock(env, "wrong", emailHash, at);
  if (kept.tries + 1 >= WRONG_CODES_A_DAY) await env.DB.prepare("DELETE FROM codes WHERE email_hash = ?").bind(emailHash).run();
  else await env.DB.prepare("UPDATE codes SET tries = tries + 1 WHERE email_hash = ?").bind(emailHash).run();
  throw new Refused(401, "That code doesn't match. Try again.");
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

export async function claim(env: Env, request: Request, now: Date): Promise<Response> {
  const body = await bodyOf(request);
  const email = emailIn(body);
  const asked = askedIn(body);
  const emailHash = await emailHashOf(env, email.kept);
  await codeIsRight(env, emailHash, textIn(body, "code"), now);
  const spendTheCode = () => env.DB.prepare("DELETE FROM codes WHERE email_hash = ?").bind(emailHash).run();
  const held = await tableOfEmail(env, emailHash);
  if (held) {
    await spendTheCode();
    const invitation = await newWayIn(env, held, now).catch(() => null);
    const sent = invitation && held.name ? await mailQuietly(env, email.typed, againLetter(held.name, invitation)) : false;
    return answer(409, { again: true, error: sent ? `${email.typed} already keeps ${held.name}. We've sent you a new way in.` : `${email.typed} already had a trial. To talk about it, ${WRITE_TO_US}.` });
  }
  if (await slugTaken(env, asked.slug)) return answer(409, { taken: true, error: `${asked.slug} is taken.`, suggestion: asked.slug.slice(0, 28) + "-inn" });
  await spendTheCode();
  const opener: Opener = { email: email.typed, emailHash };
  const opened = await claimReady(env, opener, asked, now);
  if (!opened) {
    await queueFor(env, opener, asked, now);
    return answer(202, { queued: true, slug: asked.slug, message: "We're setting more tables. Your inn opens within the day and we'll email you the moment it does." });
  }
  await mailQuietly(env, email.typed, openLetter(opened.name, opened.address, opened.claimedAt, env.START_PAGE));
  return answer(201, { slug: opened.slug, name: opened.name, address: opened.address, invitation: opened.invitation, open: `${opened.address}/#keeper=${opened.code}`, keeper: opened.keeper });
}

export async function addressFree(env: Env, slug: string): Promise<Response> {
  if (!slugIsWellFormed(slug)) return answer(200, { slug, free: false, error: "An address is 3 to 32 lowercase letters, digits and single hyphens." });
  if (!(await slugTaken(env, slug))) return answer(200, { slug, free: true });
  return answer(200, { slug, free: false, suggestion: slug.slice(0, 28) + "-inn" });
}
