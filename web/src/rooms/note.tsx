import { effect } from "@preact/signals";
import { render } from "preact";
import { noteAnswer } from "../session.ts";
import { answer } from "./room.tsx";

export function mountNote(bar: HTMLElement) {
  bar.addEventListener("click", () => answer.openNote());
  effect(() => {
    const kept = noteAnswer.value, note = kept && kept.note ? kept.note : "";
    bar.hidden = !note;
    render(note ? <>{"📌 " + note}</> : null, bar);
  });
}
