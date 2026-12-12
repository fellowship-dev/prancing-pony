import { effect, untracked } from "@preact/signals";
import { render } from "preact";
import { archivedHere, current } from "../session.ts";
import { answer, picked, type Line, type Offered } from "./line.tsx";
import { lineAt, react, tell } from "./log.tsx";

async function hideOrShow(seq: number, what: "hide" | "show") {
  picked.value = null;
  const me = answer.me(), room = current.peek();
  if (!me || !room) return;
  try { await answer.wire.postHere("/api/rooms/" + encodeURIComponent(room) + "/messages/" + seq + "/" + what, { as: me.as }); await answer.wire.catchUp(room); }
  catch (error) { tell((what === "hide" ? "Not hidden: " : "Not shown again: ") + (error as Error).message); }
}

function Picker({ seq, line, offered, nick, guest }: { seq: number; line: Line; offered: Offered; nick: string; guest: boolean }) {
  const mine = line.reactions || {};
  return (
    <>
      {offered.palette.map((emoji) => <button type="button" aria-label={"React with " + emoji} onClick={() => react(seq, emoji, !(mine[emoji] || []).includes(nick))}>{emoji}</button>)}
      {offered.fold ? <button type="button" aria-label={line.hidden ? "Show this line again" : "Hide this line"} onClick={() => hideOrShow(seq, line.hidden ? "show" : "hide")}>{line.hidden ? "👁" : "🙈"}</button> : null}
      {guest ? null : <button type="button" aria-label="Reply to this line" onClick={() => { picked.value = null; answer.replyTo(seq); }}>{"↩"}</button>}
    </>
  );
}

export function mountPicker(box: HTMLElement) {
  let room = current.peek();
  document.addEventListener("click", (event) => { if (picked.peek() && !box.contains(event.target as Node)) picked.value = null; });
  effect(() => {
    const now = current.value, shut = archivedHere.value;
    if (now !== room || shut) picked.value = null;
    room = now;
  });
  effect(() => {
    const open = picked.value;
    if (open && !lineAt(open.seq)) picked.value = null;
  });
  effect(() => {
    const open = picked.value;
    untracked(() => {
      const there = open && lineAt(open.seq), me = answer.me();
      if (!there || !me) { box.hidden = true; if (open) picked.value = null; return; }
      const frame = document.querySelector("main")!.getBoundingClientRect(), at = open.anchor.getBoundingClientRect();
      render(<Picker seq={open.seq} line={there.line} offered={answer.offers(there.line)} nick={me.nick} guest={answer.guest()} />, box);
      box.hidden = false;
      const width = box.getBoundingClientRect().width;
      box.style.left = Math.max(8, Math.min(at.right - frame.left - width, frame.width - width - 8)) + "px";
      box.style.top = Math.max(60, at.top - frame.top - 48) + "px";
    });
  });
}
