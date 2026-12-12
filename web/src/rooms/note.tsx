import { effect, signal } from "@preact/signals";
import { render } from "preact";
import { answer } from "./room.tsx";

export interface NoteAnswer {
  note?: string | null;
  by?: string | null;
  may_change?: boolean;
}

export const noteAnswer = signal<NoteAnswer | null>(null);

export function mountNote(bar: HTMLElement) {
  bar.addEventListener("click", () => answer.openNote());
  effect(() => {
    const kept = noteAnswer.value, note = kept && kept.note ? kept.note : "";
    bar.hidden = !note;
    render(note ? <>{"📌 " + note}</> : null, bar);
  });
}
