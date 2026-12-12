import { Refused, textIn } from "./http.ts";
import type { Fields } from "./http.ts";
import { MOST_AN_INN_NAME_SAYS, TINTS, oneLineOfUpTo } from "../../src/inn-rules.ts";
import type { Tint } from "../../src/inn-rules.ts";

export { TINTS };
export type { Tint };

export const RESERVED = new Set([
  "www", "desk", "app", "api", "mail", "hello", "noreply", "admin", "start", "status", "docs", "blog", "pilot", "taproom", "lexgo", "fellowship", "fellowship-dev", "pony",
  "support", "help", "login", "billing", "security", "abuse", "postmaster", "staging",
]);

const SLUG = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const EMAIL = /^([a-z0-9._'-]+)(\+[a-z0-9._'+-]*)?@([a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,})$/;
export const LONGEST_KEEPER = 40;
export const LONGEST_EMAIL = 254;

export interface Email {
  typed: string;
  kept: string;
}

export interface Asked {
  name: string;
  slug: string;
  tint: Tint;
  keeper: string;
}

export function emailIn(body: Fields): Email {
  const typed = textIn(body, "email").toLowerCase();
  const found = typed.length <= LONGEST_EMAIL ? EMAIL.exec(typed) : null;
  if (!found) throw new Refused(400, "That doesn't look like an email address.");
  return { typed, kept: found[1] + "@" + found[3] };
}

export const slugFrom = (name: string): string =>
  name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "");

export const isTint = (given: string): given is Tint => (TINTS as readonly string[]).includes(given);

export const slugIsWellFormed = (slug: string): boolean => SLUG.test(slug) && !slug.includes("--");

export function askedIn(body: Fields): Asked {
  const name = oneLineOfUpTo(textIn(body, "name"), MOST_AN_INN_NAME_SAYS);
  if (!name) throw new Refused(400, `Give your inn a name of up to ${MOST_AN_INN_NAME_SAYS} characters.`, { field: "name" });
  const slug = textIn(body, "slug") || slugFrom(name);
  if (!slugIsWellFormed(slug)) throw new Refused(400, "An address is 3 to 32 lowercase letters, digits and single hyphens.", { field: "slug" });
  const tint = textIn(body, "tint") || "hall";
  if (!isTint(tint)) throw new Refused(400, `A tint is one of ${TINTS.join(", ")}.`, { field: "tint" });
  const keeper = oneLineOfUpTo(textIn(body, "keeper"), LONGEST_KEEPER);
  if (!keeper) throw new Refused(400, `Tell us what your team should call you, in up to ${LONGEST_KEEPER} characters.`, { field: "keeper" });
  return { name, slug, tint, keeper };
}
