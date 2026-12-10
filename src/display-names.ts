const LOOK_ALIKES_OF_EACH_LATIN_LETTER = { a: "аα", b: "вβ", c: "сϲ", d: "ԁ", e: "еε", g: "ɡ", h: "һнΗ", i: "іιı", j: "јϳ", k: "кκ", l: "ӏ", m: "мΜ", n: "пηΝ", o: "оο", p: "рρ", q: "ԛ", r: "г", s: "ѕ", t: "тτ", u: "υ", v: "νѵ", w: "ԝω", x: "хχ", y: "уγүΥ", z: "Ζ" };
const LATIN_LETTER_IT_LOOKS_LIKE = new Map(Object.entries(LOOK_ALIKES_OF_EACH_LATIN_LETTER).flatMap(([latin, lookAlikes]) => [...lookAlikes].map((lookAlike) => [lookAlike, latin])));
const asTheLatinLetterItLooksLike = (letter) => LATIN_LETTER_IT_LOOKS_LIKE.get(letter) ?? LATIN_LETTER_IT_LOOKS_LIKE.get(letter.toLowerCase()) ?? letter.toLowerCase();

export const usernameADisplayNameIsWrittenAs = (display: string): string => [...display.normalize("NFKD")].map(asTheLatinLetterItLooksLike).join("").replace(/[^\p{L}\p{N}_-]/gu, "");
const withoutHyphensAndUnderscores = (username: string): string => username.replace(/[_-]/g, "");
export const usernameADisplayNameReadsAs = (display) => withoutHyphensAndUnderscores(usernameADisplayNameIsWrittenAs(display)).replace(/[i1]/g, "l").replace(/0/g, "o");
export const isAUsernameWrittenItsOwnWay = (display: string, username: string): boolean => withoutHyphensAndUnderscores(usernameADisplayNameIsWrittenAs(display)) === withoutHyphensAndUnderscores(usernameADisplayNameIsWrittenAs(username));

export const READS_AS_ANOTHERS_USERNAME = "that reads as someone else's username here; choose a display name that is not another's name";

const HIDDEN_OR_TURNS_LETTERS_AROUND = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u034F\u115F\u1160\u2800\u3164\uFFA0]/gu;

export const displayNameWithNothingHiddenInIt = (written) => String(written ?? "").replace(/\s+/g, " ").replace(HIDDEN_OR_TURNS_LETTERS_AROUND, "").replace(/ +/g, " ").trim();

const MORE_MARKS_ON_ONE_LETTER_THAN_WRITING_NEEDS = /[\p{Mn}\p{Me}]{3,}/u;
const LATIN_LETTER = /\p{Script=Latin}/u;
const CYRILLIC_OR_GREEK_LETTER = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;

export const isInnkeeperName = (name) => name.startsWith("@");
export const INNKEEPER = "innkeeper";
export const NAME_OF_AN_INNKEEPER_WHO_ASKED_FOR_NONE = "owner";
export const READS_AS_THE_INNKEEPER = "that reads as the innkeeper; choose a display name that is not the innkeeper's name or title";
const TITLES_OF_THE_INNKEEPER: string[] = [INNKEEPER, NAME_OF_AN_INNKEEPER_WHO_ASKED_FOR_NONE];
export const isATitleOfTheInnkeeper = (username: string): boolean => TITLES_OF_THE_INNKEEPER.includes(username);
export const titlesOfTheInnkeeperItReadsAs = (display: string): string[] => TITLES_OF_THE_INNKEEPER.filter((title: string): boolean => usernameADisplayNameReadsAs(title) === usernameADisplayNameReadsAs(display));
export const readsAsTheInnkeeper = (display: string): boolean => titlesOfTheInnkeeperItReadsAs(display).length > 0;
const isNameOfTheInnItself = (name) => name.startsWith("#");

export function whyTheShapeOfADisplayNameIsRefused(display) {
  const asRead = display.normalize("NFKC");
  if (isInnkeeperName(asRead) || isNameOfTheInnItself(asRead)) return "a display name does not start with @ or #: @ marks the innkeeper, and # the rooms and the inn's own voice";
  if (display.split(" ").some((word) => LATIN_LETTER.test(word) && CYRILLIC_OR_GREEK_LETTER.test(word))) return "a display name does not mix Latin letters with Cyrillic or Greek ones in one word";
  if (MORE_MARKS_ON_ONE_LETTER_THAN_WRITING_NEEDS.test(display.normalize("NFD"))) return "a display name carries at most two accents or other marks on one letter";
  return "";
}
