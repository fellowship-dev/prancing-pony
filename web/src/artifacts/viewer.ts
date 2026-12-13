import { apiAt } from "../api.ts";
import { el } from "../dom.ts";
import { glyphOf } from "../shapes.ts";
import type { Shelf } from "../pictures.ts";
import { More } from "./menu.ts";

export interface Copy {
  version: number;
  url: string;
  by: string | null;
  at: number | null;
  bytes: number | null;
  title: string | null;
  removed?: { by: string | null; at: number };
}

export interface Copies {
  name: string;
  room: string;
  version: number;
  of: number;
  versions: Copy[];
}

interface Session {
  box: HTMLElement;
  opener: HTMLElement | null;
  frame: HTMLIFrameElement | null;
  ask: HTMLElement;
  blocked: HTMLElement;
  pushed: boolean;
  fading: number;
  copy: Copy | undefined;
}

const UNREACHABLE = "You can no longer open this page: you left the room, or it was removed.";
const NOT_ITS_ADDRESS = "the inn gave a view link that is not on its artifact address.";
const FADES_AFTER_MS = 5000;
const A_VIEW_LINK_LASTS_MS = 60000;

export const nameOf = (address: string) => address.split("/").pop() || "";
export const byWhom = (copy: Copy | undefined) => (copy && copy.by ? copy.by.replace("@", "") : "");
export const copyOf = (copies: Copies | null): Copy | undefined => (copies ? copies.versions.find((one) => one.version === copies.version) : undefined);
const hostIn = (address: string) => { try { return new URL(address).host; } catch { return address; } };
const onTheWeb = (address: unknown): address is string => { try { return typeof address === "string" && /^https?:$/.test(new URL(address).protocol); } catch { return false; } };
const refusalOf = (error: unknown) => { const refusal = error as Error & { status?: number }; return refusal.status === 404 ? UNREACHABLE : refusal.status ? refusal.message : "This page did not open: " + refusal.message; };

function button(className: string | null, text: string, label?: string): HTMLButtonElement {
  const one = el("button", className, text);
  one.type = "button";
  if (label) one.setAttribute("aria-label", label);
  return one;
}

export class Viewer {
  private readonly shelf: Shelf;
  private now: Session | null = null;
  private watched: HTMLElement | null = null;
  private readonly copiesOf: (address: string) => Promise<Copies>;
  private readonly more: More;

  constructor(shelf: Shelf, copiesOf: (address: string) => Promise<Copies>, save: (address: string) => void) {
    this.shelf = shelf;
    this.copiesOf = copiesOf;
    this.more = new More(shelf, save);
  }

