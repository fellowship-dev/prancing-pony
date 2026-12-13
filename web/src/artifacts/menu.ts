import { apiAt } from "../api.ts";
import { copyOut, el, place } from "../dom.ts";
import type { Shelf } from "../pictures.ts";
import { glyphOf, type Shape } from "../shapes.ts";
import { nameOf, type Copy } from "./viewer.ts";

export interface Asked {
  address: string;
  copy: Copy | undefined;
  viewLink(): Promise<string>;
  refusal(error: unknown): string;
  confirm(said: string, keep: string, act: string, go: () => Promise<void>, kept: () => void): void;
  removed(): void;
}

const COPIED = "Link copied. It opens only for people who read this room.";
const TAB_BLOCKED = "This browser blocked the new tab. Allow pop-ups for this page and try again.";

function row(shape: Shape, text: string, act: () => void): HTMLButtonElement {
  const one = el("button", "row"), glyph = el("span", "glyph");
  one.type = "button";
  glyph.append(glyphOf(shape));
  one.append(glyph, el("span", "name", text));
  one.onclick = act;
  return one;
}

export class More {
  private readonly shelf: Shelf;
  private readonly save: (address: string) => void;
  private layer: HTMLElement | null = null;

  constructor(shelf: Shelf, save: (address: string) => void) {
    this.shelf = shelf;
    this.save = save;
  }

  private mayRemove(copy: Copy | undefined): boolean {
    const me = this.shelf.me();
    return !!me && !this.shelf.guest() && !!copy && !copy.removed && (me.nick.startsWith("@") || copy.by === me.nick);
  }

  close(): void {
    if (this.layer) this.layer.remove();
    this.layer = null;
  }

  show(from: HTMLElement, asked: Asked): void {
    this.close();
    const layer = el("div", "more-layer"), list = el("div", "menu");
    this.layer = layer;
    list.setAttribute("role", "menu");
    list.setAttribute("aria-label", "More");
    const close = () => { if (this.layer === layer) this.close(); from.setAttribute("aria-expanded", "false"); };
    const then = (act: () => void) => () => { from.focus(); close(); act(); };
    list.append(
      row("down", "Download " + nameOf(asked.address), then(() => this.save(asked.address))),
      row("link", "Copy link", then(() => void this.copyLink(asked.address))),
      row("tab", "Open in its own tab", then(() => void this.ownTab(asked))),
    );
    if (this.mayRemove(asked.copy)) {
      const remove = row("trash", "Remove this copy", then(() => this.askToRemove(from, asked)));
      remove.dataset.kind = "danger";
      list.append(remove);
    }
    for (const one of list.children) one.setAttribute("role", "menuitem");
    layer.onclick = (event) => { if (event.target === layer) { from.focus(); close(); } };
    layer.onkeydown = (event) => { if (event.key === "Escape") { event.stopPropagation(); from.focus(); close(); } };
    layer.append(list);
    document.body.append(layer);
    layer.dataset.placement = place(list, from) ? "sheet" : "popover";
    from.setAttribute("aria-expanded", "true");
    (list.firstElementChild as HTMLElement).focus();
  }

  private async copyLink(address: string): Promise<void> {
    this.shelf.note(await copyOut(address) ? COPIED : "This browser would not copy it. The link is " + address);
  }

  private async ownTab(asked: Asked): Promise<void> {
    const tab = window.open("", "_blank");
    if (!tab) return this.shelf.note(TAB_BLOCKED);
    tab.opener = null;
    let view = "";
    try { view = await asked.viewLink(); }
    catch (error) {
      tab.close();
      return this.shelf.note(asked.refusal(error));
    }
    tab.location.replace(view);
  }

  private askToRemove(from: HTMLElement, asked: Asked): void {
    const copy = asked.copy, which = nameOf(asked.address) + (copy ? " v" + copy.version : "");
    asked.confirm("Remove " + which + "? Nobody in the room can open this copy again.", "Keep it", "Remove", async () => {
      const me = this.shelf.me();
      try { await apiAt(this.shelf.door(), "POST", "/api/files/remove", me ? { url: asked.address, as: me.as } : { url: asked.address }); }
      catch (error) {
        this.shelf.note("Not removed: " + (error as Error).message);
        return from.focus();
      }
      asked.removed();
    }, () => from.focus());
  }
}
