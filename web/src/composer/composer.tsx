import { batch, effect, signal } from "@preact/signals";
import { render } from "preact";
import { Glyph } from "../glyph.tsx";
import { current } from "../session.ts";
import { answer, focused, grow, holdBox, readBox, theBox, touch, typed } from "./box.ts";
import { canRecord, Cancel, clock, dropDictation, Heard, hearing, Mic, type Hearing } from "./dictation.tsx";
import { attach, attaching, dropAttached, Tiles, uploading, type Attached } from "./files.tsx";
import { closeSuggest, keyOnSuggest, restartSuggest, suggest } from "./suggest.tsx";

export { answerInTheComposer, focusBox, startLine, takeBack } from "./box.ts";

interface Tools {
  files: boolean;
  speech: boolean;
}

const tools = signal<Tools>({ files: false, speech: false });
let chooser: HTMLInputElement | null = null, form: HTMLFormElement | null = null, here = "";
const refused = new Map<string, string>(), closings = new Map<string, number>();

export const hasDraft = () => Boolean(theBox()?.value);

export const offerTools = (files: boolean, speech: boolean) => { tools.value = { files, speech }; };

const placeOf = (inn: string, room: string) => JSON.stringify([inn, room]);
const joined = (before: string, text: string) => (before ? before + "\n" + text : text);

function putBack(text: string) {
  const box = theBox();
  if (!box) return;
  box.value = joined(box.value, text);
  grow();
}

export function clearComposer(inn = "", room = "") {
  here = room ? placeOf(inn, room) : "";
  batch(() => { dropAttached(); dropDictation(); });
  const kept = here ? refused.get(here) : undefined;
  if (kept === undefined) return;
  refused.delete(here);
  putBack(kept);
}

export function forgetRoom(inn: string, room: string) {
  const place = placeOf(inn, room);
  refused.delete(place);
  closings.set(place, (closings.get(place) || 0) + 1);
  if (here === place) here = "";
}

async function send() {
  const box = theBox();
  if (!box || hearing.peek() || uploading(attaching.peek())) return;
  const text = [box.value.trim(), ...attaching.peek().map((one) => one.url)].filter(Boolean).join(" ");
  if (!text || !current.peek()) return;
  const from = here, closed = closings.get(from);
  box.value = ""; dropAttached(); grow();
  const sent = await answer.send(text);
  const stillHere = from === here && !!current.peek();
  if (!sent && stillHere) putBack(text);
  else if (!sent && closings.get(from) === closed) refused.set(from, joined(refused.get(from) || "", text));
  if ((sent || stillHere) && !touch) box.focus();
}

function chosen() {
  if (!chooser) return;
  const files = [...(chooser.files || [])];
  chooser.value = "";
  files.forEach((file) => { void attach(file); });
}

function pasted(event: ClipboardEvent) {
  const file = event.clipboardData && event.clipboardData.files[0];
  if (file && tools.peek().files) { event.preventDefault(); void attach(file); }
}

function typing() {
  const box = theBox();
  grow(); restartSuggest();
  if (box) suggest(box);
}

function entered() {
  batch(() => { focused.value = true; readBox(); });
}

function left() {
  batch(() => { focused.value = false; readBox(); });
  setTimeout(closeSuggest, 150);
}

function keyed(event: KeyboardEvent) {
  const box = theBox();
  if (box && keyOnSuggest(event, box)) return;
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !touch && form) { event.preventDefault(); form.requestSubmit(); }
}

const keepChooser = (input: HTMLInputElement | null) => { chooser = input; };

function Composer({ list, now, secs, offered, words }: { list: Attached[]; now: Hearing; secs: number; offered: Tools; words: string }) {
  return (
    <>
      <Tiles list={list} />
      <textarea id="text" rows={1} placeholder="Message" aria-label="Message" ref={holdBox} onInput={typing} onFocus={entered} onBlur={left} onKeyDown={keyed} onPaste={pasted}></textarea>
      <input type="file" id="file" hidden aria-label="File to attach" ref={keepChooser} onChange={chosen} />
      <button class="tool" id="attach" type="button" hidden={!offered.files} aria-label="Attach a file" onClick={() => chooser && chooser.click()}><Glyph shape="plus" /></button>
      <Cancel now={now} />
      <Heard now={now} secs={secs} />
      <Mic now={now} offered={offered.speech && canRecord()} />
      <button id="send" type="submit" hidden={!!now || !(words.trim() || list.length)} disabled={uploading(list)} aria-label="Send"><Glyph shape="send" /></button>
    </>
  );
}

export function mountComposer(at: HTMLFormElement) {
  form = at;
  at.addEventListener("submit", (event) => { event.preventDefault(); void send(); });
  at.addEventListener("mousedown", (event) => { if (event.target instanceof Element && event.target.closest("button")) event.preventDefault(); });
  effect(() => {
    const list = attaching.value, now = hearing.value, words = typed.value;
    at.dataset.rows = !touch || focused.value || words || list.length || now ? "2" : "1";
    at.toggleAttribute("data-hearing", !!now);
    render(<Composer list={list} now={now} secs={clock.value} offered={tools.value} words={words} />, at);
  });
}
