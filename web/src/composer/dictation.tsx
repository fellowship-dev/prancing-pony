import { signal } from "@preact/signals";
import { Glyph } from "../glyph.tsx";
import { tell } from "../lines/log.tsx";
import { answer, focusBox, putInBox } from "./box.ts";

export type Hearing = "" | "starting" | "listening" | "writing";

export const hearing = signal<Hearing>("");
export const clock = signal(0);
const LONGEST_CLIP_MS = 50 * 1000;
let since = 0, ticking: ReturnType<typeof setInterval> | undefined, turn = 0;
let recording: ((dropped?: boolean) => void) | null = null;

export const canRecord = () => !!(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function" && "MediaRecorder" in window);

function hear(now: Hearing) {
  clearInterval(ticking); ticking = undefined;
  if (now === "listening") {
    since = Date.now(); clock.value = 0;
    ticking = setInterval(() => { clock.value = Math.floor((Date.now() - since) / 1000); }, 1000);
  }
  hearing.value = now;
}

export function dropDictation() {
  turn += 1;
  if (recording) recording(true);
  recording = null;
  hear("");
}

function cannotListen(why: string) {
  hear("");
  tell(why);
}

async function tapMic() {
  if (recording) return recording();
  if (hearing.peek()) return;
  const mine = turn, ours = () => mine === turn;
  hear("starting");
  let stream: MediaStream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { if (!ours()) return; return cannotListen("This browser is not allowing the microphone for this page. Allow it when the browser asks, or in its settings for this site, then tap the mic again."); }
  const letGo = () => stream.getTracks().forEach((track) => track.stop());
  if (!ours()) return letGo();
  const parts: Blob[] = [];
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, { audioBitsPerSecond: 32000 });
    recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
    recorder.start();
  } catch (error) {
    letGo();
    return cannotListen("This browser could not record from the microphone: " + (error as Error).message);
  }
  const stop = (dropped?: boolean) => { if (dropped) letGo(); if (recorder.state !== "inactive") recorder.stop(); };
  recording = stop;
  const limit = setTimeout(stop, LONGEST_CLIP_MS);
  recorder.onstop = async () => {
    clearTimeout(limit);
    letGo();
    if (!ours()) return;
    recording = null;
    const clip = new Blob(parts, { type: recorder.mimeType });
    if (!clip.size) return hear("");
    hear("writing");
    let heard: { text?: string } | null = null;
    try { heard = await answer.wire.hand<{ text?: string }>("/api/transcribe", clip, clip.type); }
    catch (error) { if (ours()) tell("Not written down: " + (error as Error).message); }
    if (!ours()) return;
    if (heard) { if (heard.text) putInBox(heard.text); else tell("Nothing was heard."); }
    hear("");
  };
  hear("listening");
}

const sinceWords = (secs: number) => " · " + Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");

export function Cancel({ now }: { now: Hearing }) {
  return <button id="cancel" type="button" hidden={!now} aria-label="Cancel recording" onClick={() => { dropDictation(); focusBox(); }}>Cancel</button>;
}

export function Heard({ now, secs }: { now: Hearing; secs: number }) {
  return (
    <div id="heard" hidden={!now} role="status">
      {now === "starting" ? <span>Asking for the microphone…</span> : null}
      {now === "listening" ? <><span class="rec"></span><span>Listening</span><span aria-hidden="true">{sinceWords(secs)}</span></> : null}
      {now === "writing" ? <><span class="spin"></span><span>Writing it down…</span></> : null}
    </div>
  );
}

export function Mic({ now, offered }: { now: Hearing; offered: boolean }) {
  const live = now === "listening";
  return (
    <button class={"tool" + (live ? " live" : "")} id="mic" type="button" hidden={!offered} disabled={now === "writing"} aria-label={live ? "Stop and write it down" : "Dictate a message"} onClick={() => { void tapMic(); }}>
      <Glyph class="speak" shape="mic" /><Glyph class="stop" shape="stop" />
    </button>
  );
}
