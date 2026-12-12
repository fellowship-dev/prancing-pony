import { signal } from "@preact/signals";
import { Component } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { el } from "../dom.ts";
import { identicon } from "../identicon.ts";
import { archivedHere } from "../session.ts";
import type { Link } from "../socket.ts";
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

export interface Offered {
  palette: string[];
  fold: boolean;
}

export interface OnTheLog {
  me(): { nick: string; as: string } | null;
  guest(): boolean;
  rich(text: string): DocumentFragment;
  mentionsMe(body: string): boolean;
  isWork(line: Line): boolean;
  openWork(): void;
  say(text: string): Promise<boolean>;
  wire: Pick<Link, "read" | "postHere" | "catchUp">;
  offers(line: Line): Offered;
  replyTo(seq: number): void;
  earlier(lines: Line[]): void;
  seen(): void;
}

export interface LineProps {
  said: Said;
  first: boolean;
  quoted: string;
  display: string;
  tags: readonly string[];
  me: string;
  mention: boolean;
  work: boolean;
  opened: boolean;
  choosing: boolean;
  unfold: (key: number) => void;
  choose: (said: Said, choice: string) => void;
  react: (seq: number, emoji: string, on: boolean) => void;
}

const nothing = () => {};
const asWords = (text: string) => { const words = document.createDocumentFragment(); words.append(text); return words; };
const away = () => Promise.reject(new Error("no inn is open"));
export let answer: OnTheLog = { me: () => null, guest: () => false, rich: asWords, mentionsMe: () => false, isWork: () => false, openWork: nothing, say: async () => false, wire: { read: away, postHere: away, catchUp: async () => {} }, offers: () => ({ palette: [], fold: false }), replyTo: nothing, earlier: nothing, seen: nothing };
export interface Drawn {
  log: number;
  lines: Record<number, number>;
}

export const drawn: Drawn = { log: 0, lines: {} };
export const answerInTheLog = (given: OnTheLog): (() => Drawn) => {
  answer = given;
  return () => ({ log: drawn.log, lines: { ...drawn.lines } });
};

export interface Picked {
  seq: number;
  anchor: HTMLElement;
}

export const picked = signal<Picked | null>(null);
export function pick(seq: number, anchor: HTMLElement) {
  const open = picked.peek();
  if (open && open.seq === seq) picked.value = null;
  else if (!archivedHere.peek()) picked.value = { seq, anchor };
}

const ASIDE = ["note", "hide", "show", "remove", "archive", "unarchive"];
const rows = new Map<number, HTMLElement>();
export const rowAt = (seq: number) => rows.get(seq) || null;
function showLine(seq: number): void {
  const there = rowAt(seq), oldest = Math.min(...rows.keys()), top = rowAt(oldest);
  if (!there) { if (seq < oldest && top && top.parentElement) top.parentElement.scrollTop = 0; return; }
  there.scrollIntoView({ block: "center" });
  there.classList.remove("lit");
  void there.offsetWidth;
  there.classList.add("lit");
}
export const quoteOf = (line: Line | undefined) => (line ? "↩ " + (line.nick.replace("@", "") + ": " + String(line.body).replace(/\s+/g, " ")).slice(0, 120) : "↩ an earlier line");
const lineAsked = (event: Event) => { const asked = event.target instanceof Element && event.target.closest("a[data-line]"); if (asked) showLine(Number(asked.getAttribute("data-line"))); };
const inAControl = (event: Event) => event.target instanceof Element && !!event.target.closest("button, a");
const isLong = (line: Line) => String(line.body).length > 600 || String(line.body).split("\n").length > 9;

function fillBody(body: HTMLElement, line: Line): void {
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

function Head({ line, display, tags, when }: { line: Line; display: string; tags: readonly string[]; when: Date }) {
  const bare = line.nick.replace("@", "");
  return (
    <div class="head-row">
      <span class={"who" + (line.nick.startsWith("@") ? " owner" : "")} data-nick={line.nick}>{display || bare}</span>
      <span class="handle" data-nick={line.nick}>{display ? "@" + bare : ""}</span>
      <span class="pills" data-nick={line.nick}>{tags.map((tag) => <span class="pill">{tag.slice(0, 16)}</span>)}</span>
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

function SaidLine({ said, first, quoted, display, tags, me, mention, work, opened, choosing, unfold, choose, react }: LineProps) {
  const { line, pending } = said, seq = line.seq || 0;
  const row = useRef<HTMLDivElement>(null), left = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null), add = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const drawn = row.current;
    if (!seq || pending || !drawn) return;
    rows.set(seq, drawn);
    return () => { if (rows.get(seq) === drawn) rows.delete(seq); };
  }, [seq, pending]);
  useLayoutEffect(() => { if (left.current) left.current.replaceChildren(...(first ? [identicon(line.nick)] : [])); }, [first, line.nick]);
  useLayoutEffect(() => { if (body.current) fillBody(body.current, line); }, [line.body, line.hidden, me]);
  const when = new Date(line.ts), long = isLong(line);
  const tap = work
    ? (event: MouseEvent) => { if (!inAControl(event)) answer.openWork(); }
    : seq
      ? (event: MouseEvent) => {
          if (inAControl(event) || String(getSelection())) return;
          event.stopPropagation();
          if (add.current) pick(seq, add.current);
        }
      : undefined;
  const look = "msg" + (first ? " first" : "") + (mention ? " mention" : "") + (work ? " step" : ASIDE.includes(line.kind || "") ? " aside" : "") + (pending ? " pending" : "");
  return (
    <div ref={row} class={look} title={when.toLocaleString()} onClick={tap}>
      {seq ? <AddReaction at={add} open={(anchor) => pick(seq, anchor)} /> : null}
      <div ref={left} />
      <div>
        {first ? <Head line={line} display={display} tags={tags} when={when} /> : null}
        {line.re ? <button class="quote" type="button" onClick={(event) => { event.stopPropagation(); showLine(line.re || 0); }}>{quoted}</button> : null}
        <div ref={body} class={long && !opened ? "body clip" : "body"} onClick={lineAsked} />
        {long ? <button class="more" type="button" onClick={() => unfold(said.key)}>{opened ? "Show less" : "Show more"}</button> : null}
        {said.offers ? <Choices said={said} choosing={choosing} choose={choose} /> : null}
        {seq ? <Reactions reacted={line.reactions || {}} me={me} react={(emoji, on) => react(seq, emoji, on)} /> : null}
      </div>
    </div>
  );
}

const sameTags = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((tag, at) => tag === b[at]);
const sameLine = (a: LineProps, b: LineProps) => (Object.keys(b) as (keyof LineProps)[]).every((name) => (name === "tags" ? sameTags(a.tags, b.tags) : a[name] === b[name]));

export class KeptLine extends Component<LineProps> {
  override shouldComponentUpdate(next: LineProps): boolean {
    return !sameLine(this.props, next);
  }

  override render() {
    const seq = this.props.said.line.seq || 0;
    drawn.lines[seq] = (drawn.lines[seq] || 0) + 1;
    return <SaidLine {...this.props} />;
  }
}
