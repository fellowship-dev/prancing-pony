import { Glyph } from "../glyph.tsx";
import type { Room } from "../session.ts";

export interface OnTheRooms {
  open(name: string): void;
  label(room: Room): string;
  openNote(): void;
  openMenu(): void;
  loadArchived(): Promise<void>;
}

export interface Marked {
  on: string | null;
  unread: ReadonlySet<string>;
  mentioned: ReadonlySet<string>;
}

const nothing = () => {};
export let answer: OnTheRooms = { open: nothing, label: (room) => room.name, openNote: nothing, openMenu: nothing, loadArchived: async () => {} };
export const answerInTheRooms = (given: OnTheRooms) => { answer = given; };

export const RoomGlyph = ({ room }: { room: Room }) => <Glyph shape={room.dm ? "person" : room.visibility === "private" ? "lock" : "hash"} />;

export function Row({ room, marked }: { room: Room; marked: Marked }) {
  const named = marked.mentioned.has(room.name);
  const title = [room.archived ? "Archived by " + room.archived.by.replace("@", "") : "", room.topic || ""].filter(Boolean).join(" · ");
  return (
    <button class={"row" + (room.name === marked.on ? " on" : "") + (marked.unread.has(room.name) ? " unread" : "") + (named ? " mentioned" : "")} title={title} onClick={() => answer.open(room.name)}>
      <span class="glyph"><RoomGlyph room={room} /></span>
      <span class="name">{answer.label(room)}</span>
      {named ? <span class="badge">@</span> : null}
    </button>
  );
}

export function Rows({ list, marked }: { list: Room[]; marked: Marked }) {
  return <>{list.map((room) => <Row key={room.name} room={room} marked={marked} />)}</>;
}
