export { apiAt, fromBase64url, tintOf } from "./api.ts";
export { Link } from "./socket.ts";
export { el, wearTint } from "./dom.ts";
export { colour, identicon } from "./identicon.ts";
export { LineText, jobAddress, jobNamedIn } from "./richtext.ts";
export { LOGO_TYPES, logoOf, logoRefusal, logoUnfit, preview } from "./pictures.ts";
export { Notices, tabTitle } from "./notify.ts";
export { bareName } from "./names.ts";
export { archived, archivedWord, bridge, current, holdRooms, listRooms, markRooms, mentioned, onTheList, rooms, showRooms, unmark, unread } from "./session.ts";
export { carryOver, dropDoor, forgetEveryInn, forgetKept, hostOf, innAt, innHere, innFromPush, innToOpen, innsKept, keepDoor, keepInn, keepName, keepRedeemed, keepRoom, keepSeen, keptDoor, nameAt, newMark, newsAt, pushScopeOf, roomAt, sameDoor, seenAt, store, upgradeToInns } from "./inns.ts";

const root: HTMLElement = document.documentElement;
root.dataset.app = "1";
