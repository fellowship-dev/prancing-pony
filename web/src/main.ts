import { mountComposer } from "./composer/composer.tsx";
import { mountSuggest } from "./composer/suggest.tsx";
import { mountLog, mountPill } from "./lines/log.tsx";
import { mountPicker } from "./lines/picker.tsx";
import { mountDoor } from "./splash/gate.tsx";
import { mountRooms } from "./rooms/list.tsx";
import { mountRail } from "./switcher/rail.tsx";
import { mountNight } from "./night/card.tsx";
import { mountMenus } from "./menus/menu.tsx";
import { mountPanel } from "./menus/panel.tsx";
import { mountPhone } from "./phone/phone.tsx";
import { mountAgentInvite } from "./agent-invite/invite.tsx";

export { agentConnectorAt, apiAt, fromBase64url } from "./api.ts";
export { Link } from "./socket.ts";
export { copyOut, el, pointsByTouch, wearTint } from "./dom.ts";
export { heard, welcomeKeeper } from "./night/night.ts";
export { offerAgentInvite } from "./agent-invite/invite.tsx";
export { LineText, jobAddress, jobNamedIn } from "./richtext.ts";
export { LOGO_TYPES, logoRefusal, logoUnfit } from "./pictures.ts";
export { Notices, tabTitle } from "./notify.ts";
export { bareName } from "./names.ts";
export { answerAtTheDoor, busy, hideDoor, offerTheDoor, recognise, showDoor, showInvitation, splashed } from "./splash/door.ts";
export { answerOnTheRail, checkInns, drawInns, INNS_CHECKED_EVERY_MS } from "./switcher/kept.ts";
export { answerInTheRooms } from "./rooms/room.tsx";
export { isArchiveOpen } from "./rooms/archive.tsx";
export { headRoom } from "./rooms/header.tsx";
export { answerInTheMenus, showMenu } from "./menus/menu.tsx";
export { showMe } from "./menus/panel.tsx";
export { answerOnThePhone, landOnList, onPhone, showView } from "./phone/phone.tsx";
export { answerInTheLog, quoteOf, showLine } from "./lines/line.tsx";
export { applyReaction, changeLine, clearLog, findInLog, forgetNotes, keepPinned, lineAt, missOne, pinned, showLines, tell, toBottom } from "./lines/log.tsx";
export { answerInTheComposer, clearComposer, focusBox, forgetRoom, offerTools, startLine, takeBack } from "./composer/composer.tsx";
export { archived, archivedHere, archivedWord, bridge, current, holdRooms, listRooms, markRooms, mentioned, noteAnswer, onTheList, people, rooms, showRooms, unmark, unread } from "./session.ts";
export { carryOver, dropDoor, forgetEveryInn, forgetKept, hostOf, innAt, innHere, innFromPush, innToOpen, innsKept, keepDoor, keepInn, keepName, keepRedeemed, keepRoom, keepSeen, keptDoor, nameAt, newMark, pushScopeOf, roomAt, sameDoor, seenAt, store, upgradeToInns } from "./inns.ts";

const root: HTMLElement = document.documentElement;
root.dataset.app = "1";

const gate = document.getElementById("gate");
if (gate) mountDoor(gate);

const rail = document.getElementById("inns");
if (rail) mountRail(rail);

mountRooms();
mountMenus();

const face = document.getElementById("meFace"), display = document.getElementById("meDisplay"), at = document.getElementById("meAt"), status = document.getElementById("meStatus");
if (face && display && at && status) mountPanel(face, display, at, status);

const app = document.getElementById("app");
if (app) mountPhone(app);

const agentInvite = document.getElementById("agentInvite");
if (agentInvite) mountAgentInvite(agentInvite);

const firstNight = document.getElementById("firstNight");
if (firstNight) mountNight(firstNight);

const log = document.getElementById("log");
if (log) mountLog(log);

const pill = document.getElementById("pill");
if (pill) mountPill(pill);

const picker = document.getElementById("picker");
if (picker) mountPicker(picker);

const composer = document.getElementById("composer");
if (composer instanceof HTMLFormElement) mountComposer(composer);

const suggest = document.getElementById("suggest");
if (suggest) mountSuggest(suggest);
