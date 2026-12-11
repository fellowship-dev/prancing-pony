import { batch, effect, signal, type Signal } from "@preact/signals-core";

export interface Room {
  name: string;
}

export type Marks = Signal<ReadonlySet<string>>;

export const rooms = signal<Room[]>([]);
export const archived = signal<Room[]>([]);
export const archivedWord = signal("");
export const current = signal<string | null>(null);
export const unread: Marks = signal<ReadonlySet<string>>(new Set());
export const mentioned: Marks = signal<ReadonlySet<string>>(new Set());

export const onTheList = (name: string) => rooms.value.some((room) => room.name === name);

export function listRooms(list: Room[]) {
  batch(() => {
    rooms.value = list;
    for (const marks of [unread, mentioned]) marks.value = new Set([...marks.value].filter(onTheList));
  });
}

export function mark(marks: Marks, name: string) {
  if (onTheList(name) && !marks.value.has(name)) marks.value = new Set(marks.value).add(name);
}

export function markRooms(fresh: Iterable<string>, named: Iterable<string>) {
  batch(() => {
    for (const name of fresh) if (name !== current.value) mark(unread, name);
    for (const name of named) if (name !== current.value) mark(mentioned, name);
  });
}

export function unmark(name: string) {
  batch(() => {
    for (const marks of [unread, mentioned]) if (marks.value.has(name)) marks.value = new Set([...marks.value].filter((one) => one !== name));
  });
}

const shown = signal(0);
let held = true;

export function holdRooms() {
  held = true;
}

export function showRooms() {
  if (!held) return;
  held = false;
  shown.value++;
}

export const bridge = (draw: () => void) =>
  effect(() => {
    void shown.value;
    if (!held) draw();
  });
