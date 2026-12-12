import { batch, effect, signal } from "@preact/signals";
import { render, type VNode } from "preact";
import { people, type People } from "../session.ts";
import { answer, drawn, KeptLine, rowAt, type Line, type LineProps, type Said } from "./line.tsx";

interface Told {
  is: "note";
  key: number;
  text: string;
  tone: string;
}

type Entry = Said | Told;
type Earlier = "" | "offered" | "asking";

export interface Showing {
  pending?: boolean;
  before?: boolean;
  earlier?: boolean;
}

const entries = signal<Entry[]>([]);
const earlier = signal<Earlier>("");
const emptyWords = signal("");
const opened = signal<ReadonlySet<number>>(new Set());
const choosing = signal<ReadonlySet<number>>(new Set());
const sought = signal("");
let made = 0, cleared = 0, held: HTMLElement | null = null;

const flip = (marks: ReadonlySet<number>, key: number, on: boolean) => { const next = new Set(marks); if (on) next.add(key); else next.delete(key); return next; };
const unfold = (key: number) => { opened.value = flip(opened.value, key, !opened.value.has(key)); };
const isLine = (one: Entry | undefined): one is Said => !!one && one.is === "line";

async function choose(said: Said, choice: string) {
  choosing.value = flip(choosing.value, said.key, true);
  const words = "@" + said.line.nick.replace("@", "") + " " + choice;
  if (!(await answer.choose(words))) choosing.value = flip(choosing.value, said.key, false);
}

async function readEarlier() {
  const turn = cleared;
  earlier.value = "asking";
  try { await answer.loadEarlier(); } catch { if (turn === cleared) earlier.value = "offered"; }
}

interface Drawing {
  list: Entry[];
  earlierAs: Earlier;
  empty: string;
  people: People;
  me: string;
  unfolded: ReadonlySet<number>;
  asked: ReadonlySet<number>;
}

function lineProps(said: Said, first: boolean, quoted: string, now: Drawing): LineProps {
  const line = said.line, nick = line.nick, tags = (now.people.tags[nick] || []).filter((tag) => tag !== "innkeeper").map(String);
  const mention = !!now.me && nick !== now.me && answer.mentionsMe(line.body);
  return { said, first, quoted, display: now.people.display[nick] || "", tags, me: now.me, mention, work: answer.isWork(line), opened: now.unfolded.has(said.key), choosing: now.asked.has(said.key), unfold, choose };
}

function quote(parent: Line | undefined) {
  return parent ? "↩ " + parent.nick.replace("@", "") + ": " + String(parent.body).replace(/\s+/g, " ").slice(0, 120) : "↩ an earlier line";
}

function Log(now: Drawing) {
  const bySeq = new Map<number, Line>(), parts: VNode[] = [];
  let last: Said | null = null;
  for (const one of now.list) {
    if (one.is === "note") { parts.push(<div key={"n" + one.key} class={one.tone ? "note " + one.tone : "note"}>{one.text}</div>); continue; }
    const line = one.line, newDay = !last || last.day !== one.day;
    const first = !last || newDay || last.line.nick !== line.nick || line.ts - last.line.ts > 5 * 60000;
    if (newDay) parts.push(<div key={"d" + one.key} class={one.pending ? "day pending" : "day"}><span>{one.dayWords}</span></div>);
    parts.push(<KeptLine key={one.key} {...lineProps(one, first, line.re ? quote(bySeq.get(line.re)) : "", now)} />);
    if (one.pending) continue;
    last = one;
    if (line.seq && !bySeq.has(line.seq)) bySeq.set(line.seq, line);
  }
  return (
    <>
      {now.earlierAs ? <button id="earlier" type="button" disabled={now.earlierAs === "asking"} onClick={readEarlier}>{"Load earlier lines"}</button> : null}
      {now.empty ? <div id="empty">{now.empty}</div> : null}
      {parts}
    </>
  );
}

function seek(at: HTMLElement): number {
  const query = sought.peek().trim().toLowerCase();
  let hits = 0;
  for (const row of at.children) {
    if (row.classList.contains("msg")) { const miss = !!query && !(row.textContent || "").toLowerCase().includes(query); row.classList.toggle("miss", miss); if (!miss) hits += 1; }
    else if (row.classList.contains("day")) row.classList.toggle("miss", !!query);
  }
  return hits;
}

export function findInLog(query: string): number {
  sought.value = query;
  return held ? seek(held) : 0;
}

function saidOf(line: Line, pending: boolean): Said {
  const me = answer.me(), when = new Date(line.ts);
  const offers = !!line.seq && !line.hidden && Array.isArray(line.choices) && line.choices.length > 0 && !!me && line.nick !== me.nick && !answer.guest();
  return { is: "line", key: ++made, line, pending, offers, day: when.toDateString(), dayWords: when.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }) };
}

export function showLines(lines: readonly Line[], how: Showing = {}): () => void {
  const now = entries.value, head = now[0], said = lines.map((line) => saidOf(line, !!how.pending));
  const fresh = !how.before && !now.some((one) => isLine(one) && !one.pending) && !emptyWords.value && !!head && head.is === "note" && !head.tone;
  batch(() => {
    if (said.length) entries.value = how.before ? [...said, ...now] : [...(fresh ? [] : now), ...said];
    if (how.earlier !== undefined) earlier.value = how.earlier ? "offered" : "";
  });
  const gone = new Set<Entry>(said);
  return () => { entries.value = entries.value.filter((one) => !gone.has(one)); };
}

export function tell(text: string, tone = "") {
  entries.value = [...entries.value, { is: "note", key: ++made, text, tone }];
}

export function forgetNotes(test: (note: { text: string; tone: string }) => boolean) {
  const kept = entries.value.filter((one) => one.is !== "note" || !test(one));
  if (kept.length !== entries.value.length) entries.value = kept;
}

export function clearLog(empty = "") {
  cleared++;
  batch(() => { entries.value = []; emptyWords.value = empty; earlier.value = ""; opened.value = new Set(); choosing.value = new Set(); });
}

function lastAt(seq: number): number {
  const now = entries.value;
  for (let at = now.length - 1; at >= 0; at--) { const one = now[at]; if (isLine(one) && !one.pending && one.line.seq === seq) return at; }
  return -1;
}

export function lineAt(seq: number): { line: Line; row: HTMLElement | null } | null {
  const one = entries.value[lastAt(seq)];
  return isLine(one) ? { line: one.line, row: rowAt(seq) } : null;
}

export function changeLine(seq: number, change: (line: Line) => void): boolean {
  const at = lastAt(seq), one = entries.value[at];
  if (!isLine(one)) return false;
  change(one.line);
  entries.value = entries.value.map((each, index) => (index === at ? { ...one } : each));
  return true;
}

export function mountLog(at: HTMLElement) {
  held = at;
  at.replaceChildren();
  effect(() => {
    const me = answer.me(), now: Drawing = { list: entries.value, earlierAs: earlier.value, empty: emptyWords.value, people: people.value, me: me ? me.nick : "", unfolded: opened.value, asked: choosing.value };
    drawn.log += 1;
    render(<Log {...now} />, at);
    if (sought.peek()) seek(at);
  });
}
