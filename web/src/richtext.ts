import { el } from "./dom.ts";
import { bareName } from "./names.ts";
import { Pictures, type Shelf } from "./pictures.ts";

export type JobNamed = number | string;

export interface Reader extends Shelf {
  me(): { nick: string } | null;
  current(): string | null;
  hasRoom(name: string): boolean;
  openWork(named: JobNamed): void;
  goToRoom(name: string): void;
  showLine(seq: number): void;
}

const NAME = /^@[a-z0-9_-]+/i;
const A_JOB_CODE = "[0-9a-f]{8,64}", A_JOB_NUMBER = "\\d{1,7}", A_LINE_NUMBER = "\\d{1,7}", ON_ITS_OWN = "(?<![\\w\\/.@#-])";
const JOB = new RegExp(ON_ITS_OWN + "((?:job|contract) #?(?:" + A_JOB_CODE + "|" + A_JOB_NUMBER + "))\\b", "i");
const ONLY_A_JOB_CODE = new RegExp("^" + A_JOB_CODE + "$"), ONLY_A_JOB_NUMBER = new RegExp("^" + A_JOB_NUMBER + "$");
const MORE_LINE_NUMBERS = "(?:(?:, " + A_LINE_NUMBER + ")*,? (?:and|or|to) " + A_LINE_NUMBER + "|[-–]" + A_LINE_NUMBER + ")", OF_A_FILE = " (?:of|in) \\S*?(?:\\/|\\.\\w)";
const LINE = new RegExp(ON_ITS_OWN + "(lines? " + A_LINE_NUMBER + MORE_LINE_NUMBERS + "?)(?![\\w-]|,\\d|" + MORE_LINE_NUMBERS + "?" + OF_A_FILE + ")", "i");
const ROOM = /^#[a-z0-9][a-z0-9-]{0,31}(?![a-z0-9-])/;
const BULLET = /^\s*(?:[-*•]|\d{1,2}[.)])\s+/;
const FENCE = "```";
const FOLDED = /(`[^`\n]+`)|[ \t]*⏎[ \t]*/g;

const roomAddress = (name: string) => "?room=" + encodeURIComponent(name);

export const jobAddress = (room: string | null, named: JobNamed) => roomAddress(String(room)) + "&job=" + encodeURIComponent(named);

export function jobNamedIn(text: unknown): JobNamed | null {
  const written = (String(text || "").split(/[\s#]/).pop() || "").toLowerCase();
  if (ONLY_A_JOB_NUMBER.test(written)) return Number(written) || null;
  return ONLY_A_JOB_CODE.test(written) ? written : null;
}

export function mentions(body: unknown, me: { nick: string } | null): boolean {
  if (!me) return false;
  const name = me.nick.replace(/^@/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(^|[^a-z0-9_-])@(" + name + "|all|everyone|here)(?![a-z0-9_-])", "i").test(String(body));
}

function codeBlock(part: string): HTMLPreElement {
  let code = part;
  const firstLine = code.indexOf("\n");
  if (firstLine > -1 && /^[a-z0-9+#.-]*$/i.test(code.slice(0, firstLine).trim())) code = code.slice(firstLine + 1);
  const pre = el("pre", "code");
  const copy = el("button", null, "Copy"); copy.type = "button";
  copy.onclick = async () => { try { await navigator.clipboard.writeText(code.replace(/\n$/, "")); copy.textContent = "Copied"; setTimeout(() => (copy.textContent = "Copy"), 1500); } catch { return; } };
  pre.append(copy, el("code", null, code.replace(/\n$/, "")));
  return pre;
}

export class LineText {
  readonly reader: Reader;
  readonly pictures: Pictures;

  constructor(reader: Reader) {
    this.reader = reader;
    this.pictures = new Pictures(reader);
  }

  forgetKeptFiles = (): void => this.pictures.forget();

  mentionsMe = (body: unknown): boolean => mentions(body, this.reader.me());

  rich = (text: unknown): DocumentFragment => {
    const frag = document.createDocumentFragment();
    const parts = String(text).split(FENCE);
    parts.forEach((part, index) => {
      if (index % 2 === 1 && index < parts.length - (parts.length % 2 === 0 ? 1 : 0)) return frag.append(codeBlock(part));
      frag.append(this.prose(index % 2 === 1 ? FENCE + part : part));
    });
    return frag;
  };

  prose(text: string): DocumentFragment {
    const frag = document.createDocumentFragment();
    for (const block of text.replace(FOLDED, (_, code) => code || "\n").split(/\n[ \t]*\n/)) {
      if (!block.trim()) continue;
      let list: HTMLOListElement | HTMLUListElement | null = null, lines: string[] = [];
      const flush = () => { if (lines.length) { const p = el("p"); p.append(this.inline(lines.join("\n"))); frag.append(p); lines = []; } };
      for (const line of block.split("\n")) {
        if (BULLET.test(line)) {
          flush();
          if (!list) { list = el(/^\s*\d/.test(line) ? "ol" : "ul"); frag.append(list); }
          const item = el("li"); item.append(this.inline(line.replace(BULLET, ""))); list.append(item);
        } else if (list && /^\s{2,}\S/.test(line) && list.lastChild) {
          (list.lastChild as HTMLLIElement).append(document.createTextNode(" "), this.inline(line.trim()));
        } else { list = null; lines.push(line); }
      }
      flush();
    }
    return frag;
  }

  inline(text: string): DocumentFragment {
    const frag = document.createDocumentFragment();
    text.split(/(`[^`\n]+`)/).forEach((piece) => {
      if (piece.length > 2 && piece.startsWith("`") && piece.endsWith("`")) return frag.append(el("code", "inline", piece.slice(1, -1)));
      piece.split(/(\*\*[^*\n]+\*\*)/).forEach((bit) => {
        if (bit.length > 4 && bit.startsWith("**") && bit.endsWith("**")) { const strong = el("strong"); strong.append(this.words(bit.slice(2, -2))); frag.append(strong); }
        else frag.append(this.words(bit));
      });
    });
    return frag;
  }

  words(text: string): DocumentFragment {
    const frag = document.createDocumentFragment();
    text.split(JOB).forEach((part, index) => {
      const named = index % 2 ? jobNamedIn(part) : null;
      if (!named) return frag.append(this.lineWords(part));
      const link = el("a", "jump", part);
      link.href = jobAddress(this.reader.current(), named);
      link.onclick = (event) => { event.preventDefault(); this.reader.openWork(named); };
      frag.append(link);
    });
    return frag;
  }

  lineWords(text: string): DocumentFragment {
    const frag = document.createDocumentFragment();
    text.split(LINE).forEach((part, index) => {
      if (!(index % 2)) return frag.append(this.plainWords(part));
      const bits = part.split(/(\d+)/);
      bits.forEach((bit, at) => {
        if (!(at % 2)) { if (at) frag.append(bit); return; }
        const link = el("a", "jump", at === 1 ? bits[0] + bit : bit);
        link.href = roomAddress(String(this.reader.current()));
        link.setAttribute("data-line", bit);
        link.onclick = (event) => { event.preventDefault(); this.reader.showLine(Number(bit)); };
        frag.append(link);
      });
    });
    return frag;
  }

  plainWords(text: string): DocumentFragment {
    const frag = document.createDocumentFragment();
    for (const part of text.split(/(\s+)/)) {
      if (part.startsWith("http://") || part.startsWith("https://")) {
        const link = this.linkTo(part);
        if (link) { frag.append(link); continue; }
      }
      const place = part.match(ROOM);
      if (place && this.reader.hasRoom(place[0].slice(1))) {
        const name = place[0].slice(1), link = el("a", "jump", place[0]);
        link.href = roomAddress(name);
        link.onclick = (event) => { event.preventDefault(); this.reader.goToRoom(name); };
        frag.append(link, document.createTextNode(part.slice(place[0].length)));
        continue;
      }
      const tag = part.match(NAME);
      if (tag) {
        const name = tag[0].slice(1).toLowerCase(), me = this.reader.me();
        const mine = me && (name === bareName(me.nick).toLowerCase() || name === "all" || name === "everyone" || name === "here");
        frag.append(el("span", "tag" + (mine ? " me" : ""), tag[0]), document.createTextNode(part.slice(tag[0].length)));
        continue;
      }
      frag.append(document.createTextNode(part));
    }
    return frag;
  }

  linkTo(part: string): HTMLAnchorElement | null {
    let url: URL;
    try { url = new URL(part); } catch { return null; }
    const a = el("a", null, part);
    a.href = url.href; a.target = "_blank"; a.rel = "noopener noreferrer nofollow";
    this.pictures.attach(a, url);
    return a;
  }
}