  async open(address: string, opener: HTMLElement | null): Promise<void> {
    const before = this.now, pushed = !!before && before.pushed;
    if (before) clearTimeout(before.fading);
    this.now = null;
    const box = this.shelf.sheetFor("artifact");
    this.watch(box);
    const bar = el("div", "bar"), body = el("div", "view"), ask = el("div", "ask"), blocked = el("div", "blocked");
    const session: Session = { box, opener: before ? before.opener : opener, frame: null, ask, blocked, pushed, fading: 0, copy: undefined };
    this.now = session;
    if (!pushed) { history.pushState({ ...(history.state || {}), artifact: true }, ""); session.pushed = true; }
    const close = button("icon", "", "Close the page"), named = el("div", "named"), title = el("strong", null, nameOf(address)), about = el("span", "about", "");
    const wide = button("icon", "", "Full screen"), handle = button("handle", "", "Show the bar"), more = button("icon", "", "More");
    close.append(glyphOf("cross")); wide.append(glyphOf("wide")); more.append(glyphOf("more"));
    more.setAttribute("aria-haspopup", "menu");
    more.onclick = () => this.offerMore(session, address, more);
    close.onclick = () => this.shelf.closeSheet();
    wide.onclick = () => { box.dataset.full = "1"; handle.focus(); };
    handle.onclick = () => { delete box.dataset.full; wide.focus(); };
    named.append(title, about);
    bar.append(close, named, wide, more);
    const safe = el("div", "safe", "It cannot see your key."), older = el("div", "older");
    older.hidden = true; ask.hidden = true; blocked.hidden = true;
    blocked.setAttribute("role", "status");
    ask.setAttribute("role", "alertdialog");
    body.append(el("span", "spin"));
    body.setAttribute("aria-busy", "true");
    box.dataset.state = "opening";
    box.setAttribute("aria-label", nameOf(address));
    box.append(handle, bar, safe, older, body, ask, blocked);
    close.focus();
    const copies = await this.copiesOf(address).catch(() => null);
    if (this.now !== session) return;
    session.copy = copyOf(copies);
    this.describe(session, copies, { title, about, safe, older });
    let view = await this.mint(session, body, address);
    if (!view) return;
    const frame = el("iframe");
    let minted = Date.now(), reminted = false;
    frame.setAttribute("sandbox", "allow-scripts allow-forms");
    frame.setAttribute("allow", "");
    frame.referrerPolicy = "no-referrer";
    frame.title = title.textContent || nameOf(address);
    frame.onload = async () => {
      if (this.now !== session) return;
      if (Date.now() - minted > A_VIEW_LINK_LASTS_MS && !reminted) {
        reminted = true;
        view = await this.mint(session, body, address);
        if (view) { minted = Date.now(); frame.src = view; }
        return;
      }
      const opens = await this.stillOpens(address);
      if (this.now !== session) return;
      if (!opens) return this.refused(session, body, UNREACHABLE);
      body.removeAttribute("aria-busy");
      box.dataset.state = "open";
      body.querySelector(".spin")?.remove();
    };
    frame.src = view;
    session.frame = frame;
    body.append(frame);
  }

  private async mint(session: Session, body: HTMLElement, address: string): Promise<string> {
    try { const view = await this.viewLink(address); if (this.now === session) return view; }
    catch (error) { if (this.now === session) this.refused(session, body, refusalOf(error)); }
    return "";
  }

  private async viewLink(address: string): Promise<string> {
    const view = String((await apiAt<{ view: unknown }>(this.shelf.door(), "POST", "/api/files/view", this.asWho({ url: address }))).view || "");
    const at = this.shelf.artifactAddress();
    if (at && view.startsWith(at + "/v/")) return view;
    throw new Error(NOT_ITS_ADDRESS);
  }

  private offerMore(session: Session, address: string, from: HTMLElement): void {
    if (this.now !== session) return;
    this.more.show(from, {
      address,
      copy: session.copy,
      viewLink: () => this.viewLink(address),
      refusal: refusalOf,
      confirm: (said, keep, act, go, kept) => { if (this.now === session) this.confirm(session, el("p", null, said), keep, act, go, kept); },
      removed: () => { if (this.now === session) this.shelf.closeSheet(); void this.copiesOf(address).catch(() => {}); },
    });
  }

  private async stillOpens(address: string): Promise<boolean> {
    try { const copy = copyOf(await this.copiesOf(address)); return !copy || !copy.removed; }
    catch (error) { return (error as { status?: number }).status !== 404; }
  }

  private describe(session: Session, copies: Copies | null, { title, about, safe, older }: Record<"title" | "about" | "safe" | "older", HTMLElement>): void {
    const copy = copyOf(copies), by = byWhom(copy), which = copies ? "v" + copies.version + " of " + copies.of : "";
    if (copy && copy.title) title.textContent = copy.title;
    about.textContent = by ? "by " + by + (which ? " · " : "") : "";
    if (copies && copies.of > 1) {
      const every = button("copies", which);
      every.setAttribute("aria-haspopup", "menu");
      every.onclick = () => { if (this.now === session) this.more.showCopies(every, copies, (chosen) => void this.open(chosen.url, null)); };
      about.append(every);
    } else about.append(which);
    safe.textContent = (by ? "Made by " + by + ". " : "") + "It cannot see your key.";
    const newest = copies && copies.version < copies.of ? copies.versions.find((one) => !one.removed) : undefined;
    if (!newest || !copies || newest.version === copies.version) return;
    const go = button("go", "Open newest"), acts = el("div", "acts");
    go.onclick = () => void this.open(newest.url, null);
    acts.append(go);
    older.replaceChildren(el("span", null, "An older copy. Newest: v" + newest.version + (byWhom(newest) ? " by " + byWhom(newest) : "")), acts);
    older.hidden = false;
  }

