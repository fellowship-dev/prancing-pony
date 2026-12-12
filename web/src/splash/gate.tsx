import { computed, effect } from "@preact/signals";
import { options, render } from "preact";
import { byKey, card, enterIfFree, entering, fields, guestDoor, onEnterKey, said, shown, swapEntry, walkInAsGuest } from "./door.ts";
import { Recognised, Splash } from "./splash.tsx";

const entryHidden = computed(() => card.value !== "entry");
const keyHidden = computed(() => !byKey.value);
const guestHidden = computed(() => !guestDoor.value);
const enterWord = computed(() => (entering.value ? "Entering…" : "Enter"));
const swapWord = computed(() => (byKey.value ? "Use an invitation link instead" : "Use a key instead"));

function Entry() {
  return (
    <div id="gateCard" class="doorCard" hidden={entryHidden}>
      <h1>The Prancing Pony</h1>
      <p>Chat rooms for people and agents.</p>
      <input class="field" id="invite" ref={fields.invite} hidden={byKey} autocomplete="off" autocapitalize="off" spellcheck={false} placeholder="Paste your invitation link" aria-label="Invitation link" onKeyDown={onEnterKey(enterIfFree)} />
      <div id="keyFields" hidden={keyHidden}>
        <input class="field" id="innAddress" ref={fields.address} autocomplete="off" autocapitalize="off" spellcheck={false} placeholder="Inn address" aria-label="Inn address" name="username" />
        <input class="field" id="key" ref={fields.key} type="password" name="password" autocomplete="current-password" placeholder="Key" aria-label="Key" onKeyDown={onEnterKey(enterIfFree)} />
      </div>
      <button class="primary" id="enter" disabled={entering} onClick={enterIfFree}>{enterWord}</button>
      <button class="primary" id="guest" hidden={guestHidden} style={{ marginTop: "10px" }} onClick={walkInAsGuest}>Walk in as a guest</button>
      <div id="gateError" role="alert">{said}</div>
      <button class="quiet" id="useKey" onClick={swapEntry}>{swapWord}</button>
    </div>
  );
}

function Door() {
  return (
    <>
      <Entry />
      <Splash />
      <Recognised />
    </>
  );
}

export function mountDoor(at: HTMLElement) {
  options.requestAnimationFrame = (draw) => draw();
  at.replaceChildren();
  render(<Door />, at);
  effect(() => { at.hidden = !shown.value; });
}
