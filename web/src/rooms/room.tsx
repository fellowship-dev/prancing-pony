import type { Room } from "../session.ts";

export interface OnTheRooms {
  open(name: string): void;
  label(room: Room): string;
  openNote(): void;
  loadArchived(): Promise<void>;
}

export interface Marked {
  on: string | null;
  unread: ReadonlySet<string>;
  mentioned: ReadonlySet<string>;
}

const SHAPES = {
  hash: ["M5 9h14", "M5 15h14", "M10 4 8 20", "M16 4l-2 16"],
  lock: ["M7 11V8a5 5 0 0 1 10 0v3", "M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z"],
  person: ["M20 21a8 8 0 0 0-16 0", "M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z"],
};

const nothing = () => {};
export let answer: OnTheRooms = { open: nothing, label: (room) => room.name, openNote: nothing, loadArchived: async () => {} };
export const answerInTheRooms = (given: OnTheRooms) => { answer = given; };

export function Glyph({ room }: { room: Room }) {
  const shape = room.dm ? SHAPES.person : room.visibility === "private" ? SHAPES.lock : SHAPES.hash;
  return <svg viewBox="0 0 24 24">{shape.map((d) => <path key={d} d={d} />)}</svg>;
}

export function Row({ room, marked }: { room: Room; marked: Marked }) {
  const named = marked.mentioned.has(room.name);
  const title = [room.archived ? "Archived by " + String(room.archived.by).replace("@", "") : "", room.topic || ""].filter(Boolean).join(" · ");
  return (
    <button class={"row" + (room.name === marked.on ? " on" : "") + (marked.unread.has(room.name) ? " unread" : "") + (named ? " mentioned" : "")} title={title} onClick={() => answer.open(room.name)}>
      <span class="glyph"><Glyph room={room} /></span>
      <span class="name">{answer.label(room)}</span>
      {named ? <span class="badge">@</span> : null}
    </button>
  );
}

export function Rows({ list, marked }: { list: Room[]; marked: Marked }) {
  return <>{list.map((room) => <Row key={room.name} room={room} marked={marked} />)}</>;
}
