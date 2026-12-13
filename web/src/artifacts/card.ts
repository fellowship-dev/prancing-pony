import { apiAt } from "../api.ts";
import { el } from "../dom.ts";
import type { Shelf } from "../pictures.ts";
import { glyphOf } from "../shapes.ts";
import { byWhom, nameOf, Viewer, type Copies } from "./viewer.ts";

const AN_ARTIFACT = /\.html$/i;

export const namesAnArtifact = (address: string) => AN_ARTIFACT.test(address);

const sizeOf = (bytes: number) => (bytes < 1024 ? bytes + " B" : bytes < 1024 * 1024 ? Math.round(bytes / 1024) + " KB" : (bytes / 1024 / 1024).toFixed(1) + " MB");

interface Card {
  link: HTMLAnchorElement;
  address: string;
  title: HTMLElement;
  about: HTMLElement;
  hint: HTMLElement;
}

export class Artifacts {
  readonly viewer: Viewer;
  private readonly shelf: Shelf;
  private asking = new Map<string, Promise<Copies>>();
  private cards = new Map<string, Set<Card>>();

  constructor(shelf: Shelf, save: (address: string) => void) {
    this.shelf = shelf;
    this.viewer = new Viewer(shelf, (address) => this.copies(address), save);
  }

  copies(address: string): Promise<Copies> {
    const asking = this.asking.get(address);
    if (asking) return asking;
    const path = "/api/files/versions?url=" + encodeURIComponent(address);
    const asked = apiAt<Copies>(this.shelf.door(), "GET", this.shelf.inADm() ? this.shelf.withMe(path) : path);
    this.asking.set(address, asked);
    const settled = () => { if (this.asking.get(address) === asked) this.asking.delete(address); };
    asked.then((copies) => { settled(); this.show(copies); }, settled);
    return asked;
  }

  forget(): void {
    this.asking = new Map();
    this.cards = new Map();
  }

  card(link: HTMLAnchorElement, address: string, save: (() => void) | null): void {
    const band = el("span", "band"), words = el("span", "words"), title = el("span", "title", nameOf(address)), about = el("span", "about", ""), hint = el("span", "hint", save ? "Download to view" : "Tap to open");
    band.append(glyphOf("page"));
    words.append(title, about, hint);
    link.className = "artifact";
    link.removeAttribute("href");
    link.removeAttribute("target");
    link.setAttribute("role", "button");
    link.tabIndex = 0;
    link.dataset.artifact = address;
    link.replaceChildren(band, words);
    const open = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      if (save) return save();
      if (!link.classList.contains("removed")) void this.viewer.open(address, link);
    };
    link.onclick = open;
    link.onkeydown = (event) => { if (event.key === "Enter" || event.key === " ") open(event); };
    if (save) return;
    const name = nameOf(address), drawn = this.cards.get(name) || new Set<Card>();
    drawn.add({ link, address, title, about, hint });
    this.cards.set(name, drawn);
    void this.copies(address).catch(() => {});
  }

  private show(copies: Copies): void {
    const drawn = this.cards.get(copies.name);
    if (!drawn) return;
    for (const card of [...drawn]) {
      if (!card.link.isConnected && card.link.dataset.shown) { drawn.delete(card); continue; }
      const copy = copies.versions.find((one) => one.url === card.address);
      if (!copy) continue;
      const by = byWhom(copy);
      card.link.dataset.shown = "1";
      card.title.textContent = copy.title || nameOf(card.address);
      card.link.classList.toggle("removed", !!copy.removed);
      if (copy.removed) {
        card.link.setAttribute("aria-disabled", "true");
        card.title.textContent = nameOf(card.address) + " v" + copy.version + " was removed" + (copy.removed.by ? " by " + copy.removed.by.replace("@", "") : "");
        card.about.textContent = card.hint.textContent = "";
        continue;
      }
      card.about.textContent = [by ? "by " + by : "", "v" + copy.version + (copy.version < copies.of ? " of " + copies.of : ""), copy.bytes ? sizeOf(copy.bytes) : ""].filter(Boolean).join(" · ");
    }
  }
}
