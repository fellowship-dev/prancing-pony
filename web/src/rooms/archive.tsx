import { effect, signal } from "@preact/signals";
import { archived, archivedWord, showRooms, type Room } from "../session.ts";
import { answer, Rows, type Marked } from "./room.tsx";

const archiveOpen = signal(false);

export const isArchiveOpen = () => archiveOpen.value;

export function ArchivedRows({ list, word, marked }: { list: Room[]; word: string; marked: Marked }) {
  return (
    <>
      <Rows list={list} marked={marked} />
      {word ? <div class="label">{word}</div> : null}
    </>
  );
}

async function fold() {
  archiveOpen.value = !archiveOpen.value;
  if (!archiveOpen.value) return false;
  archived.value = []; archivedWord.value = "Looking…";
  showRooms();
  await answer.loadArchived();
  return archiveOpen.value;
}

export function mountArchive(toggle: HTMLElement, list: HTMLElement) {
  effect(() => {
    list.hidden = !archiveOpen.value;
    toggle.setAttribute("aria-expanded", String(archiveOpen.value));
  });
  toggle.addEventListener("click", async () => { if (await fold()) list.scrollIntoView({ block: "nearest" }); });
}
