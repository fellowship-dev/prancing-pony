export const TINTS = ["hall", "dusk", "moss", "plum", "ember"] as const;
export type Tint = (typeof TINTS)[number];

export const MOST_AN_INN_NAME_SAYS = 60;

const HIDDEN_OR_TURNS_LETTERS_AROUND = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}͏ᅟᅠ⠀ㅤﾠ]/gu;

export const displayNameWithNothingHiddenInIt = (written: unknown): string => String(written ?? "").replace(/\s+/g, " ").replace(HIDDEN_OR_TURNS_LETTERS_AROUND, "").replace(/ +/g, " ").trim();

export const oneLineOfUpTo = (written: unknown, most: number): string => {
  const line: string = typeof written === "string" ? displayNameWithNothingHiddenInIt(written) : "";
  return line.length > most ? "" : line;
};
