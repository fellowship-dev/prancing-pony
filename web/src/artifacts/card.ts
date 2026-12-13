import { el } from "../dom.ts";
import { glyphOf } from "../shapes.ts";
import type { Shelf } from "../pictures.ts";
import { byWhom, copyOf, nameOf, Viewer, type Copies } from "./viewer.ts";

const AN_ARTIFACT = /\.html$/i;

export const namesAnArtifact = (address: string) => AN_ARTIFACT.test(address);

const sizeOf = (bytes: number) => (bytes < 1024 ? bytes + " B" : bytes < 1024 * 1024 ? Math.round(bytes / 1024) + " KB" : (bytes / 1024 / 1024).toFixed(1) + " MB");

export class Artifacts {
  readonly viewer: Viewer;
  private readonly toCome: IntersectionObserver;
  private readonly fillers = new WeakMap<Element, () => Promise<void>>();
  private kept = new Map<string, Promise<Copies>>();

  constructor(shelf: Shelf) {
    this.viewer = new Viewer(shelf);
    this.toCome = new IntersectionObserver((seen) => {
      for (const one of seen) if (one.isIntersecting) { this.toCome.unobserve(one.target); void this.fillers.get(one.target)?.(); }
    }, { rootMargin: "300px" });
  }

  copies(address: string): Promise<Copies> {
    const known = this.kept.get(address);
    if (known) return known;
    const kept = this.kept, asked = this.viewer.copiesOf(address);
    asked.catch(() => { if (kept.get(address) === asked) kept.delete(address); });
    kept.set(address, asked);
    return asked;
  }

  forget(): void {
    this.kept = new Map();
    this.toCome.disconnect();
  }

  card(link: HTMLAnchorElement, address: string): void {
    const band = el("span", "band"), words = el("span", "words"), title = el("span", "title", nameOf(address)), about = el("span", "about", ""), hint = el("span", "hint", "Tap to open");
    let copies: Copies | null = null;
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
      if (link.classList.contains("removed")) return;
      void this.viewer.open(address, copies);
    };
    link.onclick = open;
    link.onkeydown = (event) => { if (event.key === "Enter" || event.key === " ") open(event); };
    this.fillers.set(link, async () => {
      let got: Copies;
      try { got = await this.copies(address); } catch { return; }
      copies = got;
      const copy = copyOf(got), by = byWhom(copy);
      if (!copy) return;
      if (copy.title) title.textContent = copy.title;
      if (copy.removed) {
        link.classList.add("removed");
        link.setAttribute("aria-disabled", "true");
        title.textContent = nameOf(address) + " v" + copy.version + " was removed" + (copy.removed.by ? " by " + copy.removed.by.replace("@", "") : "");
        about.textContent = hint.textContent = "";
        return;
      }
      about.textContent = [by ? "by " + by : "", "v" + copy.version + (got.version < got.of ? " of " + got.of : ""), copy.bytes ? sizeOf(copy.bytes) : ""].filter(Boolean).join(" · ");
    });
    this.toCome.observe(link);
  }
}
