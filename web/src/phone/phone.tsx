import { effect, signal } from "@preact/signals";
import { render } from "preact";
import { ON_A_PHONE } from "../dom.ts";
import { Glyph } from "../glyph.tsx";
import { myAgentsUrl } from "../home/home.tsx";
import { store } from "../inns.ts";
import { notifyChosen } from "../notify.ts";
import type { Shape } from "../shapes.ts";
import { phoneVersion } from "./switch.ts";
import { mountYou } from "./you.tsx";

export type View = "rooms" | "room" | "you";

export interface OnThePhone {
  syncShade(): void;
  refreshRooms(): void;
}

let answer: OnThePhone = { syncShade: () => {}, refreshRooms: () => {} };
export const answerOnThePhone = (given: OnThePhone) => { answer = given; };

const narrow = matchMedia(ON_A_PHONE);
export const onPhone = () => phoneVersion && narrow.matches;

export const view = signal<View>("room");
export const showView = (to: View) => { view.value = to; };

export function landOnList() {
  if (!onPhone()) return;
  showView("rooms");
  answer.refreshRooms();
}

const press = (id: string) => document.getElementById(id)?.click();

function Tab({ to, label, shape }: { to: View; label: string; shape: Shape }) {
  const here = view.value === to;
  return (
    <button type="button" class="tab" aria-current={here ? "page" : undefined} onClick={() => { showView(to); if (to === "rooms") answer.refreshRooms(); }}>
      <Glyph shape={shape} />
      <span>{label}</span>
    </button>
  );
}

function Tabs() {
  return (
    <>
      <Tab to="rooms" label="Rooms" shape="hash" />
      <a class="tab" href={myAgentsUrl}>
        <Glyph shape="link" />
        <span>Agents</span>
      </a>
      <Tab to="you" label="You" shape="person" />
    </>
  );
}

const ASKED = "notifyAsked";
const answered = signal(notifyChosen() || store.get(ASKED) !== null);
const bellOffered = signal(false);

function PushAsk() {
  if (answered.value || !bellOffered.value) return null;
  const answerWith = (word: string) => { store.set(ASKED, word); answered.value = true; };
  return (
    <div class="offer">
      <p><strong>Hear when someone mentions you.</strong> This phone shows a notice, even with the page closed.</p>
      <div class="acts">
        <button type="button" class="go" onClick={() => { answerWith("on"); press("notifyBtn"); }}>Turn on</button>
        <button type="button" onClick={() => answerWith("no")}>Not now</button>
      </div>
    </div>
  );
}

function withBackArrow(button: HTMLElement | null) {
  const bars = button?.querySelector("svg");
  if (!bars) return;
  bars.classList.add("bars");
  bars.insertAdjacentHTML("afterend", '<svg class="back" viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg>');
}

function made(tag: "nav" | "section" | "div", id: string, label: string) {
  const one = document.createElement(tag);
  one.id = id;
  one.setAttribute("aria-label", label);
  return one;
}

function follow(app: HTMLElement, list: HTMLElement) {
  const rooms = document.getElementById("roomsBtn");
  const draw = () => {
    rooms?.setAttribute("aria-label", onPhone() ? "Back to rooms" : "Rooms");
    if (!onPhone()) { delete app.dataset.view; return; }
    const listed = view.value === "rooms";
    app.dataset.view = view.value;
    if (list.classList.contains("open") !== listed) { list.classList.toggle("open", listed); answer.syncShade(); }
  };
  effect(draw);
  narrow.addEventListener("change", draw);
  new MutationObserver(() => {
    if (!onPhone()) return;
    const open = list.classList.contains("open");
    if (open && view.peek() !== "rooms") showView("rooms");
    if (!open && view.peek() === "rooms") showView("room");
  }).observe(list, { attributes: true, attributeFilter: ["class"] });
}

export function mountPhone(app: HTMLElement) {
  const list = document.getElementById("rooms");
  if (!phoneVersion || !list) return;
  document.documentElement.dataset.phone = "1";
  withBackArrow(document.getElementById("roomsBtn"));
  const tabs = made("nav", "tabs", "Sections"), you = made("section", "youPage", "You");
  app.after(you, tabs);
  const scroll = list.querySelector(".scroll");
  if (scroll) {
    const ask = made("div", "pushAsk", "Notifications");
    scroll.prepend(ask);
    render(<PushAsk />, ask);
  }
  const bell = document.getElementById("notifyBtn");
  if (bell) {
    const look = () => { bellOffered.value = !bell.hidden; if (notifyChosen()) answered.value = true; };
    look();
    new MutationObserver(look).observe(bell, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
  }
  render(<Tabs />, tabs);
  mountYou(you, () => view.value === "you");
  follow(app, list);
}
