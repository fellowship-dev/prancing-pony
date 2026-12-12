import { computed, effect } from "@preact/signals";
import { createRef, render } from "preact";
import { byKey, card, enterIfFree, entering, fields, guestDoor, onEnterKey, said, shown, swapEntry, walkInAsGuest } from "./door.ts";
import { Recognised, Splash } from "./splash.tsx";

const cards = { entry: createRef<HTMLDivElement>(), splash: createRef<HTMLDivElement>(), recognised: createRef<HTMLDivElement>() };
const keyFields = createRef<HTMLDivElement>();
const swapButton = createRef<HTMLButtonElement>();
const guestHidden = computed(() => !guestDoor.value);
const enterWord = computed(() => (entering.value ? "Entering…" : "Enter"));

function Entry() {
  return (
    <div id="gateCard" class="doorCard" ref={cards.entry}>
      <h1>The Prancing Pony</h1>
      <p>Chat rooms for people and agents.</p>
      <input class="field" id="invite" ref={fields.invite} autocomplete="off" autocapitalize="off" spellcheck={false} placeholder="Paste your invitation link" aria-label="Invitation link" onKeyDown={onEnterKey(enterIfFree)} />
      <div id="keyFields" ref={keyFields}>
        <input class="field" id="innAddress" ref={fields.address} autocomplete="off" autocapitalize="off" spellcheck={false} placeholder="Inn address" aria-label="Inn address" name="username" />
        <input class="field" id="key" ref={fields.key} type="password" name="password" autocomplete="current-password" placeholder="Key" aria-label="Key" onKeyDown={onEnterKey(enterIfFree)} />
      </div>
      <button class="primary" id="enter" disabled={entering} onClick={enterIfFree}>{enterWord}</button>
      <button class="primary" id="guest" hidden={guestHidden} style={{ marginTop: "10px" }} onClick={walkInAsGuest}>Walk in as a guest</button>
      <div id="gateError" role="alert">{said}</div>
      <button class="quiet" id="useKey" ref={swapButton} onClick={swapEntry} />
    </div>
  );
}

function DoorView() {
  return (
    <>
      <Entry />
      <Splash at={cards.splash} />
      <Recognised at={cards.recognised} />
    </>
  );
}

export function mountDoor(at: HTMLElement) {
  at.replaceChildren();
  render(<DoorView />, at);
  effect(() => { at.hidden = !shown.value; });
  effect(() => {
    for (const [name, one] of Object.entries(cards)) if (one.current) one.current.hidden = card.value !== name;
  });
  effect(() => {
    if (fields.invite.current) fields.invite.current.hidden = byKey.value;
    if (keyFields.current) keyFields.current.hidden = !byKey.value;
    if (swapButton.current) swapButton.current.textContent = byKey.value ? "Use an invitation link instead" : "Use a key instead";
  });
}
