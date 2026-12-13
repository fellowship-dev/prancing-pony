import { signal } from "@preact/signals";
import { namesAnArtifact } from "../artifacts/card.ts";
import { Glyph } from "../glyph.tsx";
import { tell } from "../lines/log.tsx";
import { preview, type Look } from "../pictures.ts";
import { current } from "../session.ts";
import { answer, focusBox } from "./box.ts";

export interface Attached {
  key: number;
  file: File;
  url: string;
  look: Look;
}

export const attaching = signal<Attached[]>([]);
let made = 0;

const kept = (key: number) => attaching.peek().find((one) => one.key === key);
const sizeOf = (bytes: number) => (bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + " KB" : (bytes / 1024 / 1024).toFixed(1) + " MB");

export function dropAttached(one?: Attached) {
  const leaving = one ? attaching.peek().filter((there) => there.key === one.key) : attaching.peek();
  if (!leaving.length) return;
  leaving.forEach((gone) => gone.look.forget());
  attaching.value = attaching.peek().filter((there) => !leaving.includes(there));
}

export async function attach(file: File) {
  const one: Attached = { key: ++made, file, url: "", look: preview(file) };
  attaching.value = [...attaching.peek(), one];
  const leaving = "/api/files?name=" + encodeURIComponent(file.name || "file") + "&room=" + encodeURIComponent(current.peek() || "");
  let url: string;
  try { url = (await answer.wire.hand<{ url: string }>(answer.inADm() ? answer.wire.withMe(leaving) : leaving, file, file.type)).url; }
  catch (error) { if (kept(one.key)) { tell("Not attached: " + (error as Error).message); dropAttached(one); } return; }
  if (!kept(one.key)) return;
  attaching.value = attaching.peek().map((there) => (there.key === one.key ? { ...there, url } : there));
}

export const uploading = (list: Attached[]) => list.some((one) => !one.url);

function Tile({ one }: { one: Attached }) {
  const name = one.file.name || "file", page = namesAnArtifact(name);
  return (
    <div class={"tile" + (one.url ? "" : " pending")}>
      {one.look.src ? <img class="look" src={one.look.src} alt="" /> : page ? <span class="look page"><Glyph shape="page" /></span> : <span class="look">{one.look.kind}</span>}
      <span class="what"><b>{name}</b><small>{sizeOf(one.file.size) + (page ? " · A page: it opens in the room" : "") + (one.url ? "" : " · uploading")}</small></span>
      <button class="drop" type="button" aria-label={"Remove " + name} onClick={() => { dropAttached(one); focusBox(); }}><Glyph shape="cross" /></button>
    </div>
  );
}

export function Tiles({ list }: { list: Attached[] }) {
  return <div id="attached" hidden={!list.length} role="group" aria-label="Attached files">{list.map((one) => <Tile key={one.key} one={one} />)}</div>;
}
