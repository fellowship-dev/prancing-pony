import { apiAt, type Door, type Tint } from "./api.ts";

export interface Inn extends Door {
  id: string;
  root?: boolean;
  older?: boolean;
  name?: string;
  inn?: string;
  nick?: string;
  tint?: Tint;
  logo?: string | null;
}

export interface Facts {
  name: string;
  inn: string;
  nick: string;
  tint: Tint;
  logo: string | null;
}

export interface Address {
  base: string;
  code: string;
}

export type Seen = Record<string, number>;

interface Rooms {
  rooms: { name: string }[];
}

interface Lines {
  messages: { nick?: string }[];
}

const PLACES = ["seen", "room", "name"];

export const store = {
  get(name: string): string | null { try { return localStorage.getItem("pony." + name); } catch { return null; } },
  set(name: string, value: string): void { try { localStorage.setItem("pony." + name, value); } catch { return; } },
  drop(name: string): void { try { localStorage.removeItem("pony." + name); } catch { return; } },
};

export const newMark = () => [...crypto.getRandomValues(new Uint8Array(12))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export const sameDoor = (one: Door, at: Door) => one.base === at.base && one.key === at.key;

export const innHere = (at: Door): Inn | undefined => innsKept().find((one) => sameDoor(one, at));

export const hostOf = (one: Door) => { try { return new URL(one.base || location.origin).host; } catch { return one.base; } };

export const pushScopeOf = (one: Inn | undefined) => new URL(one && !one.root ? "/inns/" + one.id + "/" : "/", location.href).href;

export function innsKept(): Inn[] {
  try { const list: unknown = JSON.parse(store.get("inns") || "[]"); return Array.isArray(list) ? list.filter((one) => one && typeof one.key === "string" && typeof one.base === "string") : []; }
  catch { return []; }
}

export function keepInns(list: Inn[]) { store.set("inns", JSON.stringify(list)); }

export function keptDoor(): Door | null {
  const key = store.get("key");
  return key !== null ? { base: store.get("base") || "", key } : null;
}

export function keepDoor(at: Door) { store.set("base", at.base); store.set("key", at.key); }

export function dropDoor() { store.drop("key"); store.drop("base"); }

export function upgradeToInns() {
  const key = store.get("key");
  if (store.get("inns") !== null || key === null) return;
  keepInns([{ id: newMark(), root: true, older: true, base: store.get("base") || "", key, name: "" }]);
}

export function carryOver(one: Inn, innId: string) {
  for (const part of PLACES) {
    const older = store.get(part + "." + innId);
    if (store.get(part + "." + one.id) === null && older !== null) store.set(part + "." + one.id, older);
  }
}

export function innToOpen() {
  const first = innsKept()[0];
  if (store.get("key") === null && first) keepDoor(first);
}

export function innFromPush(from: string | null) {
  const one = from && innsKept().find((kept) => pushScopeOf(kept) === from);
  if (one) keepDoor(one);
}

export function innAt(text: unknown): Address | null {
  const typed = String(text || "").trim(), last = typed.split("#").pop() || "", at = last.includes("/join/") ? last : typed;
  if (at.includes("/join/")) {
    const link = new URL(at.startsWith("http") ? at : "https://" + at);
    return { base: link.origin === location.origin ? "" : link.origin, code: (link.pathname.split("/join/")[1] || "").split("/")[0] || "" };
  }
  let address = at;
  while (address.endsWith("/")) address = address.slice(0, -1);
  if (!address) return null;
  if (!address.startsWith("http")) address = "https://" + address;
  return { base: address === location.origin ? "" : address, code: "" };
}

function addHere(list: Inn[], id: string, at: Door): Inn {
  const here: Inn = { id, root: !list.some((one) => one.root), base: at.base, key: at.key };
  list.push(here);
  return here;
}

export function keepInn(at: Door, id: string, facts: Facts) {
  const list = innsKept();
  const here = list.find((one) => sameDoor(one, at)) || addHere(list, id, at);
  Object.assign(here, facts);
  delete here.older;
  keepInns(list);
}

export function keepRedeemed(at: Door) {
  const list = innsKept();
  if (list.some((one) => sameDoor(one, at))) return;
  addHere(list, newMark(), at);
  keepInns(list);
}

export function forgetKept(one: Door & { id?: string }): Inn[] {
  const left = innsKept().filter((other) => !sameDoor(other, one));
  keepInns(left);
  for (const part of PLACES) store.drop(part + "." + one.id);
  return left;
}

const FORGOTTEN_AT_LOG_OUT = ["key", "base", "inns", "notify", "notifyAsked"];
const FORGOTTEN_BY_PREFIX = [...PLACES, "inn"].map((part) => "pony." + part + ".");

export function forgetEveryInn() {
  try { for (const name of Object.keys(localStorage)) if (FORGOTTEN_AT_LOG_OUT.some((one) => name === "pony." + one) || FORGOTTEN_BY_PREFIX.some((prefix) => name.startsWith(prefix))) localStorage.removeItem(name); } catch { return; }
}

export function seenAt(id: string): Seen {
  try { return JSON.parse(store.get("seen." + id) || "{}"); } catch { return {}; }
}

export function keepSeen(id: string, seen: Seen) { store.set("seen." + id, JSON.stringify(seen)); }

export const roomAt = (id: string) => store.get("room." + id);

export function keepRoom(id: string, room: string) { store.set("room." + id, room); }

export const nameAt = (id: string) => store.get("name." + id);

export function keepName(id: string, name: string) { store.set("name." + id, name); }

export async function newsAt(one: Inn): Promise<boolean> {
  const ask = <T>(path: string) => apiAt<T>(one, "GET", path);
  const seenThere = seenAt(one.id);
  let listed: Rooms["rooms"] = [];
  try { listed = (await ask<Rooms>("/api/rooms")).rooms; } catch { return false; }
  for (const room of listed) {
    try {
      const fresh = (await ask<Lines>("/api/rooms/" + encodeURIComponent(room.name) + "/messages?after=" + (seenThere[room.name] || 0) + "&limit=50")).messages.filter((m) => m.nick !== one.nick);
      if (fresh.length) return true;
    } catch { continue; }
  }
  return false;
}
