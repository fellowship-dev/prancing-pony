export { apiAt, fromBase64url } from "./api.ts";
export { Link } from "./socket.ts";
export { carryOver, dropDoor, forgetKept, hostOf, innAt, innFromPush, innToOpen, innsKept, keepDoor, keepInn, keepName, keepRedeemed, keepRoom, keepSeen, keptDoor, nameAt, newMark, newsAt, pushScopeOf, roomAt, sameDoor, seenAt, store, upgradeToInns } from "./inns.ts";

const root: HTMLElement = document.documentElement;
root.dataset.app = "1";
