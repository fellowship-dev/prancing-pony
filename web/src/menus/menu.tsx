import { effect, signal } from "@preact/signals";

export interface OnTheMenus {
  shade(wanted: boolean): void;
  closeDrawers(): void;
}

const MENUS = ["youMenu", "roomMenu", "settings"];
export const ON_A_PHONE = "(max-width: 760px)";
const GAP = 4, EDGE = 8;

const shown = signal<string | null>(null);
const offered = signal<Record<string, boolean>>({});
let answer: OnTheMenus = { shade: () => {}, closeDrawers: () => {} };

export const answerInTheMenus = (given: OnTheMenus) => { answer = given; };
export const offers = (id: string) => !!offered.value[id];

const at = (id: string) => document.getElementById(id);
const anchorOf = (id: string) => document.querySelector<HTMLElement>('[aria-controls="' + id + '"]');
const rowsOf = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>("button.row")].filter((row) => !row.hidden && !row.closest("[hidden]:not(.menu, #settings)"));
const openerOf = (id: string) => anchorOf(id === "settings" ? "youMenu" : id);
const stopsIn = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>("button, a[href], input, textarea, select, [tabindex]:not([tabindex='-1'])")].filter((one) => !one.closest("[hidden]") && one.getClientRects().length > 0);

export function showMenu(id: string | null) {
  const box = id && id !== shown.peek() ? at(id) : null;
  shown.value = box && (id === "settings" || rowsOf(box).length) ? id : null;
}

function place(box: HTMLElement, anchor: HTMLElement | null) {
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

function fillSettings(page: HTMLElement) {
  const inn = at("innName"), here = at("youHere");
  if (here) here.textContent = "You in " + (inn?.textContent || "this inn");
  for (const group of page.querySelectorAll<HTMLElement>("section.group")) {
    group.hidden = false;
    group.hidden = !rowsOf(group).length;
  }
}

function watchRows(box: HTMLElement) {
  const look = () => { offered.value = { ...offered.peek(), [box.id]: rowsOf(box).length > 0 }; };
  new MutationObserver(look).observe(box, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  look();
}

function keepTabIn(event: KeyboardEvent) {
  const page = event.currentTarget as HTMLElement;
  if (event.key !== "Tab" || page.hidden) return;
  const stops = stopsIn(page), first = stops[0], last = stops[stops.length - 1];
  if (!first || !last) return;
  const from = document.activeElement;
  if (event.shiftKey ? from === first || !page.contains(from) : from === last) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

export function mountMenus() {
  const you = at("youBtn"), settings = at("settingsBtn"), back = at("settingsBack"), page = at("settings");
  for (const id of MENUS) { const box = at(id); if (box && id !== "settings") watchRows(box); }
  if (page) page.addEventListener("keydown", keepTabIn);
  if (you) you.addEventListener("click", () => showMenu("youMenu"));
  if (settings) settings.addEventListener("click", () => { answer.closeDrawers(); showMenu("settings"); });
  if (back) back.addEventListener("click", () => showMenu(null));
  document.addEventListener("click", (event) => {
    const id = shown.peek(), box = id && id !== "settings" ? at(id) : null, anchor = id ? anchorOf(id) : null, target = event.target as Node;
    if (box && !box.contains(target) && !(anchor && anchor.contains(target)) && target.isConnected) showMenu(null);
  });
  let was: string | null = null;
  effect(() => {
    const id = shown.value, closing = was && was !== id ? at(was) : null;
    const opener = closing && closing.contains(document.activeElement) && was ? openerOf(was) : null;
    was = id;
    let shaded = false;
    for (const name of MENUS) {
      const box = at(name), anchor = anchorOf(name), open = name === id;
      if (!box) continue;
      if (anchor) anchor.setAttribute("aria-expanded", String(open));
      if (open && name === "settings") fillSettings(box);
      box.hidden = !open;
      if (!open) continue;
      shaded = name === "settings" || place(box, anchor);
      const first = name === "settings" ? at("settingsBack") : rowsOf(box)[0];
      if (first) first.focus({ preventScroll: true });
    }
    answer.shade(shaded);
    if (opener && !id) opener.focus({ preventScroll: true });
  });
}