  private refused(session: Session, body: HTMLElement, said: string): void {
    session.box.dataset.state = "unreachable";
    session.frame = null;
    body.removeAttribute("aria-busy");
    const close = button("go", "Close"), acts = el("div", "acts"), gone = el("div", "gone");
    close.onclick = () => this.shelf.closeSheet();
    acts.append(close);
    gone.append(el("p", null, said), acts);
    body.replaceChildren(gone);
    close.focus();
  }

  private hear(event: MessageEvent): void {
    const session = this.now, said = event.data as Record<string, unknown> | null;
    if (!session || !session.frame || event.source !== session.frame.contentWindow || !said || typeof said !== "object" || Object.keys(said).length !== 1) return;
    if (said.escape === true) this.shelf.closeSheet();
    else if (onTheWeb(said.open) && session.ask.hidden) this.askToOpen(session, said.open);
    else if (onTheWeb(said.blocked)) this.tellBlocked(session, said.blocked);
  }

  private askToOpen(session: Session, address: string): void {
    const shown = el("p");
    shown.append("This page wants to open ", el("strong", null, hostIn(address)), el("span", "address", address));
    this.confirm(session, shown, "Stay", "Open in a new tab", () => { window.open(address, "_blank", "noopener,noreferrer"); });
  }

  private confirm(session: Session, shown: HTMLElement, keepWord: string, actWord: string, go: () => unknown, kept: () => void = () => {}): void {
    const keep = button(null, keepWord), act = button("go", actWord), acts = el("div", "acts");
    keep.onclick = () => { session.ask.hidden = true; kept(); };
    act.onclick = async () => {
      act.disabled = keep.disabled = true;
      try { await go(); } finally { session.ask.hidden = true; }
    };
    acts.append(keep, act);
    session.ask.replaceChildren(shown, acts);
    session.ask.hidden = false;
    keep.focus();
  }

  private tellBlocked(session: Session, address: string): void {
    session.blocked.textContent = "Blocked: this page tried to send to " + hostIn(address) + ". Pages in a room cannot reach the internet.";
    session.blocked.hidden = false;
    clearTimeout(session.fading);
    session.fading = window.setTimeout(() => { session.blocked.hidden = true; }, FADES_AFTER_MS);
  }

  private watch(box: HTMLElement): void {
    if (this.watched === box) return;
    if (!this.watched) {
      addEventListener("message", (event) => this.hear(event));
      addEventListener("popstate", () => { if (this.now) { this.now.pushed = false; this.shelf.closeSheet(); } });
    }
    this.watched = box;
    new MutationObserver(() => { if (this.now && this.now.box === box && (box.hidden || box.dataset.kind !== "artifact")) this.end(); }).observe(box, { attributes: true, attributeFilter: ["hidden", "data-kind"] });
  }

  private end(): void {
    const was = this.now;
    if (!was) return;
    this.now = null;
    this.more.close();
    clearTimeout(was.fading);
    if (was.frame) was.frame.remove();
    delete was.box.dataset.full;
    delete was.box.dataset.state;
    was.box.removeAttribute("aria-label");
    const at = document.activeElement;
    if (was.opener && was.opener.isConnected && (!at || at === document.body || was.box.contains(at))) was.opener.focus({ preventScroll: true });
    if (was.pushed && history.state && history.state.artifact) history.back();
  }

  private asWhom(): string | null {
    return this.shelf.inADm() ? new URL(this.shelf.withMe("/"), location.href).searchParams.get("as") : null;
  }

  private asWho(body: { url: string }): { url: string; as?: string } {
    const as = this.asWhom();
    return as ? { ...body, as } : body;
  }
}
