import { signal } from "@preact/signals";
import { pointsByTouch } from "../dom.ts";
import type { Link } from "../socket.ts";

export interface OnTheComposer {
  send(text: string): Promise<boolean>;
  wire: Pick<Link, "hand" | "withMe">;
  inADm(): boolean;
  mentionable(): string[];
}

const away = () => Promise.reject(new Error("The page is not ready."));
export let answer: OnTheComposer = { send: async () => false, wire: { hand: away, withMe: (path) => path }, inADm: () => false, mentionable: () => [] };
export const answerInTheComposer = (given: OnTheComposer) => { answer = given; };

export const touch = pointsByTouch();
export const typed = signal("");
export const focused = signal(false);
let held: HTMLTextAreaElement | null = null;
let draftCleared: (() => void) | undefined;

export const holdBox = (box: HTMLTextAreaElement | null) => { held = box; };
export const theBox = () => held;

export function readBox() {
  if (!held) return;
  typed.value = held.value;
  if (held.value || !draftCleared) return;
  const cleared = draftCleared;
  draftCleared = undefined;
  cleared();
}

export function grow() {
  if (!held) return;
  readBox();
  held.style.height = "auto";
  held.style.height = Math.min(160, held.scrollHeight + 2) + "px";
}

export function focusBox({ draftOnly = false, onDraftCleared }: { draftOnly?: boolean; onDraftCleared?: () => void } = {}) {
  if (!held || (draftOnly && !held.value)) return false;
  if (onDraftCleared) draftCleared = onDraftCleared;
  held.focus();
  return true;
}

export function putInBox(text: string) {
  if (!held) return;
  held.value = held.value && !/\s$/.test(held.value) ? held.value + " " + text : held.value + text;
  grow();
  if (!touch) held.focus();
}

export function startLine(text: string) {
  if (held && !held.value) putInBox(text);
}

export function takeBack(text: string) {
  if (!held || held.value !== text) return;
  held.value = "";
  grow();
}
