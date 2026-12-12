import { effect, signal } from "@preact/signals";
import { render } from "preact";
import { archivedHere, type Room } from "../session.ts";
import { answer, RoomGlyph } from "./room.tsx";

const headed = signal<Room | null>(null);

export const headRoom = (room: Room | null) => { headed.value = room; };

function Title({ room, shut }: { room: Room | null; shut: boolean }) {
  return (
    <>
      {room ? <RoomGlyph room={room} /> : null}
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
