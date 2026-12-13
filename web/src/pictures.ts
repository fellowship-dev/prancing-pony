import type { Door } from "./api.ts";
import { el } from "./dom.ts";
import { Artifacts, namesAnArtifact } from "./artifacts/card.ts";

export interface Shelf {
  door(): Door;
  me(): { nick: string; as: string } | null;
  guest(): boolean;
  inADm(): boolean;
  withMe(path: string): string;
  note(text: string): void;
  artifactAddress(): string | null;
  sheetFor(kind: string): HTMLElement;
  closeSheet(): void;
}

const FILE_KEPT_BY_THE_INN = /^\/files\/[0-9a-f]{32}\/[A-Za-z0-9._-]{1,80}$/;
const PICTURE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif" };

export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_LOGO_BYTES = 1024 * 1024;
const logos = new Map<string, Promise<string>>();

class Unreached extends Error {}

const pictureType = (address: string): string | undefined => PICTURE_TYPES[(address.split(".").pop() || "").toLowerCase()];
const nameOf = (address: string) => address.split("/").pop() || "";
const reasonOf = (error: unknown) => (error as Error).message;

export class Pictures {
  readonly shelf: Shelf;
  readonly toCome: IntersectionObserver;
  readonly artifacts: Artifacts;
  private readonly fetchers = new WeakMap<Element, () => Promise<void>>();
  private kept = new Map<string, Promise<string>>();

  constructor(shelf: Shelf) {
    this.shelf = shelf;
    this.artifacts = new Artifacts(shelf, (address) => void this.save(address));
    this.toCome = new IntersectionObserver((seen) => {
      for (const one of seen) if (one.isIntersecting) { this.toCome.unobserve(one.target); void this.fetchers.get(one.target)?.(); }
    }, { rootMargin: "300px" });
  }

  attach(link: HTMLAnchorElement, url: URL): void {
    if (url.origin !== (this.shelf.door().base || location.origin) || !FILE_KEPT_BY_THE_INN.test(url.pathname)) return;
    const address = url.origin + url.pathname;
    if (pictureType(address)) this.show(link, address);
    else if (namesAnArtifact(address)) this.artifacts.card(link, address, this.shelf.artifactAddress() ? null : () => void this.save(address));
    else link.onclick = (event) => { event.preventDefault(); void this.save(address); };
  }

  file(address: string): Promise<string> {
    const known = this.kept.get(address);
    if (known) return known;
    const kept = this.kept, fetched = this.fetchFile(address);
    fetched.catch(() => { if (kept.get(address) === fetched) kept.delete(address); });
    kept.set(address, fetched);
    return fetched;
  }

  async fetchFile(address: string): Promise<string> {
    const shelf = this.shelf, at = shelf.inADm() ? shelf.withMe(address) : address, key = shelf.door().key;
    let answer: Response;
    try { answer = await fetch(at, { headers: key ? { authorization: "Bearer " + key } : {} }); }
    catch { throw new Unreached("the inn could not be reached"); }
    if (!answer.ok) throw new Error(String(((await answer.json().catch(() => ({}))) as { error?: unknown }).error || "the inn answered " + answer.status));
    return URL.createObjectURL(new Blob([await answer.blob()], { type: pictureType(address) || "application/octet-stream" }));
  }

  forget = (): void => {
    for (const fetched of this.kept.values()) fetched.then((held) => URL.revokeObjectURL(held), () => {});
    this.kept = new Map();
    this.toCome.disconnect();
    this.artifacts.forget();
  };

  show(link: HTMLAnchorElement, address: string): void {
    const name = nameOf(address), picture = el("img", "shot");
    const unshown = (reason: string) => link.replaceWith(el("span", "unshown", "Picture " + name + " is not shown: " + reason));
    picture.alt = name;
    this.fetchers.set(picture, async () => {
      picture.onerror = () => unshown("this page cannot draw it");
      try { picture.src = link.href = await this.file(address); }
      catch (error) {
        if (!(error instanceof Unreached)) return unshown(reasonOf(error));
        const reason = error.message;
        picture.onerror = () => unshown(reason);
        picture.src = link.href = address;
      }
    });
    link.removeAttribute("href");
    link.replaceChildren(picture);
    this.toCome.observe(picture);
  }

  async save(address: string): Promise<void> {
    const save = el("a"); save.download = nameOf(address);
    try { save.href = await this.file(address); }
    catch (error) {
      if (!(error instanceof Unreached)) return this.shelf.note("Not opened: " + reasonOf(error));
      save.href = address; save.target = "_blank"; save.rel = "noopener noreferrer";
    }
    save.click();
  }
}

async function fetchLogo(address: string): Promise<string> {
  const answer = await fetch(address, { redirect: "error" });
  const type = ((answer.headers.get("content-type") || "").split(";")[0] || "").trim().toLowerCase();
  if (!answer.ok || !LOGO_TYPES.includes(type) || Number(answer.headers.get("content-length")) > MAX_LOGO_BYTES) throw new Error("the inn answered no logo");
  const picture = await answer.blob();
  if (picture.size > MAX_LOGO_BYTES) throw new Error("the inn's logo is over 1 MB");
  return URL.createObjectURL(new Blob([picture], { type }));
}

export function logoOf(one: { base: string; logo?: string | null }): Promise<string> | null {
  let home: URL, at: URL;
  try { home = new URL(one.base || location.origin); at = new URL(one.logo || "", home); } catch { return null; }
  if (!one.logo || at.origin !== home.origin) return null;
  const known = logos.get(at.href);
  if (known) return known;
  const fetched = fetchLogo(at.href);
  fetched.catch(() => { if (logos.get(at.href) === fetched) logos.delete(at.href); });
  logos.set(at.href, fetched);
  return fetched;
}

export function logoUnfit(picture: File | null): string | null {
  if (!picture) return "Choose a picture first.";
  if (!LOGO_TYPES.includes(picture.type)) return "A logo is a PNG, JPEG or WebP picture. Choose one of those.";
  if (picture.size > MAX_LOGO_BYTES) return "This picture is over 1 MB. A logo is at most 1 MB.";
  return null;
}

const LOGO_REFUSALS: Record<number, string> = {
  400: "A logo is a PNG, JPEG or WebP picture whose contents match its type.",
  403: "Only the innkeeper changes the inn's logo.",
  413: "A logo is at most 1 MB.",
};

export interface Look {
  src: string | null;
  kind: string;
  forget: () => void;
}

export function preview(file: File): Look {
  const name = file.name || "file";
  if (!file.type.startsWith("image/")) return { src: null, kind: (name.includes(".") ? name.split(".").pop() || "" : "file").slice(0, 4).toUpperCase(), forget: () => {} };
  const src = URL.createObjectURL(file);
  return { src, kind: "", forget: () => URL.revokeObjectURL(src) };
}

export const logoRefusal = (error: Error & { status?: number }): string => LOGO_REFUSALS[error.status || 0] || error.message;
