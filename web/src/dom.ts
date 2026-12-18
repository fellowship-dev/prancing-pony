export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string | null, text?: string | null): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

const hallColours = new Map<HTMLMetaElement, string>();
const LIGHT_AND_DARK = /^light-dark\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)$/;

export function wearTint(tint: string): void {
  const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
  metas.forEach((meta) => { if (!hallColours.has(meta)) hallColours.set(meta, meta.content); });
  const root = document.documentElement;
  root.dataset.tint = tint;
  const page = tint === "hall" ? null : LIGHT_AND_DARK.exec(getComputedStyle(root).getPropertyValue("--surface-page").trim());
  metas.forEach((meta) => { meta.content = (page && page[/dark/.test(meta.media) ? 2 : 1]) || hallColours.get(meta) || meta.content; });
}

export const ON_A_PHONE = "(max-width: 760px)";
const GAP = 4, EDGE = 8;

export function place(box: HTMLElement, anchor: HTMLElement | null) {
  box.style.left = box.style.top = box.style.bottom = "";
  const sheet = matchMedia(ON_A_PHONE).matches || !anchor;
  box.dataset.placement = sheet ? "sheet" : "popover";
  if (sheet || !anchor) return sheet;
  const from = anchor.getBoundingClientRect(), wide = box.getBoundingClientRect().width;
  box.style.left = Math.max(EDGE, Math.min(from.left, innerWidth - wide - EDGE)) + "px";
  if (from.top > innerHeight / 2) box.style.bottom = innerHeight - from.top + GAP + "px";
  else box.style.top = from.bottom + GAP + "px";
  return false;
}

export const pointsByTouch = () => matchMedia("(pointer: coarse)").matches;

export function selectAll(shown: HTMLElement) {
  if (shown instanceof HTMLInputElement) return shown.select();
  const range = document.createRange();
  range.selectNodeContents(shown);
  getSelection()?.removeAllRanges();
  getSelection()?.addRange(range);
}

export async function copyOut(text: string, shown?: HTMLElement | null): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; }
  catch { if (shown) selectAll(shown); return false; }
}
