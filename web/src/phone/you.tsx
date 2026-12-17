import { signal } from "@preact/signals";
import { render } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { current, rooms } from "../session.ts";

const GROUPS: { label: () => string; rows: string[] }[] = [
  { label: () => "You", rows: ["meBtn", "keyBtn"] },
  { label: () => "This phone", rows: ["notifyBtn"] },
  { label: () => roomHeading(), rows: ["noteBtn", "archiveBtn", "leaveDmBtn", "closeBtn"] },
  { label: () => "This inn", rows: ["dmsBtn", "connectAgentBtn", "inviteBtn", "logoBtn", "unlogoBtn", "settingsBtn", "leaveBtn"] },
  { label: () => "", rows: ["logoutBtn"] },
];

const WATCHED = ["youBtn", "youMenu", "roomMenu", "settings"];

const changed = signal(0);

function roomHeading() {
  const name = current.value;
  const room = rooms.value.find((one) => one.name === name);
  return name && room && !room.dm ? "#" + name : "This room";
}

const at = (id: string) => document.getElementById(id);
const offered = (id: string) => { const one = at(id); return !!one && !one.hidden; };

function copied(node: Node) {
  const one = node.cloneNode(true);
  if (one instanceof Element) for (const named of [one, ...one.querySelectorAll("[id]")]) named.removeAttribute("id");
  return one;
}

function useCopyOf(from: HTMLElement) {
  const own = useRef<HTMLElement>(null);
  useLayoutEffect(() => { if (own.current) own.current.replaceChildren(...[...from.childNodes].map(copied)); });
  return (one: HTMLElement | null) => { own.current = one; };
}

function Me({ from }: { from: HTMLElement }) {
  return <div class="me" ref={useCopyOf(from)} />;
}

const wordsOf = (from: HTMLElement) => [".name", ".hint"].map((part) => from.querySelector(part)?.textContent?.trim()).filter(Boolean).join(", ");

function Row({ from }: { from: HTMLElement }) {
  return <button type="button" class="row" data-for={from.id} aria-label={wordsOf(from)} ref={useCopyOf(from)} onClick={() => from.click()} />;
}

function Group({ label, rows }: { label: string; rows: string[] }) {
  const shown = rows.filter(offered);
  if (!shown.length) return null;
  return (
    <section class="group">
      {label ? <h3 class="label">{label}</h3> : null}
      {shown.map((id) => {
        const from = at(id);
        return from ? <Row key={id} from={from} /> : null;
      })}
    </section>
  );
}

function You({ shown }: { shown: () => boolean }) {
  if (!shown()) return null;
  void changed.value;
  const panel = at("youBtn");
  return (
    <>
      <div class="head"><h2>You</h2></div>
      <div class="scroll">
        {panel ? <Me from={panel} /> : null}
        {GROUPS.map((group, place) => <Group key={place} label={group.label()} rows={group.rows} />)}
      </div>
    </>
  );
}

export function mountYou(page: HTMLElement, shown: () => boolean) {
  const bump = () => { changed.value++; };
  for (const id of WATCHED) {
    const box = at(id);
    if (box) new MutationObserver(bump).observe(box, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
  }
  render(<You shown={shown} />, page);
}
