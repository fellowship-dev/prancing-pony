import { computed } from "@preact/signals";
import type { RefObject } from "preact";
import { comeIn, coming, confirmationSaid, fields, inside, invitation, joinAsNew, known, nameSaid, onEnterKey, openAsKnown, opening, stayAsKnown, stayOnSplash, stayWord } from "./door.ts";

const byWords = computed(() => (invitation.value.by ? invitation.value.by + " invited you to" : "An invitation to"));
const innName = computed(() => invitation.value.inn);
const where = computed(() => invitation.value.where);
const about = computed(() => invitation.value.about);
const aboutHidden = computed(() => !invitation.value.about);
const insideHidden = computed(() => !inside.value);
const comeWord = computed(() => (coming.value ? "Coming in…" : invitation.value.agent ? "Join and onboard " + invitation.value.agent : "Come in"));
const nameHelp = computed(() => invitation.value.name
  ? "This invitation gives you " + invitation.value.name + ". Leave it empty or enter that username."
  : "Letters, digits, - and _, up to 24 characters. Leave it empty and the inn picks one.");
const nameInvalid = computed(() => !!nameSaid.value);
const confirmationInvalid = computed(() => !!confirmationSaid.value);
const stayHidden = computed(() => !stayWord.value);
const knownInn = computed(() => known.value.inn);
const knownAs = computed(() => known.value.as);
const openWord = computed(() => known.value.open);
const stayHereWord = computed(() => known.value.stay);
const stayHereHidden = computed(() => !known.value.stay);

function Rooms() {
  return (
    <>
      {invitation.value.rooms.map((one) => (
        <p key={one.name}>{"#" + one.name + ": " + one.here + " here now, " + one.lines + (one.lines === 1 ? " line" : " lines")}</p>
      ))}
    </>
  );
}

export function Splash({ at }: { at: RefObject<HTMLDivElement | null> }) {
  return (
    <div id="splash" class="doorCard" ref={at}>
      <p class="kicker" id="splashBy">{byWords}</p>
      <h1 id="splashInn">{innName}</h1>
      <p id="splashWhere">{where}</p>
      <p id="splashAbout" hidden={aboutHidden}>{about}</p>
      <div id="splashRooms"><Rooms /></div>
      <div id="splashInside" hidden={insideHidden}><span class="dot live"></span><span id="splashHere">{inside}</span></div>
      <label class="kicker" for="splashName">Username</label>
      <input class="field" id="splashName" ref={fields.name} maxLength={24} autocomplete="off" autocapitalize="off" spellcheck={false} placeholder="your-name" enterkeyhint="go" aria-describedby="splashNameHelp splashNameError" aria-invalid={nameInvalid} onInput={() => { nameSaid.value = ""; }} onKeyDown={onEnterKey(comeIn)} />
      <div class="doorError" id="splashNameError" role="alert">{nameSaid}</div>
      <p class="aside" id="splashNameHelp">{nameHelp}</p>
      {invitation.value.agent === null && <p>Your agent needs to join first. Open this link again after it joins.</p>}
      {invitation.value.agent && <>
        <label for="confirmation">Check that {invitation.value.agent} is your agent. Enter the confirmation code your inviter sent you privately.</label>
        <input class="field" id="confirmation" ref={fields.confirmation} type="password" autocomplete="one-time-code" aria-describedby="splashError" aria-invalid={confirmationInvalid} onInput={() => { confirmationSaid.value = ""; }} onKeyDown={onEnterKey(comeIn)} />
      </>}
      <div class="doorError" id="splashError" role="alert">{confirmationSaid}</div>
      <button class="primary" id="comeIn" disabled={coming.value || invitation.value.agent === null} onClick={comeIn}>{comeWord}</button>
      <button class="quiet" id="stayBtn" type="button" hidden={stayHidden} onClick={stayOnSplash}>{stayWord}</button>
      <p class="aside">You get a key of your own, kept on this device. No account.</p>
    </div>
  );
}

export function Recognised({ at }: { at: RefObject<HTMLDivElement | null> }) {
  return (
    <div id="recognised" class="doorCard" ref={at}>
      <p class="kicker">You're already in</p>
      <h1 id="knownInn">{knownInn}</h1>
      <p id="knownAs">{knownAs}</p>
      <button class="primary" id="openAs" type="button" disabled={opening} onClick={openAsKnown}>{openWord}</button>
      <button class="quiet" id="joinNew" type="button" onClick={joinAsNew}>Join as someone new</button>
      <button class="quiet" id="stayHere" type="button" hidden={stayHereHidden} onClick={stayAsKnown}>{stayHereWord}</button>
    </div>
  );
}
