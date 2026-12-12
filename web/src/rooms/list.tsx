import { render } from "preact";
import { archived, archivedWord, bridge, current, mentioned, rooms, unread, type Room } from "../session.ts";
import { ArchivedRows, mountArchive } from "./archive.tsx";
import { mountHeader } from "./header.tsx";
import { mountNote } from "./note.tsx";
import { Rows, type Marked } from "./room.tsx";

function Dms({ list, marked }: { list: Room[]; marked: Marked }) {
  return list.length ? <Rows list={list} marked={marked} /> : <div class="label">{"None yet. Tap a name under People to send a message."}</div>;
}

export function mountRooms() {
  const at = (id: string) => document.getElementById(id);
  const roomList = at("roomList"), dmList = at("dmList"), archivedList = at("archivedList"), toggle = at("archivedToggle"), title = at("roomTitle"), topic = at("roomTopic"), bar = at("roomNote");
  if (toggle && archivedList) mountArchive(toggle, archivedList);
  if (title && topic) mountHeader(title, topic);
  if (bar) mountNote(bar);
  bridge(() => {
    const all = rooms.value;
    const marked: Marked = { on: current.value, unread: unread.value, mentioned: mentioned.value };
    if (roomList) render(<Rows list={all.filter((room) => !room.dm)} marked={marked} />, roomList);
    if (dmList) render(<Dms list={all.filter((room) => room.dm)} marked={marked} />, dmList);
    if (archivedList) render(<ArchivedRows list={archived.value} word={archivedWord.value} marked={marked} />, archivedList);
  });
}
