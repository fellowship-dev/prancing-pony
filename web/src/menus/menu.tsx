import { effect, signal } from "@preact/signals";

export interface OnTheMenus {
  shade(wanted: boolean): void;
  closeDrawers(): void;
}

const MENUS = ["youMenu", "roomMenu", "settings"];
const ON_A_PHONE = "(max-width: 760px)";
const GAP = 4, EDGE = 8;

const shown = signal<string | null>(null);
let answer: OnTheMenus = { shade: () => {}, closeDrawers: () => {} };

export const answerInTheMenus = (given: OnTheMenus) => { answer = given; };

const at = (id: string) => document.getElementById(id);
const anchorOf = (id: string) => document.querySelector<HTMLElement>('[aria-controls="' + id + '"]');
const rowsOf = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>("button.row")].filter((row) => !row.hidden && !row.closest("[hidden]:not(.menu, #settings)"));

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

export function mountMenus() {
  const you = at("youBtn"), settings = at("settingsBtn"), back = at("settingsBack");
  if (you) you.addEventListener("click", () => showMenu("youMenu"));
  if (settings) settings.addEventListener("click", () => { answer.closeDrawers(); showMenu("settings"); });
  if (back) back.addEventListener("click", () => showMenu(null));
  document.addEventListener("click", (event) => {
    const id = shown.peek(), box = id && id !== "settings" ? at(id) : null, anchor = id ? anchorOf(id) : null, target = event.target as Node;
    if (box && !box.contains(target) && !(anchor && anchor.contains(target)) && target.isConnected) showMenu(null);
  });
  effect(() => {
    const id = shown.value;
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
  });
}
