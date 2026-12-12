import { useLayoutEffect, useRef } from "preact/hooks";
import { el } from "../dom.ts";
import { identicon } from "../identicon.ts";
import { AddReaction, Reactions, type Reacted } from "./reactions.tsx";

export interface Line {
  seq?: number;
  id?: string;
  nick: string;
  body: string;
  ts: number;
  kind?: string;
  re?: number;
  ref?: string;
  imported?: string | null;
  hidden?: { by: string; at?: number } | null;
  choices?: string[];
  reactions?: Reacted;
}

export interface Said {
  is: "line";
  key: number;
  line: Line;
  pending: boolean;
  offers: boolean;
  day: string;
  dayWords: string;
}

export interface OnTheLog {
  me(): { nick: string } | null;
  guest(): boolean;
  rich(text: string): DocumentFragment;
  mentionsMe(body: string): boolean;
  isWork(line: Line): boolean;
  openWork(): void;
  openPicker(seq: number, anchor: HTMLElement): void;
  tapLine(seq: number, anchor: HTMLElement): void;
  react(seq: number, emoji: string, on: boolean): void;
  choose(words: string): Promise<boolean>;
  loadEarlier(): Promise<void>;
}

export interface LineProps {
  said: Said;
  first: boolean;
  quoted: string;
  display: string;
  tags: string;
  opened: boolean;
  choosing: boolean;
  unfold: (key: number) => void;
  choose: (said: Said, choice: string) => void;
}

const nothing = () => {};
const asWords = (text: string) => { const words = document.createDocumentFragment(); words.append(text); return words; };
export let answer: OnTheLog = { me: () => null, guest: () => false, rich: asWords, mentionsMe: () => false, isWork: () => false, openWork: nothing, openPicker: nothing, tapLine: nothing, react: nothing, choose: async () => false, loadEarlier: async () => {} };
export const answerInTheLog = (given: OnTheLog) => { answer = given; };

const ASIDE = ["note", "hide", "show", "remove", "archive", "unarchive"];
const rows = new Map<number, HTMLElement>();
export const rowAt = (seq: number) => rows.get(seq) || null;
const inAControl = (event: Event) => event.target instanceof Element && !!event.target.closest("button, a");
const isLong = (line: Line) => String(line.body).length > 600 || String(line.body).split("\n").length > 9;

export function fillBody(body: HTMLElement, line: Line): void {
  if (!line.hidden) { body.replaceChildren(answer.rich(line.body)); return; }
  const fold = el("button", "fold", "hidden by " + String(line.hidden.by).replace("@", "") + " · tap to read"); fold.type = "button";
  fold.onclick = (event) => {
    event.stopPropagation();
    const words = el("div", "folded"); words.append(answer.rich(line.body));
    const again = el("button", "fold", "fold it again"); again.type = "button";
    again.onclick = (click) => { click.stopPropagation(); fillBody(body, line); };
    body.replaceChildren(words, again);
  };
  body.replaceChildren(fold);
}

function Head({ line, display, tags, when }: { line: Line; display: string; tags: string; when: Date }) {
  const bare = line.nick.replace("@", "");
  return (
    <div class="head-row">
      <span class={"who" + (line.nick.startsWith("@") ? " owner" : "")} data-nick={line.nick}>{display || bare}</span>
      <span class="handle" data-nick={line.nick}>{display ? "@" + bare : ""}</span>
      <span class="pills" data-nick={line.nick}>{tags.split("\n").filter(Boolean).map((tag) => <span class="pill">{tag.slice(0, 16)}</span>)}</span>
      <span class="time">{when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
      {line.imported ? <>{" "}<span class="imported">{"· imported from " + String(line.imported).slice(0, 20).replace(/^./, (letter) => letter.toUpperCase())}</span></> : null}
    </div>
  );
}

function Choices({ said, choosing, choose }: { said: Said; choosing: boolean; choose: (said: Said, choice: string) => void }) {
  const offered = (said.line.choices || []).slice(0, 4).map((one) => String(one).slice(0, 60));
  return (
    <div class="choices" hidden={!!said.line.hidden}>
      {offered.map((choice) => <button type="button" disabled={choosing} onClick={(event) => { event.stopPropagation(); choose(said, choice); }}>{choice}</button>)}
    </div>
  );
}

export function SaidLine({ said, first, quoted, display, tags, opened, choosing, unfold, choose }: LineProps) {
  const { line, pending } = said, seq = line.seq || 0, me = answer.me(), work = answer.isWork(line);
  const row = useRef<HTMLDivElement>(null), left = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null), add = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const drawn = row.current;
    if (!seq || pending || !drawn) return;
    rows.set(seq, drawn);
    return () => { if (rows.get(seq) === drawn) rows.delete(seq); };
  }, [seq, pending]);
  useLayoutEffect(() => { if (left.current) left.current.replaceChildren(...(first ? [identicon(line.nick)] : [])); }, [first, line.nick]);
  useLayoutEffect(() => { if (body.current) fillBody(body.current, line); }, [line.body, line.hidden]);
  const when = new Date(line.ts), long = isLong(line);
  const mention = !!me && line.nick !== me.nick && answer.mentionsMe(line.body);
  const tap = work
    ? (event: MouseEvent) => { if (!inAControl(event)) answer.openWork(); }
    : seq
      ? (event: MouseEvent) => {
          if (inAControl(event) || String(getSelection())) return;
          event.stopPropagation();
          if (add.current) answer.tapLine(seq, add.current);
        }
      : undefined;
  const look = "msg" + (first ? " first" : "") + (mention ? " mention" : "") + (work ? " step" : ASIDE.includes(line.kind || "") ? " aside" : "") + (pending ? " pending" : "");
  return (
    <div ref={row} class={look} title={when.toLocaleString()} onClick={tap}>
      {seq ? <AddReaction at={add} open={(anchor) => answer.openPicker(seq, anchor)} /> : null}
      <div ref={left} />
      <div>
        {first ? <Head line={line} display={display} tags={tags} when={when} /> : null}
        {line.re ? <button class="quote" type="button" onClick={(event) => { event.stopPropagation(); const there = rowAt(line.re || 0); if (there) there.scrollIntoView({ block: "center" }); }}>{quoted}</button> : null}
        <div ref={body} class={long && !opened ? "body clip" : "body"} />
        {long ? <button class="more" type="button" onClick={() => unfold(said.key)}>{opened ? "Show less" : "Show more"}</button> : null}
        {said.offers ? <Choices said={said} choosing={choosing} choose={choose} /> : null}
        {seq ? <Reactions reacted={line.reactions || {}} me={me ? me.nick : ""} react={(emoji, on) => answer.react(seq, emoji, on)} /> : null}
      </div>
    </div>
  );
}
