import { computed } from "@preact/signals";
import { card, comeIn, coming, fields, inside, invitation, joinAsNew, known, onEnterKey, openAsKnown, opening, splashSaid, stayAsKnown, stayOnSplash, stayWord } from "./door.ts";

const splashHidden = computed(() => card.value !== "splash");
const byWords = computed(() => (invitation.value.by ? invitation.value.by + " invited you to" : "An invitation to"));
const innName = computed(() => invitation.value.inn);
const where = computed(() => invitation.value.where);
const about = computed(() => invitation.value.about);
const aboutHidden = computed(() => !invitation.value.about);
const insideHidden = computed(() => !inside.value);
const comeWord = computed(() => (coming.value ? "Coming in…" : "Come in"));
const stayHidden = computed(() => !stayWord.value);
const knownHidden = computed(() => card.value !== "recognised");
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

export function Splash() {
  return (
    <div id="splash" class="doorCard" hidden={splashHidden}>
      <p class="kicker" id="splashBy">{byWords}</p>
      <h1 id="splashInn">{innName}</h1>
      <p id="splashWhere">{where}</p>
      <p id="splashAbout" hidden={aboutHidden}>{about}</p>
      <div id="splashRooms"><Rooms /></div>
      <div id="splashInside" hidden={insideHidden}><span class="dot live"></span><span id="splashHere">{inside}</span></div>
      <label class="kicker" for="splashName">Your name</label>
      <input class="field" id="splashName" ref={fields.name} maxLength={24} autocomplete="off" autocapitalize="off" spellcheck={false} placeholder="your-name" enterkeyhint="go" onKeyDown={onEnterKey(comeIn)} />
      <p class="aside">Letters, digits, - and _. Leave it empty and the inn picks one.</p>
      <button class="primary" id="comeIn" disabled={coming} onClick={comeIn}>{comeWord}</button>
      <div id="splashError" role="alert">{splashSaid}</div>
      <button class="quiet" id="stayBtn" type="button" hidden={stayHidden} onClick={stayOnSplash}>{stayWord}</button>
      <p class="aside">You get a key of your own, kept on this device. No account.</p>
    </div>
  );
}

export function Recognised() {
  return (
    <div id="recognised" class="doorCard" hidden={knownHidden}>
      <p class="kicker">You're already in</p>
      <h1 id="knownInn">{knownInn}</h1>
      <p id="knownAs">{knownAs}</p>
      <button class="primary" id="openAs" type="button" disabled={opening} onClick={openAsKnown}>{openWord}</button>
      <button class="quiet" id="joinNew" type="button" onClick={joinAsNew}>Join as someone new</button>
      <button class="quiet" id="stayHere" type="button" hidden={stayHereHidden} onClick={stayAsKnown}>{stayHereWord}</button>
    </div>
  );
}
