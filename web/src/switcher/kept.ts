import { batch, signal } from "@preact/signals";
import { innsKept, newsAt, type Inn } from "../inns.ts";
import { logoOf } from "../pictures.ts";

export interface Badge {
  one: Inn;
  on: boolean;
  news: boolean;
}

export interface Face {
  logo: string;
  shown: string;
}

export interface OnTheRail {
  isHere(one: Inn): boolean;
  open(one: Inn): void;
  forget(one: Inn): void;
  add(): void;
}

export const INNS_CHECKED_EVERY_MS = 2 * 60 * 1000;

export const badges = signal<Badge[] | null>(null);
export const faces = signal<Record<string, Face>>({});

const nothing = () => {};
const news = new Map<string, boolean>();
let drawn = 0;

export let answer: OnTheRail = { isHere: () => false, open: nothing, forget: nothing, add: nothing };
export const answerOnTheRail = (given: OnTheRail) => { answer = given; };

const sameLogo = (kept: Inn[], id: string, face: Face) => kept.some((one) => one.id === id && one.logo === face.logo);

export function drawInns() {
  const kept = innsKept();
  for (const id of news.keys()) if (!kept.some((one) => one.id === id)) news.delete(id);
  const turn = ++drawn;
  batch(() => {
    faces.value = Object.fromEntries(Object.entries(faces.value).filter(([id, face]) => sameLogo(kept, id, face)));
    badges.value = kept.map((one) => ({ one, on: answer.isHere(one), news: !answer.isHere(one) && !!news.get(one.id) }));
  });
  for (const one of kept) {
    const logo = logoOf(one);
    if (logo && one.logo) {
      const asked = one.logo;
      logo.then((shown) => { if (turn === drawn) faces.value = { ...faces.value, [one.id]: { logo: asked, shown } }; }, () => {
        if (turn === drawn && faces.value[one.id]) faces.value = Object.fromEntries(Object.entries(faces.value).filter(([id]) => id !== one.id));
      });
    }
  }
}

export async function checkInns() {
  if (document.hidden) return;
  for (const one of innsKept()) if (!answer.isHere(one) && one.inn) news.set(one.id, await newsAt(one));
  drawInns();
}
