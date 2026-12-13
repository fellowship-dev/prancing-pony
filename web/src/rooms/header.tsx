import { effect, signal } from "@preact/signals";
import { render } from "preact";
import { archivedHere, type Room } from "../session.ts";
import { answer, RoomGlyph } from "./room.tsx";

const headed = signal<Room | null>(null);

export const headRoom = (room: Room | null) => { headed.value = room; };

function Title({ room, shut }: { room: Room | null; shut: boolean }) {
  if (!room) return shut ? <span class="pill">archived</span> : null;
  return (
    <button type="button" class="title" aria-controls="roomMenu" onClick={() => answer.openMenu()}>
      <RoomGlyph room={room} />
      <span class="name">{answer.label(room)}</span>
      {shut ? <span class="pill">archived</span> : null}
    </button>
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
