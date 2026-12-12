import { batch, signal } from "@preact/signals";
import type { Door } from "../api.ts";
import { innsKept, newsAt, sameDoor, type Inn } from "../inns.ts";
import { logoOf } from "../pictures.ts";

export interface Badge {
  one: Inn;
  on: boolean;
  news: boolean;
}

export interface OnTheRail {
  open(one: Inn): void;
  forget(one: Inn): void;
  add(): void;
}

export const INNS_CHECKED_EVERY_MS = 2 * 60 * 1000;

export const badges = signal<Badge[] | null>(null);
export const faces = signal<Record<string, string>>({});

const nothing = () => {};
const news = new Map<string, boolean>();
let here: Door | null = null;
let drawn = 0;

export let answer: OnTheRail = { open: nothing, forget: nothing, add: nothing };
export const answerOnTheRail = (given: OnTheRail) => { answer = given; };

const isHere = (one: Inn) => !!here && sameDoor(one, here);

export function drawInns(at: Door | null = here) {
  here = at;
  const kept = innsKept();
  for (const id of news.keys()) if (!kept.some((one) => one.id === id)) news.delete(id);
  const turn = ++drawn;
  batch(() => {
    faces.value = {};
    badges.value = kept.map((one) => ({ one, on: isHere(one), news: !isHere(one) && !!news.get(one.id) }));
  });
  for (const one of kept) {
    const logo = logoOf(one);
    if (logo) logo.then((address) => { if (turn === drawn) faces.value = { ...faces.value, [one.id]: address }; }, nothing);
  }
}

export async function checkInns() {
  if (document.hidden) return;
  for (const one of innsKept()) if (!isHere(one) && one.inn) news.set(one.id, await newsAt(one));
  drawInns();
}
