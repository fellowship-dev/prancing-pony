import { apiAt } from "../api.ts";
import { copyOut, el } from "../dom.ts";
import { ON_A_PHONE } from "../menus/menu.tsx";
import type { Shelf } from "../pictures.ts";
import { glyphOf, type Shape } from "../shapes.ts";
import { nameOf, type Copy } from "./viewer.ts";

export interface Asked {
  address: string;
  copy: Copy | undefined;
  confirm: HTMLElement;
  viewLink(): Promise<string>;
  refusal(error: unknown): string;
  removed(): void;
}

const COPIED = "Link copied. It opens only for people who read this room.";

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

  constructor(shelf: Shelf, save: (address: string) => void) {
    this.shelf = shelf;
    this.save = save;
  }

  private mayRemove(copy: Copy | undefined): boolean {
    const me = this.shelf.me();
    return !!me && !!copy && !copy.removed && (me.nick.startsWith("@") || copy.by === me.nick);
  }

  show(box: HTMLElement, from: HTMLElement, asked: Asked): void {
    box.querySelector(".more")?.remove();
    const layer = el("div", "more"), list = el("div", "menu");
    list.setAttribute("role", "menu");
    list.setAttribute("aria-label", "More");
    list.dataset.placement = matchMedia(ON_A_PHONE).matches ? "sheet" : "popover";
    const close = () => { layer.remove(); from.setAttribute("aria-expanded", "false"); };
    const then = (act: () => void) => () => { close(); act(); };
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
    layer.onclick = (event) => { if (event.target === layer) { close(); from.focus(); } };
    layer.onkeydown = (event) => { if (event.key === "Escape") { event.stopPropagation(); close(); from.focus(); } };
    layer.append(list);
    box.append(layer);
    from.setAttribute("aria-expanded", "true");
    (list.firstElementChild as HTMLElement).focus();
  }

  private async copyLink(address: string): Promise<void> {
    this.shelf.note(await copyOut(address) ? COPIED : "This browser would not copy it. The link is " + address);
  }

  private async ownTab(asked: Asked): Promise<void> {
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    let view = "";
    try { view = await asked.viewLink(); }
    catch (error) {
      if (tab) tab.close();
      return this.shelf.note(asked.refusal(error));
    }
    if (tab) tab.location.replace(view);
    else window.open(view, "_blank", "noopener,noreferrer");
  }

  private askToRemove(from: HTMLElement, asked: Asked): void {
    const keep = el("button", null, "Keep it"), go = el("button", "go", "Remove"), acts = el("div", "acts");
    const copy = asked.copy, which = nameOf(asked.address) + (copy ? " v" + copy.version : "");
    keep.type = go.type = "button";
    keep.onclick = () => { asked.confirm.hidden = true; from.focus(); };
    go.onclick = async () => {
      go.disabled = true;
      const me = this.shelf.me();
      try { await apiAt(this.shelf.door(), "POST", "/api/files/remove", me ? { url: asked.address, as: me.as } : { url: asked.address }); }
      catch (error) {
        asked.confirm.hidden = true;
        return this.shelf.note("Not removed: " + (error as Error).message);
      }
      asked.removed();
    };
    acts.append(keep, go);
    asked.confirm.replaceChildren(el("p", null, "Remove " + which + "? Nobody in the room can open this copy again."), acts);
    asked.confirm.hidden = false;
    keep.focus();
  }
}
