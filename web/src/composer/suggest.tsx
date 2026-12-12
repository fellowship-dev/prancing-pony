import { effect, signal } from "@preact/signals";
import { render } from "preact";
import { people } from "../session.ts";
import { answer, grow, theBox } from "./box.ts";

const offered = signal<string[]>([]);
const choice = signal(0);
const EVERYBODY_HERE = ["all", "everyone", "here"];
const MENTION_BEING_TYPED = /(^|\s)@([^\s@][^\n@]{0,39})?$/;

const hintOf = (name: string) => people.peek().display[name] || people.peek().display["@" + name] || "";

export const closeSuggest = () => { offered.value = []; };
export const restartSuggest = () => { choice.value = 0; };

export function suggest(box: HTMLTextAreaElement) {
  const hit = box.value.slice(0, box.selectionStart).match(MENTION_BEING_TYPED);
  if (!hit) return closeSuggest();
  const typedNow = (hit[2] || "").toLowerCase(), oneWord = !/\s/.test(typedNow), written = oneWord ? "" : typedNow.split(/\s/)[0];
  const everyone = [...answer.mentionable(), "all"];
  const shownAs = (name: string) => hintOf(name).toLowerCase();
  const byDisplayName = (name: string) => !!typedNow && (shownAs(name).startsWith(typedNow) || shownAs(name).includes(" " + typedNow));
  const place = (name: string) => (name.toLowerCase() === typedNow ? 0 : name.toLowerCase() === written ? 3 : oneWord && name.toLowerCase().startsWith(typedNow) ? 1 : byDisplayName(name) ? 2 : 3);
  const names = EVERYBODY_HERE.includes(typedNow) ? [typedNow] : everyone.filter((name) => place(name) < 3).sort((one, other) => place(one) - place(other)).slice(0, 8);
  if (!names.length) return closeSuggest();
  choice.value = Math.min(choice.peek(), names.length - 1);
  offered.value = names;
}

function pick(box: HTMLTextAreaElement, name: string) {
  const at = box.selectionStart, start = box.value.slice(0, at).lastIndexOf("@");
  box.value = box.value.slice(0, start) + "@" + name + " " + box.value.slice(at);
  box.selectionStart = box.selectionEnd = start + name.length + 2;
  closeSuggest(); choice.value = 0; box.focus(); grow();
}

export function keyOnSuggest(event: KeyboardEvent, box: HTMLTextAreaElement): boolean {
  const names = offered.peek();
  if (!names.length) return false;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); choice.value = (choice.peek() + (event.key === "ArrowDown" ? 1 : names.length - 1)) % names.length; suggest(box); return true; }
  if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); pick(box, names[choice.peek()] || ""); return true; }
  if (event.key === "Escape") { event.stopPropagation(); closeSuggest(); return true; }
  return false;
}

function Suggest({ names, on, box }: { names: string[]; on: number; box: HTMLTextAreaElement }) {
  return (
    <>
      {names.map((name, index) => {
        const hint = hintOf(name);
        return (
          <button key={name} class={"row" + (index === on ? " on" : "")} type="button" onMouseDown={(event) => { event.preventDefault(); pick(box, name); }}>
            <span class="name">{"@" + name}</span>
            {hint ? <span class="hint">{hint}</span> : null}
          </button>
        );
      })}
    </>
  );
}

export function mountSuggest(list: HTMLElement) {
  effect(() => {
    const names = offered.value, on = choice.value, held = theBox();
    list.hidden = !names.length || !held;
    if (held) render(names.length ? <Suggest names={names} on={on} box={held} /> : null, list);
  });
}
