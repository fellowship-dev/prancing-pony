const LOOK_ALIKES_OF_EACH_LATIN_LETTER = { a: "аα", b: "вβ", c: "сϲ", d: "ԁ", e: "еε", g: "ɡ", h: "һнΗ", i: "іιı", j: "јϳ", k: "кκ", l: "ӏ", m: "мΜ", n: "пηΝ", o: "оο", p: "рρ", q: "ԛ", r: "г", s: "ѕ", t: "тτ", u: "υ", v: "νѵ", w: "ԝω", x: "хχ", y: "уγүΥ", z: "Ζ" };
const LATIN_LETTER_IT_LOOKS_LIKE = new Map(Object.entries(LOOK_ALIKES_OF_EACH_LATIN_LETTER).flatMap(([latin, lookAlikes]) => [...lookAlikes].map((lookAlike) => [lookAlike, latin])));
const asTheLatinLetterItLooksLike = (letter) => LATIN_LETTER_IT_LOOKS_LIKE.get(letter) ?? LATIN_LETTER_IT_LOOKS_LIKE.get(letter.toLowerCase()) ?? letter.toLowerCase();

export const usernameADisplayNameReadsAs = (display) => [...display.normalize("NFKD")].map(asTheLatinLetterItLooksLike).join("").replace(/[^\p{L}\p{N}_-]/gu, "");

export const READS_AS_ANOTHERS_USERNAME = "that reads as someone else's username here; choose a display name that is not another's name";

const HIDDEN_OR_TURNS_LETTERS_AROUND = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u034F\u115F\u1160\u2800\u3164\uFFA0]/gu;

export const displayNameWithNothingHiddenInIt = (written) => String(written ?? "").replace(/\s+/g, " ").replace(HIDDEN_OR_TURNS_LETTERS_AROUND, "").replace(/ +/g, " ").trim();

const LATIN_LETTER = /\p{Script=Latin}/u;
const CYRILLIC_OR_GREEK_LETTER = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;

export const isInnkeeperName = (name) => name.startsWith("@");
const isNameOfTheInnItself = (name) => name.startsWith("#");

export function whyTheShapeOfADisplayNameIsRefused(display) {
  const asRead = display.normalize("NFKC");
  if (isInnkeeperName(asRead) || isNameOfTheInnItself(asRead)) return "a display name does not start with @ or #: @ marks the innkeeper, and # the rooms and the inn's own voice";
  if (display.split(" ").some((word) => LATIN_LETTER.test(word) && CYRILLIC_OR_GREEK_LETTER.test(word))) return "a display name does not mix Latin letters with Cyrillic or Greek ones in one word";
  return "";
}
