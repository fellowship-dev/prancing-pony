import { effect, signal } from "@preact/signals";
import { render } from "preact";
import type { Room } from "../session.ts";
import { answer, Glyph } from "./room.tsx";

export const archivedHere = signal(false);
const headed = signal<Room | null>(null);

export const headRoom = (room: Room | null) => { headed.value = room; };

function Title({ room, shut }: { room: Room | null; shut: boolean }) {
  return (
    <>
      {room ? <Glyph room={room} /> : null}
      {room ? <span class="name">{answer.label(room)}</span> : null}
      {shut ? <span class="pill">archived</span> : null}
    </>
  );
}

export function mountHeader(title: HTMLElement, topic: HTMLElement) {
  effect(() => {
    const room = headed.value, shut = archivedHere.value;
    render(<Title room={room} shut={shut} />, title);
    const about = room ? (room.dm ? "Direct messages" : room.topic || "") : "";
    render(about ? <>{about}</> : null, topic);
  });
}
