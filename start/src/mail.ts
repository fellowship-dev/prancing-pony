import type { Env } from "./env.ts";

export const SENDER_NAME = "The Prancing Pony";
export const PAUSE_DAY = 14;
export const WARNING_DAYS = 16;
export const FREE_DAY = 60;
export const CODE_MINUTES = 15;

export interface Letter {
  subject: string;
  text: string;
}

export class MailNotSent extends Error {
  readonly code: string;

  constructor(code: string) {
    super("the email was not sent: " + code);
    this.code = code;
  }
}

export const DAILY_LIMIT = "E_DAILY_LIMIT_EXCEEDED";

const codeOf = (trouble: unknown): string =>
  trouble && typeof trouble === "object" && "code" in trouble && typeof trouble.code === "string" ? trouble.code : "E_UNKNOWN";

export async function send(env: Pick<Env, "EMAIL" | "MAIL_FROM" | "MAIL_REPLY_TO">, to: string, letter: Letter): Promise<void> {
  try {
    await env.EMAIL.send({ to, from: { email: env.MAIL_FROM, name: SENDER_NAME }, replyTo: env.MAIL_REPLY_TO, subject: letter.subject, text: letter.text });
  } catch (trouble) {
    throw new MailNotSent(codeOf(trouble));
  }
}

const dayAfter = (from: string, days: number): string =>
  new Date(Date.parse(from) + days * 24 * 60 * 60 * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

const signed = "\n\nMax\nThe Prancing Pony";

export const codeLetter = (code: string): Letter => ({
  subject: `Your code: ${code}`,
  text: `Type it on the page you came from. It works for ${CODE_MINUTES} minutes.\n\n${code}\n\nIf you didn't ask for it, ignore this email.\n\nThe Prancing Pony`,
});

export const openLetter = (name: string, address: string, claimedAt: string, startPage: string): Letter => ({
  subject: `${name} is open`,
  text: `Your inn is open at ${address}\n\nYour 14 days run until ${dayAfter(claimedAt, PAUSE_DAY)}.\n\nLost your way back in? Check your email again at ${startPage}${signed}`,
});

export const queuedLetter = (name: string, address: string, invitation: string, claimedAt: string): Letter => ({
  subject: `${name} is open`,
  text: `Your table is set. Open this link to walk in as ${name}'s keeper:\n\n${invitation}\n\nIt works once, within seven days. After that your inn is at ${address}\n\nYour 14 days run until ${dayAfter(claimedAt, PAUSE_DAY)}.${signed}`,
});

export const againLetter = (name: string, invitation: string): Letter => ({
  subject: `A new way into ${name}`,
  text: `This email already keeps ${name}. Here is a new way in, as its keeper:\n\n${invitation}\n\nIt works once, within seven days. If you didn't ask for it, ignore this email.${signed}`,
});

export const pausedLetter = (name: string, address: string, writtenAt: string): Letter => ({
  subject: `${name} is resting`,
  text: `${name}'s 14 days are over. Everything at ${address} stays readable, and nobody can say anything new.\n\nTo keep talking, reply to this email.\n\nIf we hear nothing, ${name} and everything in it is deleted on ${dayAfter(writtenAt, WARNING_DAYS)}.${signed}`,
});
